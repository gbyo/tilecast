import Foundation
import TilecastCore
import TilecastOperations
import WatchConnectivity

/// The iPhone end of WatchConnectivity. It tells the Watch which servers
/// this iPhone has, answers relayed operational requests with the same
/// native session that Studio uses, and asks the Server for a delegated
/// Watch grant. It never sends a credential to the Watch.
@MainActor
final class WatchCompanion: NSObject {
    private let host: StudioHost
    private let session: WCSession?
    private let defaults: UserDefaults
    private var snapshots: [UUID: FleetSnapshot] = [:]
    private var lastSent: WatchContext?
    private struct PendingReply {
        let serverID: UUID
        let installationID: UUID
        let data: Data
        let expiresAt: Date
        var offset: Int
    }
    private var pendingReplies: [UUID: PendingReply] = [:]

    private static let favoritesKey = "watch.favorites.v2"

    init(host: StudioHost, defaults: UserDefaults = .standard) {
        self.host = host
        self.defaults = defaults
        session = WCSession.isSupported() ? WCSession.default : nil
        super.init()
    }

    func activate() {
        session?.delegate = self
        session?.activate()
    }

    var favorites: [UUID: Favorites] {
        get {
            defaults.data(forKey: Self.favoritesKey).flatMap { try? JSONDecoder().decode([UUID: Favorites].self, from: $0) } ?? [:]
        }
        set {
            defaults.set(try? JSONEncoder().encode(newValue), forKey: Self.favoritesKey)
        }
    }

    /// The servers this iPhone shares, with no address the iPhone has not
    /// verified and no secret.
    func context() -> WatchContext {
        let servers = host.directory.servers.map { profile in
            WatchContext.Server(
                id: profile.id, installationID: profile.installationID, name: profile.displayName,
                url: profile.address.url, signedIn: host.hasNativeCredential(forServer: profile.id)
            )
        }
        // Favorites made for an installation the profile no longer names
        // stay behind.
        let favorites = self.favorites.filter { id, favorites in
            servers.contains { $0.id == id && $0.installationID == favorites.installationID }
        }
        self.snapshots = self.snapshots.filter { _, snapshot in
            servers.contains { $0.id == snapshot.serverID && $0.installationID == snapshot.installationID && $0.signedIn }
        }
        pendingReplies = pendingReplies.filter { _, reply in
            reply.expiresAt > .now && servers.contains { $0.id == reply.serverID && $0.installationID == reply.installationID && $0.signedIn }
        }
        let snapshots = Array(self.snapshots.values)
        return WatchContext(servers: servers, selectedServerID: host.directory.activeServerID, favorites: favorites, snapshots: snapshots)
    }

    /// Sends the current context when it changed. When a complication is
    /// active, the update also goes as a complication transfer, which the
    /// system delivers with priority within its daily budget.
    func publish() {
        let context = context()
        guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
        guard context != lastSent, let payload = try? context.encoded() else { return }
        do {
            try session.updateApplicationContext(payload)
            lastSent = context
        } catch {
            return
        }
        if session.isComplicationEnabled, session.remainingComplicationUserInfoTransfers > 0 {
            session.transferCurrentComplicationUserInfo(payload)
        }
    }

    /// Reads the active server's summary for the Watch's complications.
    func refreshSnapshot(using service: any OperationsService, serverID: UUID, installationID: UUID) async {
        do {
            let fleet = try await service.fleet()
            let screens = try await service.screens()
            guard !Task.isCancelled, host.directory.server(withID: serverID)?.installationID == installationID,
                  host.hasNativeCredential(forServer: serverID),
                  UUID(uuidString: fleet.installationId) == installationID else { return }
            snapshots[serverID] = FleetSnapshot(serverID: serverID, installationID: installationID, fleet: fleet, screens: screens,
                                                favorites: favorites[serverID])
            publish()
        } catch {
            if error == .unauthenticated || error == .forbidden || error == .notFound {
                snapshots[serverID] = nil
                publish()
            }
        }
    }

    fileprivate func answer(_ data: Data) async -> Data {
        let failure = { (error: OperationsError) in (try? WatchMessage.failed(error).encoded()) ?? Data() }
        guard let message = try? WatchMessage(data: data) else { return failure(.unexpectedResponse) }
        switch message {
        case .relay(let request):
            let host = host
            let responder = RelayResponder { serverID, installationID in
                await host.nativeSession(forServer: serverID, installationID: installationID).map { DirectOperationsService(session: $0) }
            }
            let reply = await responder.respond(to: request)
            guard let scope = try? OperationsCoding.decoder().decode(RelayRequest.self, from: request),
                  host.directory.server(withID: scope.serverID)?.installationID == scope.installationID,
                  host.hasNativeCredential(forServer: scope.serverID) else { return failure(.unauthenticated) }
            if let result = try? OperationsCoding.decoder().decode(RelayResponse.self, from: reply),
               case .failed(let error) = result, error == .forbidden || error == .unauthenticated {
                snapshots[scope.serverID] = nil
                pendingReplies = pendingReplies.filter { $0.value.serverID != scope.serverID }
                publish()
            }
            if reply.count <= WatchReplyChunk.chunkBytes {
                return (try? WatchMessage.relayResponse(reply).encoded()) ?? failure(.unexpectedResponse)
            }
            let id = UUID()
            guard let first = WatchReplyChunk(id: id, data: reply, offset: 0) else { return failure(.unexpectedResponse) }
            _ = context() // Drop expired or signed-out transfers before allocating.
            guard pendingReplies.count < 4 else { return failure(.unavailable) }
            pendingReplies[id] = PendingReply(serverID: scope.serverID, installationID: scope.installationID,
                                               data: reply, expiresAt: .now.addingTimeInterval(60), offset: first.bytes.count)
            return (try? WatchMessage.replyChunk(first).encoded()) ?? failure(.unexpectedResponse)
        case .replyChunkRequest(let id, let offset):
            _ = context()
            guard var pending = pendingReplies[id], pending.offset == offset,
                  let chunk = WatchReplyChunk(id: id, data: pending.data, offset: offset) else {
                return failure(.unexpectedResponse)
            }
            pending.offset += chunk.bytes.count
            pendingReplies[id] = pending.offset == pending.data.count ? nil : pending
            return (try? WatchMessage.replyChunk(chunk).encoded()) ?? failure(.unexpectedResponse)
        case .delegationRequest(let serverID, let installationID, let challenge):
            guard let native = await host.nativeSession(forServer: serverID, installationID: installationID) else {
                return failure(.unauthenticated)
            }
            do {
                let grant = try await WatchDelegationClient(session: native).delegate(codeChallenge: challenge)
                return (try? WatchMessage.delegationCode(code: grant.code, expiresAt: grant.expiresAt).encoded()) ?? failure(.unexpectedResponse)
            } catch {
                return failure(error)
            }
        case .delegationCode, .relayResponse, .replyChunk, .failed:
            return failure(.unexpectedResponse)
        }
    }

    fileprivate func receive(favorites update: FavoritesUpdate) {
        guard host.directory.server(withID: update.serverID)?.installationID == update.favorites.installationID else { return }
        var stored = update.favorites
        stored.screens = Array(stored.screens.prefix(50))
        stored.groups = Array(stored.groups.prefix(50))
        var all = favorites
        all[update.serverID] = stored
        favorites = all
    }
}

/// Carries a reply handler that WatchConnectivity calls once.
nonisolated private struct Reply: @unchecked Sendable {
    let send: (Data) -> Void
}

extension WatchCompanion: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?) {
        Task { @MainActor in self.publish() }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        // A newly paired Watch: activate again so it gets the context.
        session.activate()
    }

    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in
            self.lastSent = nil
            self.publish()
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data, replyHandler: @escaping (Data) -> Void) {
        let reply = Reply(send: replyHandler)
        Task { @MainActor in
            reply.send(await self.answer(messageData))
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let update = FavoritesUpdate(userInfo: userInfo) else { return }
        Task { @MainActor in self.receive(favorites: update) }
    }
}
