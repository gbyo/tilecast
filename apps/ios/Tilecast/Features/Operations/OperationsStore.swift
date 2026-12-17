import SwiftUI
import TilecastCore
import TilecastOperations

/// The native reads of one verified connection: the fleet summary and the
/// screen list, from the Server's `/api/v1/operations/*` projections, and
/// the media, playlist, Layout, and schedule libraries.
///
/// One store belongs to one Studio page, so one installation and one sign-in.
/// The native shell creates it with the page and drops it with the page, and
/// `purge()` clears it when the sign-in ends. Nothing here is cached on disk.
/// The Server computes every status, playback state and attention reason;
/// the store only holds its answers and their age.
@MainActor
@Observable
final class OperationsStore {
    let serverID: UUID
    let installationID: UUID

    private(set) var fleet: FleetStatus?
    private(set) var screens: ScreenList?
    private(set) var error: OperationsError?
    private(set) var isRefreshing = false
    /// When the last complete answer arrived.
    private(set) var updatedAt: Date?
    /// The Server's command catalog, for lists and bulk commands. Nil until
    /// it is read, and on a Server without one.
    private(set) var commandCatalog: [CommandAction]?
    /// Commands this connection sent, followed until the Player reports.
    let tracker = OperationTracker()
    /// The library reads of this connection, purged with it.
    let library: LibraryStores
    var media: MediaLibraryStore { library.media }
    /// Screenshots for the screen previews on screen, purged with the
    /// connection. Memory only.
    let screenPreviews: ScreenPreviewCoordinator
    /// The Overview sections the fleet projection does not carry, and the
    /// account's Overview preferences.
    let overview: OverviewStore
    /// A fleet filter that another surface asked for, such as a count on
    /// the Overview. The fleet applies it once and clears it.
    var fleetFilterRequest: FleetFilter?

    /// How old an answer may be before a surface that appears reads again.
    static let freshness: TimeInterval = 15
    /// How often a visible surface reads again.
    static let interval: Duration = .seconds(30)

    @ObservationIgnored private let session: @MainActor () async -> NativeAuthSession?
    @ObservationIgnored private var inflight: Task<Void, Never>?
    @ObservationIgnored private var generation = 0

    init(serverID: UUID, installationID: UUID, session: @escaping @MainActor () async -> NativeAuthSession?) {
        self.serverID = serverID
        self.installationID = installationID
        self.session = session
        library = LibraryStores(session: session)
        overview = OverviewStore(installationID: installationID) {
            await session().map { DirectOperationsService(session: $0) }
        }
        // The coordinator reads the list through this store, which does not
        // exist yet: it reaches it through a weak reference set below.
        let owner = WeakOwner()
        screenPreviews = ScreenPreviewCoordinator(
            service: { await session().map { DirectOperationsService(session: $0) } },
            refreshList: { await owner.store?.refreshScreens() }
        )
        owner.store = self
    }

    @MainActor private final class WeakOwner {
        weak var store: OperationsStore?
    }

    convenience init?(host: StudioHost) {
        guard let profile = host.directory.activeServer else { return nil }
        let serverID = profile.id
        let installationID = profile.installationID
        self.init(serverID: serverID, installationID: installationID) { [weak host] in
            await host?.nativeSession(forServer: serverID, installationID: installationID)
        }
    }

    /// The operations service of this connection, or nil when the app has no
    /// native credential for it (for example after sign-out).
    func service() async -> DirectOperationsService? {
        await session().map { DirectOperationsService(session: $0) }
    }

    /// Screen management: the command catalog, Player settings, and
    /// default content.
    func management() async -> ScreenManagementService? {
        await session().map { ScreenManagementService(session: $0) }
    }

    /// Reads the command catalog once per connection. A Server without the
    /// catalog leaves it nil, and the app offers its own short list.
    func loadCommandCatalog() async {
        guard commandCatalog == nil, let management = await management() else { return }
        let generation = generation
        guard let catalog = try? await management.commandCatalog(), generation == self.generation else { return }
        commandCatalog = catalog
    }

    /// A command's label: the catalog's, else the app's own.
    func commandTitle(_ commandType: String) -> LocalizedStringResource {
        if let title = commandCatalog?.first(where: { $0.commandType == commandType })?.title {
            return LocalizedStringResource(stringLiteral: title)
        }
        return ScreenActionStyle(commandType).label
    }

    func bulkCommands() async -> BulkScreenCommands? {
        await session().map { BulkScreenCommands(session: $0) }
    }

    var permissions: OperationsPermissions? { fleet?.permissions }

    func isStale(at now: Date = .now) -> Bool {
        guard let updatedAt else { return true }
        return now.timeIntervalSince(updatedAt) > Self.freshness
    }

    /// Reads the fleet and the screen list. Concurrent callers share one
    /// read, so several surfaces that appear together send one request each.
    func refresh() async {
        if let inflight { return await inflight.value }
        let generation = generation
        let task = Task { [weak self] in
            guard let self else { return }
            isRefreshing = true
            defer { isRefreshing = false }
            guard let service = await service() else {
                if generation == self.generation { error = .unauthenticated }
                return
            }
            do {
                async let fleet = service.fleet()
                async let screens = service.screens()
                let (fleetValue, screensValue) = try await (fleet, screens)
                // A purge while the read was in flight drops its answer.
                guard generation == self.generation else { return }
                self.fleet = fleetValue
                self.screens = screensValue
                self.error = nil
                self.updatedAt = .now
                screenPreviews.update(screensValue.items)
            } catch {
                guard generation == self.generation else { return }
                self.error = OperationsError(thrown: error)
            }
        }
        inflight = task
        await task.value
        inflight = nil
    }

    /// Reads the screen list alone, for the preview states it carries. A
    /// full refresh in flight answers it instead.
    func refreshScreens() async {
        if let inflight { return await inflight.value }
        let generation = generation
        guard let service = await service() else { return }
        do throws(OperationsError) {
            let screens = try await service.screens()
            guard generation == self.generation else { return }
            self.screens = screens
            screenPreviews.update(screens.items)
        } catch {
            // The next full refresh reports the failure.
        }
    }

    func refreshIfStale() async {
        if isStale() { await refresh() }
    }

    /// Reads again while a surface is visible. Call from that surface's
    /// `.task`, which cancels the loop when it goes away.
    func keepFresh() async {
        await refreshIfStale()
        while !Task.isCancelled {
            try? await Task.sleep(for: Self.interval)
            guard !Task.isCancelled else { return }
            await refresh()
        }
    }

    /// Forgets everything this connection read and stops following its
    /// commands: for a sign-out, a revoked credential, or a changed
    /// installation.
    func purge() {
        generation += 1
        inflight?.cancel()
        inflight = nil
        fleet = nil
        screens = nil
        error = nil
        updatedAt = nil
        commandCatalog = nil
        tracker.discard(serverID: serverID)
        screenPreviews.purge()
        library.purge()
        overview.purge()
        fleetFilterRequest = nil
    }

    /// The row of a screen from the last list, for menus and titles.
    func row(_ id: String) -> ScreenRow? {
        screens?.items.first { $0.id == id }
    }
}
