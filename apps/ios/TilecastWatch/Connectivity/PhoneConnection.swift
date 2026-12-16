import Foundation
import TilecastOperations
import WatchConnectivity

/// The Watch end of WatchConnectivity. It receives the iPhone's server
/// list, relays operational requests while the iPhone is reachable, and
/// asks the iPhone for a delegated grant. Every request is an immediate
/// message: none waits in a queue for later delivery.
final class PhoneConnection: NSObject, WCSessionDelegate, RelayChannel, @unchecked Sendable {
    /// Called on the main actor with each new context from the iPhone.
    @MainActor var onContext: ((WatchContext) -> Void)?
    /// Called on the main actor when reachability changes.
    @MainActor var onReachabilityChange: ((Bool) -> Void)?

    private let session: WCSession?

    override init() {
        session = WCSession.isSupported() ? WCSession.default : nil
        super.init()
    }

    func activate() {
        session?.delegate = self
        session?.activate()
    }

    var isReachable: Bool { session?.isReachable ?? false }

    /// The last context the iPhone sent, which the system keeps across launches.
    var receivedContext: WatchContext? {
        session.flatMap { WatchContext(applicationContext: $0.receivedApplicationContext) }
    }

    // MARK: RelayChannel

    func send(_ request: Data) async throws(OperationsError) -> Data {
        let reply = try await exchange(.relay(request))
        switch reply {
        case .relayResponse(let data):
            guard data.count <= WatchReplyChunk.maximumBytes else { throw .unexpectedResponse }
            return data
        case .replyChunk(let first):
            guard first.isValid(id: first.id, offset: 0, total: first.total) else { throw .unexpectedResponse }
            var data = first.bytes
            while data.count < first.total {
                guard !Task.isCancelled else { throw .unavailable }
                let next = try await exchange(.replyChunkRequest(id: first.id, offset: data.count))
                guard case .replyChunk(let chunk) = next,
                      chunk.isValid(id: first.id, offset: data.count, total: first.total) else {
                    if case .failed(let error) = next { throw error }
                    throw .unexpectedResponse
                }
                data.append(chunk.bytes)
            }
            return data
        case .failed(let error): throw error
        default: throw .unexpectedResponse
        }
    }

    /// Asks the iPhone for a delegation code bound to the Watch's challenge.
    func requestDelegation(serverID: UUID, installationID: UUID, codeChallenge: String) async throws(OperationsError) -> String {
        let reply = try await exchange(.delegationRequest(serverID: serverID, installationID: installationID, codeChallenge: codeChallenge))
        switch reply {
        case .delegationCode(let code, _): return code
        case .failed(let error): throw error
        default: throw .unexpectedResponse
        }
    }

    /// Sends the person's favorites. A preference may wait for the next
    /// connection, so this is the one deferred transfer.
    func sendFavorites(_ update: FavoritesUpdate) {
        guard let session, session.activationState == .activated, let info = try? update.userInfo() else { return }
        session.transferUserInfo(info)
    }

    private func exchange(_ message: WatchMessage) async throws(OperationsError) -> WatchMessage {
        guard let session, session.activationState == .activated, session.isReachable else { throw .relayUnreachable }
        let data: Data
        do {
            data = try message.encoded()
        } catch {
            throw .unexpectedResponse
        }
        let result: Result<Data, OperationsError> = await withCheckedContinuation { continuation in
            session.sendMessageData(data, replyHandler: { reply in
                continuation.resume(returning: .success(reply))
            }, errorHandler: { _ in
                continuation.resume(returning: .failure(.relayUnreachable))
            })
        }
        do {
            return try WatchMessage(data: try result.get())
        } catch let error as OperationsError {
            throw error
        } catch {
            throw .unexpectedResponse
        }
    }

    // MARK: WCSessionDelegate

    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?) {
        let context = WatchContext(applicationContext: session.receivedApplicationContext)
        let reachable = session.isReachable
        Task { @MainActor in
            if let context { self.onContext?(context) }
            self.onReachabilityChange?(reachable)
        }
    }

    func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        guard let context = WatchContext(applicationContext: applicationContext) else { return }
        Task { @MainActor in self.onContext?(context) }
    }

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        // The iPhone sends a fresh context as a complication transfer when a
        // complication is active; it carries the same payload.
        guard let context = WatchContext(applicationContext: userInfo) else { return }
        Task { @MainActor in self.onContext?(context) }
    }

    func sessionReachabilityDidChange(_ session: WCSession) {
        let reachable = session.isReachable
        Task { @MainActor in self.onReachabilityChange?(reachable) }
    }
}
