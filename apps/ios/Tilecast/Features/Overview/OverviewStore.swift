import SwiftUI
import TilecastCore
import TilecastOperations

/// One Overview section's read: its last answer and its last failure. A
/// failure in one section leaves every other section, and its own last
/// answer, on screen.
struct SectionRead<Value> {
    var value: Value?
    var error: OperationsError?
    var isLoading = false

    /// The Server refused the read for this account.
    var isForbidden: Bool { error == .forbidden }
}

/// The Overview reads that the fleet projection does not carry, and the
/// person's Overview preferences. It belongs to one `OperationsStore`, so to
/// one installation and one sign-in, and `purge()` clears it with that
/// store. Nothing here is cached on disk except the preferences, which hold
/// identifiers only.
@MainActor
@Observable
final class OverviewStore {
    private(set) var overview = SectionRead<OperationsOverview>()
    private(set) var contentHealth = SectionRead<ContentHealthReport>()
    private(set) var activity = SectionRead<ActivityFeed>()
    private(set) var availability: [UptimeWindow: SectionRead<AvailabilitySummary>] = [:]
    /// Nil until the Server names the signed-in account.
    private(set) var preferences: OverviewPreferences?

    @ObservationIgnored private let installationID: UUID
    @ObservationIgnored private let service: @MainActor () async -> DirectOperationsService?
    @ObservationIgnored private let storage: OverviewPreferencesStorage
    @ObservationIgnored private var accountID: String?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var inflight: Task<Void, Never>?

    init(installationID: UUID, storage: OverviewPreferencesStorage = .init(),
         service: @escaping @MainActor () async -> DirectOperationsService?) {
        self.installationID = installationID
        self.storage = storage
        self.service = service
    }

    // MARK: Reads

    /// Reads the current sections: the Overview projection and content
    /// health, in parallel, each failing on its own. Concurrent callers
    /// share one read.
    func refreshCurrent() async {
        if let inflight { return await inflight.value }
        let generation = generation
        let task = Task { [weak self] in
            guard let self, let service = await service() else { return }
            async let overview: Void = readOverview(service, generation)
            async let health: Void = readContentHealth(service, generation)
            _ = await (overview, health)
            if let id = self.overview.value?.accountId { adopt(accountID: id) }
        }
        inflight = task
        await task.value
        inflight = nil
    }

    /// Reads recent activity and the availability chart. The Overview calls
    /// this after the fleet arrives, so history never holds back the current
    /// state. Without activity.read nothing is requested.
    func refreshHistory(readActivity: Bool) async {
        guard readActivity else {
            activity = SectionRead(error: .forbidden)
            availability[preferences?.chartWindow ?? .week] = SectionRead(error: .forbidden)
            return
        }
        guard let service = await service() else { return }
        let generation = generation
        async let feed: Void = readActivityFeed(service, generation)
        async let chart: Void = refreshAvailability(service: service, generation: generation)
        _ = await (feed, chart)
    }

    /// Reads the account's preferences when no Overview read has named the
    /// account yet, for a surface such as the fleet that offers favorites.
    func loadPreferencesIfNeeded() async {
        guard preferences == nil else { return }
        await refreshCurrent()
    }

    /// Reads the chart window the person chose, if it is not already read.
    func selectWindow(_ window: UptimeWindow, readActivity: Bool) async {
        update(actionName: nil, undoManager: nil) { $0.chartWindow = window }
        guard readActivity else {
            availability[window] = SectionRead(error: .forbidden)
            return
        }
        guard availability[window]?.value == nil, let service = await service() else { return }
        await refreshAvailability(service: service, generation: generation)
    }

    private func refreshAvailability(service: DirectOperationsService, generation: Int) async {
        let window = preferences?.chartWindow ?? .week
        availability[window, default: .init()].isLoading = true
        do {
            let report = try await service.uptime(window: window)
            guard generation == self.generation else { return }
            availability[window] = SectionRead(value: AvailabilitySummary(report: report, window: window))
        } catch {
            guard generation == self.generation else { return }
            availability[window]?.isLoading = false
            guard !Task.isCancelled else { return }
            availability[window]?.error = OperationsError(thrown: error)
        }
    }

    private func readOverview(_ service: DirectOperationsService, _ generation: Int) async {
        await read(\.overview, generation) { try await service.overview() }
    }

    private func readContentHealth(_ service: DirectOperationsService, _ generation: Int) async {
        await read(\.contentHealth, generation) { try await service.contentHealth() }
    }

    private func readActivityFeed(_ service: DirectOperationsService, _ generation: Int) async {
        await read(\.activity, generation) { try await service.activity() }
    }

    private func read<Value>(_ keyPath: ReferenceWritableKeyPath<OverviewStore, SectionRead<Value>>, _ generation: Int,
                             _ operation: () async throws -> Value) async {
        self[keyPath: keyPath].isLoading = true
        do {
            let value = try await operation()
            guard generation == self.generation else { return }
            self[keyPath: keyPath] = SectionRead(value: value)
        } catch {
            guard generation == self.generation else { return }
            self[keyPath: keyPath].isLoading = false
            // A refresh the view cancelled keeps the last answer.
            guard !Task.isCancelled else { return }
            self[keyPath: keyPath].error = OperationsError(thrown: error)
        }
    }

    private func adopt(accountID id: String) {
        guard id != accountID else { return }
        accountID = id
        preferences = storage.load(installationID: installationID, accountID: id)
    }

    // MARK: Preferences

    /// Changes the preferences, saves them, and registers the reverse change
    /// with the undo manager.
    func update(actionName: LocalizedStringResource?, undoManager: UndoManager?, _ change: (inout OverviewPreferences) -> Void) {
        guard var next = preferences, let accountID else { return }
        let previous = next
        change(&next)
        guard next != previous else { return }
        preferences = next
        storage.save(next, accountID: accountID)
        guard let undoManager else { return }
        undoManager.registerUndo(withTarget: self) { store in
            MainActor.assumeIsolated {
                store.replace(with: previous, undoManager: undoManager, actionName: actionName)
            }
        }
        if let actionName { undoManager.setActionName(String(localized: actionName)) }
    }

    private func replace(with value: OverviewPreferences, undoManager: UndoManager, actionName: LocalizedStringResource?) {
        update(actionName: actionName, undoManager: undoManager) { $0 = value }
    }

    func isFavorite(screen id: String) -> Bool { preferences?.favorites.contains(screen: id) == true }
    func isFavorite(group id: String) -> Bool { preferences?.favorites.contains(group: id) == true }

    func toggleFavorite(screen id: String, undoManager: UndoManager?) {
        let adding = !isFavorite(screen: id)
        update(actionName: adding ? "Add to Favorites" : "Remove from Favorites", undoManager: undoManager) {
            $0.favorites.toggle(screen: id)
        }
    }

    func toggleFavorite(group id: String, undoManager: UndoManager?) {
        let adding = !isFavorite(group: id)
        update(actionName: adding ? "Add to Favorites" : "Remove from Favorites", undoManager: undoManager) {
            $0.favorites.toggle(group: id)
        }
    }

    /// The recommendations the person has not dismissed for their current
    /// subject, in the Server's order.
    var recommendations: [OverviewRecommendation] {
        let items = overview.value?.recommendations ?? []
        guard let preferences else { return items }
        return items.filter { !preferences.isDismissed($0) }
    }

    /// Forgets every read and the account: for a sign-out, a revoked
    /// credential, or a changed installation. Saved preferences stay on the
    /// device for the account's next sign-in.
    func purge() {
        generation += 1
        inflight?.cancel()
        inflight = nil
        overview = .init()
        contentHealth = .init()
        activity = .init()
        availability = [:]
        preferences = nil
        accountID = nil
    }
}
