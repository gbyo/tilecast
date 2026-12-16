import Foundation
import Observation
import TilecastClient
import TilecastOperations
import WidgetKit

/// A value from the Server and when this device received it. A view shows
/// the age with the value, so a cached value never passes as current.
struct Received<Value: Sendable>: Sendable {
    var value: Value
    var at: Date
}

/// How the Watch reaches a server.
enum WatchAccess: Equatable {
    /// The Watch has its own delegated grant and calls the Server directly.
    case independent
    /// The Watch relays each request through the reachable iPhone.
    case iPhone
    /// Neither is available now. Cached values are shown with their age.
    case unavailable
}

/// The state of the Watch app: the servers the iPhone shared, the selected
/// one, its cached projections, and the person's favorites.
@MainActor
@Observable
final class WatchModel {
    private(set) var servers: [WatchContext.Server] = []
    private(set) var selectedServerID: UUID?
    private(set) var phoneReachable = false
    /// Servers for which this Watch holds its own credential.
    private(set) var independentServers: Set<UUID> = []

    private(set) var fleet: Received<FleetStatus>?
    private(set) var screens: Received<ScreenList>?
    private(set) var activity: Received<ActivityFeed>?
    private(set) var lastError: OperationsError?
    private(set) var isRefreshing = false
    private(set) var favorites: [UUID: [String]] = [:]

    @ObservationIgnored private let phone: PhoneConnection
    @ObservationIgnored private let credentials: any NativeCredentialStore
    @ObservationIgnored private let snapshots: SnapshotStore?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var sessions: [NativeCredentialKey: NativeAuthSession] = [:]
    @ObservationIgnored private var generation = 0
    /// Answers every request instead of the Server, in Debug fixture launches.
    @ObservationIgnored var serviceOverride: (any OperationsService)?

    init(phone: PhoneConnection, credentials: any NativeCredentialStore, snapshots: SnapshotStore?, defaults: UserDefaults) {
        self.phone = phone
        self.credentials = credentials
        self.snapshots = snapshots
        self.defaults = defaults
        favorites = Self.loadFavorites(from: defaults)
        phone.onContext = { [weak self] in self?.apply($0) }
        phone.onReachabilityChange = { [weak self] reachable in
            self?.phoneReachable = reachable
            if reachable { Task { await self?.refresh() } }
        }
    }

    static func live() -> WatchModel {
        #if DEBUG
        if let fixture = WatchFixture.model() { return fixture }
        #endif
        let phone = PhoneConnection()
        let model = WatchModel(
            phone: phone,
            credentials: KeychainCredentialStore(),
            snapshots: SnapshotStore.forMainBundle(),
            defaults: (Bundle.main.object(forInfoDictionaryKey: SnapshotStore.appGroupInfoKey) as? String).flatMap(UserDefaults.init(suiteName:)) ?? .standard
        )
        phone.activate()
        if let context = phone.receivedContext { model.apply(context) }
        return model
    }

    var selectedServer: WatchContext.Server? {
        servers.first { $0.id == selectedServerID }
    }

    var access: WatchAccess {
        guard let server = selectedServer else { return .unavailable }
        if independentServers.contains(server.id) { return .independent }
        return phoneReachable ? .iPhone : .unavailable
    }

    /// The cached summary of the selected server, shown before the first
    /// refresh. Its time is the Server's.
    var cachedSnapshot: FleetSnapshot? {
        guard let server = selectedServer else { return nil }
        return snapshots?.snapshot(serverID: server.id, installationID: server.installationID)
    }

    // MARK: Context from the iPhone

    func apply(_ context: WatchContext) {
        let previous = Dictionary(uniqueKeysWithValues: servers.map { ($0.id, $0) })
        servers = context.servers
        for server in context.servers {
            let old = previous[server.id]
            // A sign-out on the iPhone, or a server that now names another
            // installation, ends the Watch's own access too.
            if !server.signedIn || (old != nil && old?.installationID != server.installationID) {
                discardCredential(serverID: server.id, installationID: old?.installationID ?? server.installationID)
            }
        }
        let known = Set(context.servers.map(\.id))
        for id in previous.keys where !known.contains(id) {
            if let old = previous[id] { discardCredential(serverID: id, installationID: old.installationID) }
            favorites[id] = nil
        }
        snapshots?.delete(except: known)
        for (id, list) in context.favorites where favorites[id] == nil { favorites[id] = list }
        saveFavorites()
        for snapshot in context.snapshots where known.contains(snapshot.serverID) {
            if snapshots?.snapshot(serverID: snapshot.serverID, installationID: snapshot.installationID).map({ $0.generatedAt < snapshot.generatedAt }) ?? true {
                try? snapshots?.save(snapshot)
            }
        }
        if selectedServerID == nil || !known.contains(selectedServerID!) {
            select(context.selectedServerID.flatMap { id in known.contains(id) ? id : nil } ?? context.servers.first?.id)
        }
        refreshIndependence()
        WidgetCenter.shared.reloadAllTimelines()
    }

    func select(_ id: UUID?) {
        guard id != selectedServerID else { return }
        generation += 1
        selectedServerID = id
        snapshots?.selectedServerID = id
        fleet = nil
        screens = nil
        activity = nil
        lastError = nil
        Task { await refresh() }
    }

    // MARK: Service

    /// The service for the selected server: the Watch's own grant when it
    /// has one, otherwise the reachable iPhone.
    var service: (any OperationsService)? {
        guard let server = selectedServer, server.signedIn else { return nil }
        if let serviceOverride { return serviceOverride }
        if let session = session(for: server) { return DirectOperationsService(session: session) }
        guard phoneReachable else { return nil }
        return RelayedOperationsService(serverID: server.id, installationID: server.installationID, channel: phone)
    }

    private func session(for server: WatchContext.Server) -> NativeAuthSession? {
        let key = NativeCredentialKey(serverID: server.id, installationID: server.installationID)
        guard independentServers.contains(server.id), let address = Self.address(server.url) else { return nil }
        if let existing = sessions[key], existing.address == address { return existing }
        let session = NativeAuthSession(key: key, address: address, exchanger: DelegatedTokenClient(address: address), store: credentials)
        sessions[key] = session
        return session
    }

    /// Applies the same address policy as the iPhone app before use.
    static func address(_ url: URL) -> ServerAddress? {
        try? ServerAddressPolicy.normalize(url.absoluteString).get()
    }

    private func refreshIndependence() {
        independentServers = Set(servers.filter { server in
            server.signedIn && (try? credentials.refreshToken(for: NativeCredentialKey(serverID: server.id, installationID: server.installationID))) != nil
        }.map(\.id))
    }

    // MARK: Refresh

    func refresh() async {
        guard let server = selectedServer, let service else {
            lastError = selectedServer == nil ? nil : .relayUnreachable
            return
        }
        let attempt = generation
        isRefreshing = true
        defer { if attempt == generation { isRefreshing = false } }
        async let fleetResult = outcome { () async throws(OperationsError) -> FleetStatus in try await service.fleet() }
        async let screensResult = outcome { () async throws(OperationsError) -> ScreenList in try await service.screens() }
        let (fleetValue, screensValue) = await (fleetResult, screensResult)
        guard attempt == generation else { return }
        let now = Date.now
        switch fleetValue {
        case .success(let value):
            fleet = Received(value: value, at: now)
            lastError = nil
        case .failure(let error):
            handle(error, server: server)
        }
        if case .success(let value) = screensValue { screens = Received(value: value, at: now) }
        if let fleet = fleet?.value, case .success = fleetValue {
            let snapshot = FleetSnapshot(serverID: server.id, installationID: server.installationID, fleet: fleet,
                                         screens: screens?.value, favoriteIDs: favorites[server.id] ?? [])
            try? snapshots?.save(snapshot)
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    func refreshActivity() async {
        guard let server = selectedServer, let service else { return }
        let attempt = generation
        do {
            let value = try await service.activity()
            guard attempt == generation else { return }
            activity = Received(value: value, at: .now)
        } catch {
            guard attempt == generation else { return }
            handle(error, server: server)
        }
    }

    /// A refused Watch credential is deleted; the Watch falls back to the
    /// iPhone and the person can connect it again.
    func handle(_ error: OperationsError, server: WatchContext.Server) {
        lastError = error
        if error == .unauthenticated, independentServers.contains(server.id) {
            discardCredential(serverID: server.id, installationID: server.installationID)
        }
    }

    // MARK: Favorites

    func isFavorite(_ screenID: String) -> Bool {
        guard let id = selectedServerID else { return false }
        return favorites[id]?.contains(screenID) ?? false
    }

    func toggleFavorite(_ screenID: String) {
        guard let id = selectedServerID else { return }
        var list = favorites[id] ?? []
        if let index = list.firstIndex(of: screenID) { list.remove(at: index) } else { list.append(screenID) }
        favorites[id] = list
        saveFavorites()
        phone.sendFavorites(FavoritesUpdate(serverID: id, screenIDs: list))
    }

    private static let favoritesKey = "favorites"

    private static func loadFavorites(from defaults: UserDefaults) -> [UUID: [String]] {
        guard let data = defaults.data(forKey: favoritesKey),
              let value = try? JSONDecoder().decode([UUID: [String]].self, from: data) else { return [:] }
        return value
    }

    private func saveFavorites() {
        if let data = try? JSONEncoder().encode(favorites) { defaults.set(data, forKey: Self.favoritesKey) }
    }

    // MARK: Independent access

    /// Gets this Watch its own grant: the iPhone asks the Server for a
    /// single-use code bound to a challenge whose verifier never leaves the
    /// Watch, and the Watch redeems it.
    func connectIndependently() async throws(OperationsError) {
        guard let server = selectedServer, let address = Self.address(server.url) else { throw .invalid }
        let pkce: PKCEPair
        do {
            pkce = try PKCEPair()
        } catch {
            throw .unavailable
        }
        let code = try await phone.requestDelegation(serverID: server.id, installationID: server.installationID, codeChallenge: pkce.challenge)
        let key = NativeCredentialKey(serverID: server.id, installationID: server.installationID)
        let session = NativeAuthSession(key: key, address: address, exchanger: DelegatedTokenClient(address: address), store: credentials)
        let stored: Bool
        do {
            stored = try await session.completeDelegation(code: code, verifier: pkce.verifier)
        } catch {
            throw error == .rejected ? .unauthenticated : .unavailable
        }
        guard stored else { throw .unavailable }
        sessions[key] = session
        refreshIndependence()
    }

    /// Ends the Watch's own access to the selected server and revokes its grant.
    func disconnectIndependent() async {
        guard let server = selectedServer else { return }
        let key = NativeCredentialKey(serverID: server.id, installationID: server.installationID)
        if let session = self.session(for: server) { await session.signOut() }
        try? credentials.deleteRefreshToken(for: key)
        sessions[key] = nil
        refreshIndependence()
    }

    private func discardCredential(serverID: UUID, installationID: UUID) {
        let key = NativeCredentialKey(serverID: serverID, installationID: installationID)
        if let session = sessions.removeValue(forKey: key) {
            Task { await session.signOut() }
        }
        try? credentials.deleteRefreshToken(for: key)
        snapshots?.delete(serverID: serverID)
        independentServers.remove(serverID)
    }
}

/// Runs a request and keeps its failure as a value.
func outcome<Value>(_ body: () async throws(OperationsError) -> Value) async -> Result<Value, OperationsError> {
    do {
        return .success(try await body())
    } catch {
        return .failure(error)
    }
}
