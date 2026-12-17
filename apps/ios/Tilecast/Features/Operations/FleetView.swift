import SwiftUI
import TilecastCore
import TilecastOperations

/// Which screens the fleet shows. Every value reads the Server's computed
/// status or attention; none computes its own.
enum FleetFilter: String, CaseIterable, Identifiable {
    case all, attention, online, playing, connected, offline, disabled
    var id: String { rawValue }

    var label: LocalizedStringResource {
        switch self {
        case .all: "All Screens"
        case .attention: "Needs Attention"
        case .online: "Online"
        case .playing: "Playing Normally"
        case .connected: "Connected"
        case .offline: "Offline"
        case .disabled: "Disabled"
        }
    }

    func includes(_ row: ScreenRow) -> Bool {
        switch self {
        case .all: true
        case .attention: !row.attention.isEmpty
        case .online: row.status == "online"
        case .playing: row.playback.state == "healthy"
        case .connected: ScreenStatusStyle.isConnected(row.status)
        case .offline: row.status == "offline" || row.status == "stale"
        case .disabled: row.status == "disabled" || row.status == "revoked"
        }
    }
}

enum FleetSort: String, CaseIterable, Identifiable {
    case name, attention, lastContact
    var id: String { rawValue }

    var label: LocalizedStringResource {
        switch self {
        case .name: "Name"
        case .attention: "Attention First"
        case .lastContact: "Last Contact"
        }
    }

    func sorted(_ rows: [ScreenRow]) -> [ScreenRow] {
        switch self {
        case .name:
            rows.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        case .attention:
            rows.sorted {
                if $0.attention.isEmpty != $1.attention.isEmpty { return !$0.attention.isEmpty }
                return $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }
        case .lastContact:
            rows.sorted { ($0.lastContactAt ?? .distantPast) > ($1.lastContactAt ?? .distantPast) }
        }
    }
}

enum FleetLayout: String, CaseIterable, Identifiable {
    case list, grid, table
    var id: String { rawValue }

    var label: LocalizedStringResource {
        switch self {
        case .list: "List"
        case .grid: "Grid"
        case .table: "Table"
        }
    }

    var symbol: String {
        switch self {
        case .list: "list.bullet"
        case .grid: "square.grid.2x2"
        case .table: "tablecells"
        }
    }
}

/// The fleet: every screen this account can see, as the Server's
/// operations projection reports it.
struct FleetView: View {
    let store: OperationsStore
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) private var host
    @Environment(ScreenPreviewRoute.self) private var previews
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.undoManager) private var undoManager
    @AppStorage("fleet.layout") private var layout = FleetLayout.list
    @State private var filter = FleetFilter.all
    @State private var sort = FleetSort.name
    @State private var search = ""
    @State private var selection = Set<String>()
    @State private var editMode = EditMode.inactive
    @State private var runner = ActionRunner<ScreenTarget>()
    @State private var bulk: BulkCommandRequest?
    @State private var commandUnavailable = false
    @State private var watchLiveRefusal: LocalizedStringResource?

    private var rows: [ScreenRow] {
        let items = store.screens?.items ?? []
        let query = search.trimmingCharacters(in: .whitespaces)
        let matching = items.filter { row in
            filter.includes(row) && (query.isEmpty
                || row.name.localizedStandardContains(query)
                || row.location.localizedStandardContains(query)
                || (row.nowPlayingName?.localizedStandardContains(query) ?? false))
        }
        return sort.sorted(matching)
    }

    private var effectiveLayout: FleetLayout {
        layout == .table && horizontalSizeClass == .compact ? .list : layout
    }

    private var actions: [ResourceAction<ScreenTarget>] {
        ScreenActions.actions(.init(
            store: store,
            open: { path.append(.screen(id: $0.id, name: $0.name)) },
            preview: previewAction,
            watchLive: previewAction == nil ? nil : { await watchLive($0) },
            bulk: { command, targets in bulk = BulkCommandRequest(commandType: command, targets: targets) },
            unavailable: { commandUnavailable = true },
            undoManager: undoManager
        ))
    }

    private var previewAction: ((ScreenTarget) -> Void)? {
        guard let profile = host.directory.activeServer, profile.id == store.serverID,
              host.nativeAuth?.key.serverID == profile.id, store.screens != nil else { return nil }
        return { target in
            previews.request = .init(screenID: target.id, title: target.name,
                                     serverID: store.serverID, installationID: store.installationID)
        }
    }

    /// Reads the screen's detail for the Watch Live path the Server gives,
    /// then opens it. Nothing starts a stream before the person asks.
    private func watchLive(_ target: ScreenTarget) async {
        guard let service = await store.service() else {
            commandUnavailable = true
            return
        }
        do {
            let detail = try await service.screen(id: target.id)
            guard let live = detail.presentations?.first(where: { $0.id == ResourcePresentation.watchLive }) else {
                watchLiveRefusal = "This Server doesn't offer Watch Live here."
                return
            }
            guard live.available else {
                watchLiveRefusal = live.reason.map(reasonText) ?? "The Server refused it."
                return
            }
            if !(await host.openPresentation(path: live.path, title: detail.name, serverID: store.serverID, installationID: store.installationID)) {
                watchLiveRefusal = "Studio can't open this now. Try again."
            }
        } catch {
            watchLiveRefusal = error.message
        }
    }

    private var selectedTargets: [ScreenTarget] {
        rows.filter { selection.contains($0.id) }.map(ScreenTarget.init)
    }

    /// A context menu on a selected row acts on the whole selection.
    private func targets(for row: ScreenRow) -> [ScreenTarget] {
        selection.contains(row.id) && selection.count > 1 ? selectedTargets : [ScreenTarget(row)]
    }

    var body: some View {
        content
            .navigationTitle(Text("Screens"))
            .searchable(text: $search, prompt: Text("Search screens"))
            .refreshable { await store.refresh() }
            .toolbar { toolbar }
            .environment(\.editMode, $editMode)
            .actionConfirmations(runner)
            .alert("Sign in again to continue.", isPresented: $commandUnavailable) {
                Button("OK", role: .cancel) {}
            }
            .alert("Watch Live Unavailable", isPresented: Binding(
                get: { watchLiveRefusal != nil }, set: { if !$0 { watchLiveRefusal = nil } }
            )) {
                Button("OK", role: .cancel) {}
            } message: {
                if let watchLiveRefusal { Text(watchLiveRefusal) }
            }
            .safeAreaInset(edge: .top, spacing: 0) { commandResults }
            .sheet(item: $bulk) { request in
                BulkCommandSheet(request: request, store: store)
            }
            .focusedSceneValue(\.resourceActions, FocusedResourceActions(
                "Screens", actions: actions, targets: selectedTargets, runner: runner))
            .overlay { overlay }
            .onChange(of: rows.map(\.id)) { _, ids in
                // A screen that left the list leaves the selection, so an
                // action never reaches a screen the person no longer sees.
                selection.formIntersection(ids)
            }
            .task { await store.keepFresh() }
            .task { await store.loadCommandCatalog() }
            .task { await store.overview.loadPreferencesIfNeeded() }
            .onChange(of: store.fleetFilterRequest, initial: true) { _, request in
                // A count on the Overview opened the fleet with this filter.
                guard let request else { return }
                filter = request
                search = ""
                store.fleetFilterRequest = nil
            }
            .task(id: showsPreviews) {
                // Previews refresh only while the grid shows and the app is
                // active; leaving either stops every lease and capture.
                if showsPreviews { await store.screenPreviews.run() }
            }
    }

    private var showsPreviews: Bool {
        effectiveLayout == .grid && scenePhase == .active
    }

    private var trackedCommands: [TrackedOperation] {
        let visibleIDs = Set((store.screens?.items ?? []).map(\.id))
        return store.tracker.operations.filter {
            guard $0.serverID == store.serverID, $0.installationID == store.installationID,
                  case .screen(let id, _) = $0.target, visibleIDs.contains(id),
                  case .command = $0.kind else { return false }
            return true
        }
    }

    @ViewBuilder private var commandResults: some View {
        if !trackedCommands.isEmpty {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(trackedCommands) { operation in
                        HStack(alignment: .top) {
                            Text(verbatim: operation.target.name).font(.subheadline.weight(.medium))
                            Spacer()
                            TrackedOperationRow(operation: operation, store: store)
                        }
                    }
                }
                .padding(.horizontal)
                .padding(.vertical, 8)
            }
            .frame(maxHeight: 160)
            .background(.regularMaterial)
            .accessibilityIdentifier("fleet.commandResults")
        }
    }

    @ViewBuilder private var content: some View {
        switch effectiveLayout {
        case .list: list
        case .grid: grid
        case .table: table
        }
    }

    private var list: some View {
        List(selection: $selection) {
            if let error = store.error, store.screens != nil {
                OperationsErrorBanner(error: error) { await store.refresh() }
            }
            ForEach(rows, id: \.id) { row in
                NavigationLink(value: NativeRoute.screen(id: row.id, name: row.name)) {
                    ScreenRowView(row: row)
                }
                .contextMenu {
                    ResourceActionMenuContent(actions, targets: targets(for: row), presentation: .contextMenu, runner: runner)
                } preview: {
                    ScreenRowPreview(row: row, thumbnail: store.screenPreviews.thumbnails[row.id])
                }
                .swipeActions(edge: .trailing) {
                    ResourceSwipeActions(actions: actions, ids: ["screen.command.identify_screen"],
                                         target: ScreenTarget(row), runner: runner)
                }
            }
        }
        .listStyle(.insetGrouped)
    }

    private var grid: some View {
        ScrollView {
            if let error = store.error, store.screens != nil {
                OperationsErrorBanner(error: error) { await store.refresh() }.padding(.horizontal)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 12)], spacing: 12) {
                ForEach(rows, id: \.id) { row in
                    NavigationLink(value: NativeRoute.screen(id: row.id, name: row.name)) {
                        ScreenCard(row: row, thumbnail: store.screenPreviews.thumbnails[row.id])
                    }
                    .buttonStyle(.plain)
                    .screenPreviewVisibility(row.id, in: store.screenPreviews)
                    .contextMenu {
                        ResourceActionMenuContent(actions, targets: [ScreenTarget(row)], presentation: .contextMenu, runner: runner)
                    } preview: {
                        ScreenRowPreview(row: row, thumbnail: store.screenPreviews.thumbnails[row.id])
                    }
                }
            }
            .padding()
        }
        .background(Color(uiColor: .systemGroupedBackground))
    }

    private var table: some View {
        Table(rows, selection: $selection) {
            TableColumn(Text("Name")) { row in
                VStack(alignment: .leading) {
                    Text(verbatim: row.name)
                    if !row.location.isEmpty {
                        Text(verbatim: row.location).font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            TableColumn(Text("Status")) { row in StatusLabel(status: row.status) }
            TableColumn(Text("Playback")) { row in
                let style = PlaybackStyle(row.playback.state)
                ToneLabel(text: style.label, symbol: style.symbol, tone: style.tone)
            }
            TableColumn(Text("Now Playing")) { row in
                Text(verbatim: row.nowPlayingName ?? "—").foregroundStyle(row.nowPlayingName == nil ? .secondary : .primary)
            }
            TableColumn(Text("Last Contact")) { row in
                if let date = row.lastContactAt {
                    Text(date, format: .relative(presentation: .named))
                } else {
                    Text("Never")
                }
            }
        }
        .contextMenu(forSelectionType: String.self) { ids in
            let targets = rows.filter { ids.contains($0.id) }.map(ScreenTarget.init)
            ResourceActionMenuContent(actions, targets: targets, presentation: .contextMenu, runner: runner)
        } primaryAction: { ids in
            guard ids.count == 1, let id = ids.first, let row = rows.first(where: { $0.id == id }) else { return }
            path.append(.screen(id: row.id, name: row.name))
        }
    }

    @ViewBuilder private var overlay: some View {
        if store.screens == nil {
            if let error = store.error {
                ContentUnavailableView {
                    Label { Text("Screens Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await store.refresh() } }
                }
            } else {
                ProgressView()
            }
        } else if rows.isEmpty {
            if search.isEmpty {
                ContentUnavailableView {
                    Label { Text("No Screens") } icon: { Image(systemName: "tv") }
                } description: {
                    Text(filter == .all ? "Pair a Player to add a screen." : "No screen matches this filter.")
                }
            } else {
                ContentUnavailableView.search(text: search)
            }
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Picker(selection: $filter) {
                    ForEach(FleetFilter.allCases) { Text($0.label).tag($0) }
                } label: {
                    Label("Filter", systemImage: "line.3.horizontal.decrease")
                }
                .pickerStyle(.menu)
                Picker(selection: $sort) {
                    ForEach(FleetSort.allCases) { Text($0.label).tag($0) }
                } label: {
                    Label("Sort By", systemImage: "arrow.up.arrow.down")
                }
                .pickerStyle(.menu)
                Picker(selection: $layout) {
                    ForEach(FleetLayout.allCases.filter { $0 != .table || horizontalSizeClass != .compact }) { option in
                        Label { Text(option.label) } icon: { Image(systemName: option.symbol) }.tag(option)
                    }
                } label: {
                    Label("View As", systemImage: effectiveLayout.symbol)
                }
                .pickerStyle(.inline)
            } label: {
                Label("View Options", systemImage: filter == .all ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
            }
            .accessibilityIdentifier("fleet.viewOptions")
        }
        if effectiveLayout == .list {
            ToolbarItem(placement: .topBarTrailing) {
                EditButton().accessibilityIdentifier("fleet.select")
            }
        }
        if !selection.isEmpty {
            ToolbarItem(placement: .bottomBar) {
                ResourceActionOverflowMenu(actions: actions, targets: selectedTargets, runner: runner)
            }
        }
    }
}

extension ScreenRow: @retroactive Identifiable {}

/// One screen in the list.
struct ScreenRowView: View {
    let row: ScreenRow

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: row.name).font(.body.weight(.medium))
                Spacer(minLength: 8)
                StatusLabel(status: row.status)
                    .labelStyle(.iconOnly)
                    .accessibilityLabel(Text(ScreenStatusStyle(row.status).label))
            }
            if let reason = row.attention.first {
                let style = attentionStyle(reason)
                ToneLabel(text: attentionText(reason), symbol: style.symbol, tone: style.tone)
                    .font(.footnote)
            } else if let playing = row.nowPlayingName {
                Label { Text(verbatim: playing) } icon: { Image(systemName: "play.rectangle") }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if !row.location.isEmpty {
                Text(verbatim: row.location).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// One screen in the grid: its latest screenshot, then its state.
struct ScreenCard: View {
    let row: ScreenRow
    var thumbnail: ScreenPreviewCoordinator.Thumbnail?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ScreenThumbnailView(preview: row.preview, thumbnail: thumbnail)
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: row.name).font(.headline).lineLimit(2)
                Spacer(minLength: 8)
                StatusLabel(status: row.status)
                    .labelStyle(.iconOnly)
                    .accessibilityLabel(Text(ScreenStatusStyle(row.status).label))
            }
            if let reason = row.attention.first {
                let style = attentionStyle(reason)
                ToneLabel(text: attentionText(reason), symbol: style.symbol, tone: style.tone).font(.subheadline)
            } else {
                let playback = PlaybackStyle(row.playback.state)
                ToneLabel(text: playback.label, symbol: playback.symbol, tone: playback.tone).font(.subheadline)
            }
            if let playing = row.nowPlayingName {
                Text(verbatim: playing).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .padding(12)
        .background(.background, in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
    }
}

/// The context menu preview of a screen: the row's own facts, read from
/// the list the app already has, and the screenshot already in memory. It
/// requests nothing, so it never asks a Player for a screenshot.
struct ScreenRowPreview: View {
    let row: ScreenRow
    var thumbnail: ScreenPreviewCoordinator.Thumbnail?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if thumbnail != nil {
                ScreenThumbnailView(preview: row.preview, thumbnail: thumbnail)
            }
            Text(verbatim: row.name).font(.title3.weight(.semibold))
            if !row.location.isEmpty {
                Text(verbatim: row.location).foregroundStyle(.secondary)
            }
            StatusLabel(status: row.status)
            let playback = PlaybackStyle(row.playback.state)
            ToneLabel(text: playback.label, symbol: playback.symbol, tone: playback.tone)
            if let playing = row.nowPlayingName {
                LabeledContent { Text(verbatim: playing) } label: { Text("Now Playing") }
            }
            ForEach(Array(row.attention.enumerated()), id: \.offset) { _, reason in
                let style = attentionStyle(reason)
                ToneLabel(text: attentionText(reason), symbol: style.symbol, tone: style.tone)
            }
            if let date = row.lastContactAt {
                LabeledContent { Text(date, format: .relative(presentation: .named)) } label: { Text("Last Contact") }
            }
        }
        .padding()
        .frame(width: 320, alignment: .leading)
    }
}

/// A failure to read again, while older data stays on screen.
struct OperationsErrorBanner: View {
    let error: OperationsError
    let retry: () async -> Void

    var body: some View {
        HStack {
            ToneLabel(text: error.message, symbol: "exclamationmark.triangle.fill", tone: .degraded)
            Spacer()
            Button("Try Again") { Task { await retry() } }
        }
        .font(.footnote)
    }
}
