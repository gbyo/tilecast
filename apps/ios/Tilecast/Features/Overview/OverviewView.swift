import SwiftUI
import TilecastCore
import TilecastOperations

/// The installation at a glance. A sentence and three counts head the
/// page; below them, sections the person orders and hides. Every value is
/// the Server's: the app groups and words it, and decides nothing about
/// status, attention, schedules or recommendations.
///
/// One column on a narrow width. From `twoColumnWidth`, sections that
/// change minute to minute take the wide leading column and the rest the
/// trailing column, each in the person's order.
struct OverviewView: View {
    let store: OperationsStore
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) var host
    @Environment(ScreenPreviewRoute.self) var previews
    @Environment(\.scenePhase) var scenePhase
    @Environment(\.undoManager) var undoManager
    @Environment(\.overviewZoom) var zoom
    @Environment(\.dynamicTypeSize) var typeSize

    @State var runner = ActionRunner<ScreenTarget>()
    @State var customizing = false
    @State var choosingShowNow = false
    @State var refusal: Refusal?
    @State var width: CGFloat = 0
    @Namespace var rotor

    static let twoColumnWidth: CGFloat = 720

    struct Refusal: Identifiable {
        let id = UUID()
        let title: LocalizedStringResource
        let message: LocalizedStringResource
    }

    var overview: OverviewStore { store.overview }
    var fleet: FleetStatus? { store.fleet }
    var isWide: Bool { width >= Self.twoColumnWidth && !typeSize.isAccessibilitySize }
    var readActivity: Bool { fleet?.permissions.readActivity == true }

    var body: some View {
        ScrollView {
            content
                .padding(.horizontal, isWide ? 24 : 16)
                .padding(.top, 4)
                .padding(.bottom, 32)
                .frame(maxWidth: 1200)
                .frame(maxWidth: .infinity)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .navigationTitle(Text(verbatim: fleet?.installationName ?? String(localized: "Overview")))
        .navigationSubtitle(subtitle)
        .refreshable { await refresh(force: true) }
        .toolbar { toolbar }
        .modifier(OverflowMenu(items: overflowItems))
        .overlay { unavailable }
        .task { await keepFresh() }
        .task(id: showsPreviews) {
            // Favorite previews refresh only while they show and the app is
            // active; leaving either stops every lease and capture.
            if showsPreviews { await store.screenPreviews.run() }
        }
        .task { await refreshAccess() }
        .sheet(isPresented: $customizing) {
            CustomizeOverviewSheet(store: store)
        }
        .sheet(isPresented: $choosingShowNow) {
            ShowNowTargetPicker(store: store) { target in
                choosingShowNow = false
                Task { await showNow(target) }
            }
        }
        .actionConfirmations(runner)
        .alert(item: $refusal) { refusal in
            Alert(title: Text(refusal.title), message: Text(refusal.message))
        }
        .accessibilityRotor(Text("Needs Attention")) {
            ForEach(fleet?.attention.items ?? [], id: \.screenId) { item in
                AccessibilityRotorEntry(Text(verbatim: item.screenName), id: "attention:\(item.screenId)", in: rotor)
            }
        }
        .accessibilityRotor(Text("Open Incidents")) {
            ForEach(fleet?.incidents?.items ?? [], id: \.id) { incident in
                AccessibilityRotorEntry(Text(verbatim: incident.title), id: "incident:\(incident.id)", in: rotor)
            }
        }
    }

    @ViewBuilder private var content: some View {
        if let fleet {
            VStack(alignment: .leading, spacing: 28) {
                if let error = store.error {
                    OperationsErrorBanner(error: error) { await refresh(force: true) }
                        .padding(.horizontal, 4)
                }
                FleetSummary(fleet: fleet, openFleet: openFleet)
                takeoverBanner
                if let setup = overview.overview.value?.setup {
                    setupSection(setup)
                }
                if isWide {
                    HStack(alignment: .top, spacing: 20) {
                        column(.primary)
                            .frame(maxWidth: .infinity)
                        column(.secondary)
                            .frame(width: min(380, width * 0.38))
                    }
                } else {
                    VStack(alignment: .leading, spacing: 28) {
                        ForEach(sections) { section($0) }
                    }
                }
            }
        } else if store.error == nil {
            FleetSummary.placeholder
                .padding(.top, 8)
        }
    }

    private var sections: [OverviewSection] {
        overview.preferences?.visibleSections ?? OverviewSection.defaultOrder
    }

    private func column(_ column: OverviewSection.Column) -> some View {
        VStack(alignment: .leading, spacing: 28) {
            ForEach(sections.filter { $0.column == column }) { section($0) }
        }
    }

    @ViewBuilder private func section(_ section: OverviewSection) -> some View {
        switch section {
        case .attention: attentionSection
        case .quickActions: quickActionsSection
        case .favorites: favoritesSection
        case .onAir: onAirSection
        case .comingUp: comingUpSection
        case .availability: availabilitySection
        case .updates: updatesSection
        case .activity: activitySection
        case .contentHealth: contentHealthSection
        case .recommendations: recommendationsSection
        }
    }

    private var subtitle: Text {
        if let updated = store.updatedAt {
            return Text("Updated \(Text(updated, format: .relative(presentation: .named)))")
        }
        return Text(verbatim: "")
    }

    @ViewBuilder private var unavailable: some View {
        if fleet == nil, let error = store.error {
            ContentUnavailableView {
                Label { Text("Overview Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
            } description: {
                Text(error.message)
            } actions: {
                Button("Try Again") { Task { await refresh(force: true) } }
            }
        }
    }

    // MARK: Toolbar

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            ToolbarItem(placement: .topBarTrailing) { customizeButton }
                .visibilityPriority(.high)
        } else {
            ToolbarItem(placement: .topBarTrailing) { customizeButton }
            legacyOverflow
        }
        #else
        ToolbarItem(placement: .topBarTrailing) { customizeButton }
        legacyOverflow
        #endif
    }

    private var customizeButton: some View {
        Button {
            customizing = true
        } label: {
            Label("Customize Overview", systemImage: "slider.horizontal.3")
        }
        .disabled(overview.preferences == nil)
        .accessibilityIdentifier("overview.customize")
    }

    /// Before iOS 27, the overflow items are a menu of their own.
    @ToolbarContentBuilder private var legacyOverflow: some ToolbarContent {
        if fleet?.studioPath != nil {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    overflowItems
                } label: {
                    Label("More", systemImage: "ellipsis")
                }
                .accessibilityIdentifier("overview.more")
            }
        }
    }

    @ViewBuilder private var overflowItems: some View {
        if let studioPath = fleet?.studioPath {
            Button {
                path.append(.studio(path: studioPath, title: fleet?.installationName ?? ""))
            } label: {
                Label("Open in Studio", systemImage: "safari")
            }
            .accessibilityIdentifier("overview.openInStudio")
        }
    }

    // MARK: Reads

    private var showsPreviews: Bool {
        scenePhase == .active && overview.preferences?.isVisible(.favorites) == true
            && overview.preferences?.favorites.screens.isEmpty == false
    }

    /// Reads while the Overview is visible. The fleet and the current
    /// sections read together; history reads once the fleet says whether the
    /// account may read Activity.
    private func keepFresh() async {
        await refresh(force: false)
        while !Task.isCancelled {
            try? await Task.sleep(for: OperationsStore.interval)
            guard !Task.isCancelled else { return }
            await refresh(force: true)
        }
    }

    func refresh(force: Bool) async {
        async let fleet: Void = force ? store.refresh() : store.refreshIfStale()
        async let current: Void = overview.refreshCurrent()
        _ = await (fleet, current)
        await overview.refreshHistory(readActivity: readActivity)
    }

    private func refreshAccess() async {
        if let session = await store.library.session() {
            await store.library.access.refresh(session)
        }
    }

    // MARK: Actions

    var navigation: NativeNavigationModel? { host.page?.bridge.navigation }

    /// Shows the fleet destination, filtered.
    func openFleet(_ filter: FleetFilter) {
        guard let navigation, let id = NativeDestinations.destinationID(for: .fleet, in: navigation) else { return }
        store.fleetFilterRequest = filter
        navigation.selectNative(id)
    }

    var canOpenFleet: Bool {
        navigation.flatMap { NativeDestinations.destinationID(for: .fleet, in: $0) } != nil
    }

    func openScreen(id: String, name: String) {
        path.append(.screen(id: id, name: name))
    }

    var screenActions: [ResourceAction<ScreenTarget>] {
        ScreenActions.actions(.init(
            store: store,
            open: { openScreen(id: $0.id, name: $0.name) },
            preview: previewAction,
            watchLive: previewAction == nil ? nil : { await watchLive($0) },
            bulk: { _, _ in },
            unavailable: { refusal = Refusal(title: "Sign in again to continue.", message: "The app has no credential for this Server.") },
            undoManager: undoManager
        ))
    }

    private var previewAction: ((ScreenTarget) -> Void)? {
        guard let profile = host.directory.activeServer, profile.id == store.serverID,
              host.hasNativeCredential(forServer: profile.id) else { return nil }
        return { target in
            previews.request = .init(screenID: target.id, title: target.name,
                                     serverID: store.serverID, installationID: store.installationID)
        }
    }

    private func watchLive(_ target: ScreenTarget) async {
        await openPresentation(ResourcePresentation.watchLive, title: target.name, refusedTitle: "Watch Live Unavailable") {
            try await $0.screen(id: target.id).presentations
        }
    }

    /// Opens Studio's Show Now flow for the screen or Display Group the
    /// person chose. The Server names the path and says whether it applies.
    func showNow(_ target: ShowNowTarget) async {
        await openPresentation(ResourcePresentation.showNow, title: target.name, refusedTitle: "Show Now Unavailable") { service in
            switch target.kind {
            case .screen: try await service.screen(id: target.id).presentations
            case .group: try await service.group(id: target.id).presentations
            }
        }
    }

    private func openPresentation(_ id: String, title: String, refusedTitle: LocalizedStringResource,
                                  read: (DirectOperationsService) async throws -> [ResourcePresentation]?) async {
        guard let service = await store.service() else {
            refusal = Refusal(title: refusedTitle, message: "Sign in again to continue.")
            return
        }
        do {
            guard let presentation = try await read(service)?.first(where: { $0.id == id }) else {
                refusal = Refusal(title: refusedTitle, message: "This Server doesn’t offer it here.")
                return
            }
            guard presentation.available else {
                refusal = Refusal(title: refusedTitle, message: presentation.reason.map(reasonText) ?? "The Server refused it.")
                return
            }
            if !(await host.openPresentation(path: presentation.path, title: title,
                                             serverID: store.serverID, installationID: store.installationID)) {
                refusal = Refusal(title: refusedTitle, message: "Studio can’t open this now. Try again.")
            }
        } catch {
            refusal = Refusal(title: refusedTitle, message: OperationsError(thrown: error).message)
        }
    }

    var pairScreen: ResourcePresentation? {
        overview.overview.value?.presentations.first { $0.id == ResourcePresentation.addScreen && $0.available }
    }

    func openPairScreen() async {
        guard let pairScreen else { return }
        if !(await host.openPresentation(path: pairScreen.path, title: String(localized: "Add Screen"),
                                         serverID: store.serverID, installationID: store.installationID)) {
            refusal = Refusal(title: "Pair Screen Unavailable", message: "Studio can’t open this now. Try again.")
        }
    }

    var canUpload: Bool {
        store.library.access.can("media.upload") && host.mediaIntake.canBegin
    }

    func upload() {
        _ = host.mediaIntake.beginNative(folderID: nil) { [store] count in
            if count > 0 { Task { await store.media.reload() } }
        }
    }

    var canShowNow: Bool {
        fleet?.permissions.assignContent == true && !(store.screens?.items.isEmpty ?? true)
    }
}

/// Puts items in the system toolbar overflow menu on iOS 27. Earlier
/// systems show them in the toolbar's own menu.
private struct OverflowMenu<Items: View>: ViewModifier {
    let items: Items

    func body(content: Content) -> some View {
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            content.toolbarOverflowMenu { items }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

/// The namespace for zoom transitions from Overview favorites to a screen.
extension EnvironmentValues {
    @Entry var overviewZoom: Namespace.ID?
}
