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

/// How the Watch reached the selected server last.
enum WatchAccess: Equatable {
    /// The Watch's own delegated grant answered.
    case independent
    /// The paired iPhone relayed the answer.
    case iPhone
    /// The last request reached the Server by neither way.
    case unavailable
    /// Nothing has been asked since the server was selected.
    case unknown
}

/// The server and installation that the Watch shows. A change of either,
/// or a sign-out, ends navigation, operations, and data of the old one.
struct WatchScope: Hashable {
    let serverID: UUID
    let installationID: UUID
}

/// Screens the person opened on one installation, newest first.
struct RecentScreens: Codable, Hashable {
    var installationID: UUID
    var screens: [String]

    static let limit = 10
}

/// Content the person showed with Show Now on one installation, newest first.
struct RecentContent: Codable {
    var installationID: UUID
    var items: [ContentItem]

    static let limit = 5
}

/// The state of the Watch app: the servers the iPhone shared, the selected
/// one, its projections, the person's favorites, and the actions in
/// progress.
@MainActor
@Observable
final class WatchModel {
    private(set) var servers: [WatchContext.Server] = []
    private(set) var selectedServerID: UUID?
    private(set) var phoneReachable = false
    /// Servers for which this Watch holds its own credential.
    private(set) var independentServers: Set<UUID> = []
    /// How the last answer for the selected server arrived.
    private(set) var access: WatchAccess = .unknown

    private(set) var fleet: Received<FleetStatus>?
    private(set) var screens: Received<ScreenList>?
    private(set) var activity: Received<ActivityFeed>?
    /// The failure of the last fleet refresh. It shows with cached values.
    private(set) var lastError: OperationsError?
    private(set) var screensError: OperationsError?
    private(set) var activityError: OperationsError?
    private(set) var isRefreshing = false
    private(set) var favorites: [UUID: Favorites] = [:]
    private(set) var recents: [UUID: RecentScreens] = [:]
    private(set) var recentContent: [UUID: RecentContent] = [:]

    /// Actions in progress and their results, for every view.
    let operations: OperationTracker

    @ObservationIgnored private let phone: PhoneConnection
    @ObservationIgnored private let credentials: any NativeCredentialStore
    @ObservationIgnored private let snapshots: SnapshotStore?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var sessions: [NativeCredentialKey: NativeAuthSession] = [:]
    /// Increases whenever the scope changes, so a late answer for the old
    /// scope is dropped.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var refreshTask: (id: Int, generation: Int, task: Task<Void, Never>)?
    @ObservationIgnored private var refreshCount = 0
    @ObservationIgnored private var lastRefresh: Date?
    @ObservationIgnored private var cachedService: (key: ServiceKey, service: any OperationsService)?
    /// Answers every request instead of the Server, in Debug fixture launches.
    @ObservationIgnored var serviceOverride: (any OperationsService)?

    /// A refresh within this time of the last one is skipped unless the
    /// person asks for it.
    static let refreshSpacing: TimeInterval = 10

    init(phone: PhoneConnection, credentials: any NativeCredentialStore, snapshots: SnapshotStore?, defaults: UserDefaults,
         operations: OperationTracker = OperationTracker()) {
        self.phone = phone
        self.credentials = credentials
        self.snapshots = snapshots
        self.defaults = defaults
        self.operations = operations
        favorites = Self.load([UUID: Favorites].self, key: Self.favoritesKey, from: defaults) ?? [:]
        recents = Self.load([UUID: RecentScreens].self, key: Self.recentsKey, from: defaults) ?? [:]
        recentContent = Self.load([UUID: RecentContent].self, key: Self.recentContentKey, from: defaults) ?? [:]
        phone.onContext = { [weak self] in self?.apply($0) }
        phone.onReachabilityChange = { [weak self] reachable in
            guard let self, reachable != self.phoneReachable else { return }
            self.phoneReachable = reachable
            if reachable { Task { await self.refresh() } }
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

    /// The scope of a signed-in selected server.
    var scope: WatchScope? {
        guard let server = selectedServer, server.signedIn else { return nil }
        return WatchScope(serverID: server.id, installationID: server.installationID)
    }

    /// Whether a request can leave the Watch now. Nothing is queued for later.
    var canReach: Bool { service != nil }

    /// The cached summary of the selected server, shown before the first
    /// refresh. Its time is the Server's.
    var cachedSnapshot: FleetSnapshot? {
        guard let scope else { return nil }
        return snapshots?.snapshot(serverID: scope.serverID, installationID: scope.installationID)
    }

    // MARK: Context from the iPhone

    func apply(_ context: WatchContext) {
        let previous = Dictionary(uniqueKeysWithValues: servers.map { ($0.id, $0) })
        let previousScope = scope
        servers = context.servers
        let known = Set(context.servers.map(\.id))
        for server in context.servers {
            let old = previous[server.id]
            let changedInstallation = old != nil && old?.installationID != server.installationID
            // A sign-out on the iPhone, or a server that now names another
            // installation, ends the Watch's own access and its actions.
            let changedAddress = old != nil && old?.url != server.url
            if !server.signedIn || changedInstallation || changedAddress {
                discardCredential(serverID: server.id, installationID: old?.installationID ?? server.installationID)
                operations.discard(serverID: server.id)
            }
            if favorites[server.id].map({ $0.installationID != server.installationID }) ?? false { favorites[server.id] = nil }
            if recents[server.id].map({ $0.installationID != server.installationID }) ?? false { recents[server.id] = nil }
            if recentContent[server.id].map({ $0.installationID != server.installationID }) ?? false { recentContent[server.id] = nil }
        }
        for id in previous.keys where !known.contains(id) {
            if let old = previous[id] { discardCredential(serverID: id, installationID: old.installationID) }
            operations.discard(serverID: id)
            favorites[id] = nil
            recents[id] = nil
            recentContent[id] = nil
        }
        snapshots?.delete(except: known)
        // The Watch edits favorites; the iPhone keeps a copy that restores
        // them on a new Watch.
        for (id, list) in context.favorites where favorites[id] == nil {
            if let server = context.servers.first(where: { $0.id == id }), server.installationID == list.installationID {
                favorites[id] = list
            }
        }
        save(favorites, key: Self.favoritesKey)
        save(recents, key: Self.recentsKey)
        save(recentContent, key: Self.recentContentKey)
        // The iPhone's summary counts only for a signed-in server of the
        // same installation, and only when it is newer than the Watch's.
        for snapshot in context.snapshots {
            guard let server = context.servers.first(where: { $0.id == snapshot.serverID }),
                  server.signedIn, server.installationID == snapshot.installationID else { continue }
            let current = snapshots?.snapshot(serverID: snapshot.serverID, installationID: snapshot.installationID)
            if current.map({ $0.generatedAt < snapshot.generatedAt }) ?? true {
                try? snapshots?.save(snapshot.with(favorites: favorites[server.id] ?? Favorites(installationID: server.installationID)))
            }
        }
        refreshIndependence()
        if selectedServerID == nil || !known.contains(selectedServerID!) {
            select(context.selectedServerID.flatMap { id in known.contains(id) ? id : nil } ?? context.servers.first?.id)
        } else if scope != previousScope || previous[selectedServerID!]?.url != selectedServer?.url {
            invalidate()
            Task { await refresh(force: true) }
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    func select(_ id: UUID?) {
        guard id != selectedServerID else { return }
        selectedServerID = id
        snapshots?.selectedServerID = id
        invalidate()
        Task { await refresh(force: true) }
    }

    /// Selects the signed-in server of an installation, for a link from a
    /// complication. False when this Watch has none.
    func select(installationID: UUID) -> Bool {
        if scope?.installationID == installationID { return true }
        guard let server = servers.first(where: { $0.installationID == installationID && $0.signedIn }) else { return false }
        select(server.id)
        return true
    }

    /// Drops everything shown for the old scope. Answers still in flight
    /// for it are ignored when they arrive.
    private func invalidate() {
        generation += 1
        fleet = nil
        screens = nil
        activity = nil
        lastError = nil
        screensError = nil
        activityError = nil
        isRefreshing = false
        access = .unknown
        lastRefresh = nil
        refreshTask = nil
        cachedService = nil
    }

    // MARK: Service

    private struct ServiceKey: Equatable {
        let scope: WatchScope
        let independent: Bool
        let phoneReachable: Bool
        let generation: Int
    }

    /// The service for the selected server. With its own grant the Watch
    /// calls the Server directly, and a read that cannot reach the Server
    /// tries the iPhone. Without one, every request goes through the
    /// reachable iPhone. Nil when neither can carry a request now.
    var service: (any OperationsService)? {
        if let serviceOverride { return serviceOverride }
        guard let scope, let server = selectedServer else { return nil }
        let independent = independentServers.contains(server.id)
        guard independent || phoneReachable else { return nil }
        let key = ServiceKey(scope: scope, independent: independent, phoneReachable: phoneReachable, generation: generation)
        if let cachedService, cachedService.key == key { return cachedService.service }
        let relay = phoneReachable
            ? RelayedOperationsService(serverID: server.id, installationID: server.installationID, channel: phone) : nil
        let generation = generation
        let report: @Sendable (OperationsTransport?) -> Void = { [weak self] transport in
            Task { @MainActor in self?.record(transport, generation: generation) }
        }
        let service: any OperationsService
        if independent, let session = session(for: server) {
            service = FallbackOperationsService(primary: DirectOperationsService(session: session), transport: .direct,
                                                fallback: relay, onResult: report)
        } else if let relay {
            service = FallbackOperationsService(primary: relay, transport: .iPhone, fallback: nil, onResult: report)
        } else {
            return nil
        }
        cachedService = (key, service)
        return service
    }

    private func record(_ transport: OperationsTransport?, generation: Int) {
        guard generation == self.generation else { return }
        let next: WatchAccess = switch transport {
        case .direct: .independent
        case .iPhone: .iPhone
        case nil: .unavailable
        }
        if next != access { access = next }
    }

    private func session(for server: WatchContext.Server) -> NativeAuthSession? {
        let key = NativeCredentialKey(serverID: server.id, installationID: server.installationID)
        guard independentServers.contains(server.id), let address = Self.address(server.url) else { return nil }
        if let existing = sessions[key], existing.address == address { return existing }
        let session = NativeAuthSession(key: key, address: address, exchanger: DelegatedTokenClient(address: address), store: credentials, identityClient: InstallationIdentityClient())
        sessions[key] = session
        return session
    }

    /// Applies the same address policy as the iPhone app before use.
    static func address(_ url: URL) -> ServerAddress? {
        try? ServerAddressPolicy.normalize(url.absoluteString).get()
    }

    private func refreshIndependence() {
        let next = Set(servers.filter { server in
            server.signedIn && (try? credentials.refreshToken(for: NativeCredentialKey(serverID: server.id, installationID: server.installationID))) != nil
        }.map(\.id))
        if next != independentServers { independentServers = next }
    }

    // MARK: Refresh

    /// Reads the fleet and screen projections. Calls while one refresh runs
    /// wait for it instead of starting another, and a refresh soon after
    /// the last one is skipped unless `force` is set.
    func refresh(force: Bool = false) async {
        if let running = refreshTask, running.generation == generation {
            await running.task.value
            return
        }
        if !force, let lastRefresh, Date.now.timeIntervalSince(lastRefresh) < Self.refreshSpacing { return }
        refreshCount += 1
        let id = refreshCount, attempt = generation
        let task = Task { await performRefresh(generation: attempt) }
        refreshTask = (id, attempt, task)
        await task.value
        if refreshTask?.id == id { refreshTask = nil }
    }

    private func performRefresh(generation attempt: Int) async {
        guard let scope else { return }
        guard let service else {
            lastError = .relayUnreachable
            access = .unavailable
            return
        }
        isRefreshing = true
        defer { if attempt == generation { isRefreshing = false } }
        async let fleetResult = outcome { () async throws(OperationsError) -> FleetStatus in try await service.fleet() }
        async let screensResult = outcome { () async throws(OperationsError) -> ScreenList in try await service.screens() }
        let (fleetValue, screensValue) = await (fleetResult, screensResult)
        guard attempt == generation else { return }
        let now = Date.now
        lastRefresh = now
        switch screensValue {
        case .success(let value):
            screens = Received(value: value, at: now)
            screensError = nil
        case .failure(let error):
            screensError = error
        }
        switch fleetValue {
        case .success(let value):
            guard UUID(uuidString: value.installationId) == scope.installationID else {
                // The address now answers for another installation.
                handle(.unauthenticated, scope: scope)
                return
            }
            fleet = Received(value: value, at: now)
            lastError = nil
            saveSnapshot()
        case .failure(let error):
            handle(error, scope: scope)
        }
    }

    func refreshActivity() async {
        guard let scope else { return }
        guard let service else {
            activityError = .relayUnreachable
            return
        }
        let attempt = generation
        do {
            let value = try await service.activity()
            guard attempt == generation else { return }
            activity = Received(value: value, at: .now)
            activityError = nil
        } catch {
            guard attempt == generation else { return }
            activityError = error
            if error == .unauthenticated || error == .forbidden { handle(error, scope: scope) }
        }
    }

    /// A refusal means the account's access changed, so cached projections
    /// are dropped rather than shown as if they were still allowed. A
    /// refused Watch credential is deleted, and reads go through the iPhone.
    private func handle(_ error: OperationsError, scope: WatchScope) {
        lastError = error
        guard error == .unauthenticated || error == .forbidden else { return }
        fleet = nil
        screens = nil
        activity = nil
        snapshots?.delete(serverID: scope.serverID)
        WidgetCenter.shared.reloadAllTimelines()
        if error == .unauthenticated, independentServers.contains(scope.serverID) {
            discardCredential(serverID: scope.serverID, installationID: scope.installationID)
            cachedService = nil
            if phoneReachable { Task { await refresh(force: true) } }
        }
    }

    private func saveSnapshot() {
        guard let scope else { return }
        let favorites = favorites[scope.serverID]
        if let fleet = fleet?.value {
            try? snapshots?.save(FleetSnapshot(serverID: scope.serverID, installationID: scope.installationID, fleet: fleet,
                                              screens: screens?.value, favorites: favorites))
        } else if let cached = cachedSnapshot {
            try? snapshots?.save(cached.with(favorites: favorites ?? Favorites(installationID: scope.installationID)))
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Favorites and recents

    var currentFavorites: Favorites? {
        guard let scope else { return nil }
        return favorites[scope.serverID] ?? Favorites(installationID: scope.installationID)
    }

    func isFavorite(screen id: String) -> Bool { currentFavorites?.contains(screen: id) ?? false }
    func isFavorite(group id: String) -> Bool { currentFavorites?.contains(group: id) ?? false }

    func toggleFavorite(screen id: String) { changeFavorites { $0.toggle(screen: id) } }
    func toggleFavorite(group id: String) { changeFavorites { $0.toggle(group: id) } }
    func moveFavorites(screens moved: [String], before target: String?) { changeFavorites { $0.move(screens: moved, before: target) } }
    func moveFavorites(groups moved: [String], before target: String?) { changeFavorites { $0.move(groups: moved, before: target) } }

    /// Saves the change, rebuilds the summary that widgets read, and sends
    /// the favorites to the iPhone.
    private func changeFavorites(_ change: (inout Favorites) -> Void) {
        guard let scope, var list = currentFavorites else { return }
        change(&list)
        favorites[scope.serverID] = list
        save(favorites, key: Self.favoritesKey)
        saveSnapshot()
        phone.sendFavorites(FavoritesUpdate(serverID: scope.serverID, favorites: list))
    }

    var recentScreens: [String] {
        guard let scope else { return [] }
        return recents[scope.serverID]?.screens ?? []
    }

    func recordVisit(screen id: String) {
        guard let scope else { return }
        var list = recents[scope.serverID] ?? RecentScreens(installationID: scope.installationID, screens: [])
        guard list.screens.first != id else { return }
        list.screens.removeAll { $0 == id }
        list.screens.insert(id, at: 0)
        list.screens = Array(list.screens.prefix(RecentScreens.limit))
        recents[scope.serverID] = list
        save(recents, key: Self.recentsKey)
    }

    var currentRecentContent: [ContentItem] {
        guard let scope else { return [] }
        return recentContent[scope.serverID]?.items ?? []
    }

    private func recordShown(_ item: ContentItem) {
        guard let scope else { return }
        var list = recentContent[scope.serverID] ?? RecentContent(installationID: scope.installationID, items: [])
        list.items.removeAll { $0.id == item.id }
        list.items.insert(item, at: 0)
        list.items = Array(list.items.prefix(RecentContent.limit))
        recentContent[scope.serverID] = list
        save(recentContent, key: Self.recentContentKey)
    }

    private static let favoritesKey = "favorites.v2"
    private static let recentsKey = "recents"
    private static let recentContentKey = "recentContent"

    private static func load<Value: Decodable>(_ type: Value.Type, key: String, from defaults: UserDefaults) -> Value? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Value.self, from: $0) }
    }

    private func save(_ value: some Encodable, key: String) {
        if let data = try? JSONEncoder().encode(value) { defaults.set(data, forKey: key) }
    }

    // MARK: Actions

    /// Sends one Player command through the tracker. Nil when no request
    /// can leave the Watch now; nothing is queued.
    @discardableResult
    func send(_ action: ScreenAction, screenID: String, screenName: String) -> UUID? {
        guard let scope, let service else { return nil }
        return operations.sendCommand(action.commandType, screenID: screenID, screenName: screenName,
                                      serverID: scope.serverID, installationID: scope.installationID, service: service)
    }

    @discardableResult
    func send(_ action: GroupAction, groupID: String, groupName: String) -> UUID? {
        guard let scope, let service else { return nil }
        return operations.sendGroupCommand(action, groupID: groupID, groupName: groupName,
                                           serverID: scope.serverID, installationID: scope.installationID, service: service)
    }

    @discardableResult
    func showNow(_ request: ShowNowRequest, content: ContentItem, targetName: String) -> UUID? {
        guard let scope, let service else { return nil }
        recordShown(content)
        return operations.showNow(request, contentName: content.name, targetName: targetName,
                                  serverID: scope.serverID, installationID: scope.installationID, service: service)
    }

    /// The selected server's operations, newest first.
    var currentOperations: [TrackedOperation] {
        guard let scope else { return [] }
        return operations.operations.filter { $0.serverID == scope.serverID && $0.installationID == scope.installationID }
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
        let key = NativeCredentialKey(serverID: server.id, installationID: server.installationID)
        guard server.signedIn, sessions[key] == nil else { throw .invalid }
        let session = NativeAuthSession(key: key, address: address, exchanger: DelegatedTokenClient(address: address), store: credentials, identityClient: InstallationIdentityClient())
        sessions[key] = session
        var completed = false
        defer {
            if !completed, sessions[key] === session { sessions[key] = nil }
        }
        let code = try await phone.requestDelegation(serverID: server.id, installationID: server.installationID, codeChallenge: pkce.challenge)
        guard let identity = try? await InstallationIdentityClient().identity(at: address),
              identity.installationID == server.installationID,
              sessions[key] === session,
              servers.contains(where: { $0.id == server.id && $0.installationID == server.installationID && $0.url == server.url && $0.signedIn })
        else { throw .unauthenticated }
        let stored: Bool
        do {
            stored = try await session.completeDelegation(code: code, verifier: pkce.verifier)
        } catch {
            throw error == .rejected ? .unauthenticated : .unavailable
        }
        guard stored else { throw .unavailable }
        guard sessions[key] === session else { throw .unauthenticated }
        completed = true
        cachedService = nil
        refreshIndependence()
    }

    /// Ends the Watch's own access to the selected server and revokes its grant.
    func disconnectIndependent() async {
        guard let server = selectedServer else { return }
        let key = NativeCredentialKey(serverID: server.id, installationID: server.installationID)
        if let session = sessions[key] ?? self.session(for: server) {
            session.cancelPendingSignIn()
            await session.signOut()
        }
        try? credentials.deleteRefreshToken(for: key)
        sessions[key] = nil
        cachedService = nil
        refreshIndependence()
        access = .unknown
    }

    private func discardCredential(serverID: UUID, installationID: UUID) {
        let key = NativeCredentialKey(serverID: serverID, installationID: installationID)
        if let session = sessions.removeValue(forKey: key) {
            session.cancelPendingSignIn()
            Task { await session.discard() }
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
