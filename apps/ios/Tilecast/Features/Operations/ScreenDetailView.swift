import SwiftUI
import TilecastCore
import TilecastOperations

/// One screen: a header with its latest screenshot and its most frequent
/// actions, then what it shows, what it should show, what overrides it,
/// and what this app asked of it.
///
/// Every action comes from one `ResourceAction` list: the header buttons,
/// the grouped menus, the toolbar overflow, and the keyboard commands run
/// the same handler. The Server's own action and presentation lists decide
/// what is available and why not.
struct ScreenDetailView: View {
    let screenID: String
    let name: String
    let store: OperationsStore
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) private var host
    @Environment(ScreenPreviewRoute.self) private var previews
    @Environment(\.scenePhase) private var scenePhase
    @State private var detail: ScreenDetail?
    @State private var loadGeneration = 0
    @State private var error: OperationsError?
    @State private var runner = ActionRunner<ScreenDetail>()
    @State private var presentationFailed = false
    @State private var commandForm: CommandFormRequest?
    @State private var contentRequest: DefaultContentPickerRequest?

    /// The header's large buttons, in this order.
    static let primaryActionIDs = ["screen.showNow", "screen.watchLive"]

    var body: some View {
        List {
            if let detail {
                if let error { OperationsErrorBanner(error: error) { await load() } }
                header(detail)
                activity
                sections(detail)
            } else if let error {
                ContentUnavailableView {
                    Label { Text("Screen Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await load() } }
                }
            }
        }
        .overlay { if detail == nil, error == nil { ProgressView() } }
        // The page, not the panel's List row, reports the screenshot as
        // visible: a List reconfigures its rows during layout, and a row
        // that reported each time kept the page from ever settling.
        .screenPreviewVisibility(screenID, in: store.screenPreviews, tracksScrolling: false)
        .navigationTitle(Text(verbatim: detail?.name ?? name))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let detail {
                    ResourceActionOverflowMenu(actions: actions, targets: [detail], runner: runner)
                }
            }
        }
        .actionConfirmations(runner)
        .sheet(item: $commandForm) { request in
            CommandParameterSheet(request: request, store: store)
        }
        .sheet(item: $contentRequest) { request in
            DefaultContentPicker(request: request, store: store) { await load() }
        }
        .alert("Studio can't open this now. Try again.", isPresented: $presentationFailed) {
            Button("OK", role: .cancel) {}
        }
        .focusedSceneValue(\.resourceActions, detail.map {
            FocusedResourceActions("Screen", actions: actions, targets: [$0], runner: runner)
        })
        .task(id: screenID) { await keepLoaded() }
        .task { await store.loadCommandCatalog() }
        .task(id: scenePhase == .active) {
            // The header's screenshot refreshes only while the app is active.
            if scenePhase == .active { await store.screenPreviews.run() }
        }
        .onChange(of: trackedPhases) { old, new in
            // A command that finished changes what the Server reports.
            if new.filter(\.isFinal).count > old.filter(\.isFinal).count { Task { await load() } }
        }
        .onChange(of: host.page?.presentations.presentation != nil) { wasShown, isShown in
            // Show Now or Watch Live closed: what the screen shows may have changed.
            if wasShown, !isShown { Task { await load() } }
        }
    }

    // MARK: Header

    @ViewBuilder private func header(_ detail: ScreenDetail) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: detail.name)
                    .font(.title2.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { statusLabels(detail) }
                    VStack(alignment: .leading, spacing: 4) { statusLabels(detail) }
                }
                if !detail.location.isEmpty {
                    Label { Text(verbatim: detail.location) } icon: { Image(systemName: "mappin") }
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if let date = detail.lastContactAt {
                    Label { Text(date, format: .relative(presentation: .named)) } icon: { Image(systemName: "dot.radiowaves.up.forward") }
                        .font(.footnote).foregroundStyle(.secondary)
                        .accessibilityLabel(Text("Last contact \(Text(date, format: .relative(presentation: .named)))"))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 8, trailing: 0))
            .listRowBackground(Color.clear)
            previewPanel(detail)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            ResourcePrimaryActions(actions: actions, ids: Self.primaryActionIDs, targets: [detail], runner: runner)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 0, trailing: 0))
            if detail.commandActions != nil {
                // One menu per command group of the Server, then Manage Screen.
                ResourceActionMenuRow(actions: actions.filter { !Self.primaryActionIDs.contains($0.id) && $0.id != "screen.screenshot" },
                                      targets: [detail], runner: runner)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 0, trailing: 0))
            }
        }
    }

    @ViewBuilder private func statusLabels(_ detail: ScreenDetail) -> some View {
        StatusLabel(status: detail.status)
        let playback = PlaybackStyle(detail.playback.state)
        ToneLabel(text: playback.label, symbol: playback.symbol, tone: playback.tone)
    }

    private func previewPanel(_ detail: ScreenDetail) -> some View {
        Button {
            openScreenshot(detail)
        } label: {
            ScreenThumbnailView(preview: detail.preview, thumbnail: store.screenPreviews.thumbnails[detail.id])
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.plain)
        .disabled(!canPreview)
        .accessibilityHint(canPreview ? Text("Opens the screenshot.") : Text(verbatim: ""))
        .accessibilityIdentifier("screen.previewPanel")
    }

    /// What this app asked of the screen, apart from the controls. A command
    /// the Server accepted is done only when the Player reports it.
    @ViewBuilder private var activity: some View {
        if !tracked.isEmpty {
            Section {
                ForEach(tracked) { operation in TrackedOperationRow(operation: operation, store: store) }
            } header: {
                Text("Activity")
            } footer: {
                Text("The Server queues each command. It is done when the Player reports it.")
            }
            .accessibilityIdentifier("screen.activity")
        }
    }

    // MARK: Actions

    private var tracked: [TrackedOperation] {
        store.tracker.operations.filter {
            if case .screen(let id, _) = $0.target { return id == screenID && $0.serverID == store.serverID }
            return false
        }
    }

    private var trackedPhases: [TrackedOperation.Phase] { tracked.map(\.phase) }

    private var canPreview: Bool {
        guard let profile = host.directory.activeServer, profile.id == store.serverID else { return false }
        return host.nativeAuth?.key.serverID == profile.id && detail != nil
    }

    private func openScreenshot(_ detail: ScreenDetail) {
        guard canPreview else { return }
        previews.request = .init(screenID: detail.id, title: detail.name,
                                 serverID: store.serverID, installationID: store.installationID)
    }

    /// Opens a Studio presentation at the path the Server gave.
    private func open(_ presentation: ResourcePresentation, title: String) async {
        if !(await host.openPresentation(path: presentation.path, title: title, serverID: store.serverID, installationID: store.installationID)) { presentationFailed = true }
    }

    private func presentationAction(_ id: String, title: LocalizedStringResource, systemImage: String,
                                    shortcut: KeyboardShortcut?) -> ResourceAction<ScreenDetail>? {
        guard let presentation = detail?.presentations?.first(where: { $0.id == id }) else { return nil }
        return ResourceAction(
            id: id == ResourcePresentation.watchLive ? "screen.watchLive" : "screen.showNow",
            title: title, systemImage: systemImage, section: "primary", shortcut: shortcut,
            availability: { _ in presentation.available ? .available : .disabled(presentation.reason.map(reasonText)) }
        ) { targets in
            guard let detail = targets.first else { return }
            await open(presentation, title: detail.name)
        }
    }


    private var actions: [ResourceAction<ScreenDetail>] {
        var actions: [ResourceAction<ScreenDetail>] = []
        if let showNow = presentationAction(ResourcePresentation.showNow, title: "Show Now",
                                            systemImage: "play.rectangle.on.rectangle", shortcut: nil) {
            actions.append(showNow)
        }
        if let watchLive = presentationAction(ResourcePresentation.watchLive, title: "Watch Live",
                                              systemImage: "dot.radiowaves.left.and.right",
                                              shortcut: KeyboardShortcut("l", modifiers: [.command, .shift])) {
            actions.append(watchLive)
        }
        if canPreview {
            actions.append(ResourceAction(id: "screen.screenshot", title: "View Screenshot", systemImage: "photo", section: "primary",
                                          inOverflowMenu: detail?.presentations?.contains(where: { $0.id == ResourcePresentation.watchLive && $0.available }) != true,
                                          shortcut: KeyboardShortcut("p", modifiers: [.command, .shift])) { targets in
                if let detail = targets.first { openScreenshot(detail) }
            })
        }
        if let commands = detail?.commandActions {
            // A Server with the command catalog describes every command.
            actions += CatalogCommandActions.actions(commands, store: store, openStudio: { studioPath, title in
                path.append(.studio(path: studioPath, title: title))
            }, presentForm: { commandForm = $0 })
        }
        for action in detail?.commandActions == nil ? (detail?.actions ?? []) : [] {
            let style = ScreenActionStyle(action.id)
            let disruptive = style.disruptive
            let group = CommandPlacement.placement(action.id)
            let inProgress: (ScreenDetail) -> Bool = { detail in
                store.tracker.inProgress(target: .screen(id: detail.id, name: detail.name),
                                         kind: .command(type: action.commandType), serverID: store.serverID) != nil
            }
            actions.append(ResourceAction(
                id: "screen.action.\(action.id)", title: style.label, systemImage: style.symbol,
                section: group.section,
                submenu: group.submenu,
                shortcut: action.id == "identify" ? KeyboardShortcut("i", modifiers: [.command, .shift]) : nil,
                confirmation: disruptive ? { targets in
                    .init(title: "\(String(localized: style.label))?",
                          message: "This interrupts what \(targets.first?.name ?? "") shows.",
                          confirmLabel: style.label, destructive: true)
                } : nil,
                availability: { targets in
                    guard action.available else { return .disabled(action.reason.map(reasonText)) }
                    // One of each command at a time: the Server already has it.
                    if let detail = targets.first, inProgress(detail) { return .disabled("Waiting for the Player.") }
                    return .available
                }
            ) { targets in
                guard let detail = targets.first, let service = await store.service() else { return }
                store.tracker.sendCommand(action.commandType, screenID: detail.id, screenName: detail.name,
                                          serverID: store.serverID, installationID: store.installationID, service: service)
            })
        }
        if let detail, detail.commandActions != nil {
            actions.append(ResourceAction(id: "screen.playerSettings", title: "Player Settings", systemImage: "gearshape",
                                          section: "manage", submenu: ("Manage Screen", "slider.horizontal.3")) { targets in
                if let detail = targets.first {
                    path.append(.screenSettings(id: detail.id, name: detail.name, studioPath: detail.studioPath))
                }
            })
            actions.append(ResourceAction(
                id: "screen.defaultContent", title: "Change Default Content", systemImage: "rectangle.stack.badge.play",
                section: "manage", submenu: ("Manage Screen", "slider.horizontal.3"),
                availability: { targets in targets.first?.permissions.assignContent == true ? .available : .hidden }
            ) { targets in
                if let detail = targets.first {
                    contentRequest = .init(screenID: detail.id, screenName: detail.name, currentID: detail.defaultContent?.id)
                }
            })
        }
        if let detail, let studioPath = detail.studioPath {
            actions.append(ResourceAction(id: "screen.studio", title: "Open in Studio", systemImage: "safari", section: "manage",
                                          submenu: ("Manage Screen", "slider.horizontal.3")) { _ in
                path.append(.studio(path: studioPath, title: detail.name))
            })
        }
        return actions
    }

    // MARK: Sections

    @ViewBuilder private func sections(_ detail: ScreenDetail) -> some View {
        Section("Now Playing") {
            if let presentation = detail.actual.presentation {
                LabeledContent { Text(verbatim: presentation.name) } label: { Text("Presentation") }
            }
            if let content = detail.actual.content {
                LabeledContent { Text(verbatim: content.name) } label: { Text("Content") }
            }
            if detail.actual.presentation == nil, detail.actual.content == nil {
                Text("The Player hasn't reported what it shows.").foregroundStyle(.secondary)
            }
        }

        Section("Expected") {
            LabeledContent { Text(verbatim: detail.expected.contentName ?? "—") } label: { Text(sourceText(detail.expected.source)) }
            if let schedule = detail.expected.scheduleName {
                LabeledContent { Text(verbatim: schedule) } label: { Text("Schedule") }
            }
            if let next = detail.expected.nextEvaluationAt {
                LabeledContent { Text(next, style: .relative) } label: { Text("Next Change") }
            }
            if detail.commandActions != nil, detail.permissions.assignContent {
                Button {
                    contentRequest = .init(screenID: detail.id, screenName: detail.name, currentID: detail.defaultContent?.id)
                } label: {
                    LabeledContent {
                        Text(verbatim: detail.defaultContent?.name ?? String(localized: "None"))
                    } label: {
                        Text("Default Content")
                    }
                }
                .accessibilityIdentifier("screen.defaultContent")
            } else if let fallback = detail.defaultContent {
                LabeledContent { Text(verbatim: fallback.name) } label: { Text("Default Content") }
            }
        }

        if !detail.overrides.isEmpty {
            Section("Overrides") {
                ForEach(detail.overrides, id: \.id) { item in
                    OverrideRowView(item: item, store: store) { await load() }
                }
            }
        }

        if !detail.upcoming.isEmpty {
            Section("Upcoming") {
                ForEach(Array(detail.upcoming.enumerated()), id: \.offset) { _, item in
                    LabeledContent {
                        Text(item.start, format: .dateTime.weekday().hour().minute())
                    } label: {
                        Text(verbatim: item.contentName)
                    }
                }
            }
        }

        if !detail.incidents.isEmpty {
            Section("Incidents") {
                ForEach(detail.incidents, id: \.id) { incident in
                    IncidentRowView(incident: incident, canAcknowledge: detail.permissions.manageIncidents, store: store) {
                        await load()
                    }
                }
            }
        }

        if detail.commandActions != nil {
            Section("Manage") {
                NavigationLink(value: NativeRoute.screenSettings(id: detail.id, name: detail.name, studioPath: detail.studioPath)) {
                    Label("Player Settings", systemImage: "gearshape")
                }
                .accessibilityIdentifier("screen.playerSettings")
            }
        }

        Section("Player") {
            LabeledContent { Text(verbatim: detail.platform) } label: { Text("Platform") }
            if !detail.playerVersion.isEmpty {
                LabeledContent { Text(verbatim: detail.playerVersion) } label: { Text("Version") }
            }
            if let sync = detail.syncGroupName {
                LabeledContent { Text(verbatim: sync) } label: { Text("Sync Group") }
            }
        }

        if let studioPath = detail.studioPath {
            Section {
                NavigationLink(value: NativeRoute.studio(path: studioPath, title: detail.name)) {
                    Label("Open in Studio", systemImage: "safari")
                }
                .accessibilityIdentifier("screen.openInStudio")
            } footer: {
                Text("Studio edits the screen's settings, schedule and assignments.")
            }
        }
    }

    private func sourceText(_ source: String) -> LocalizedStringResource {
        switch source {
        case "schedule": "Scheduled"
        case "assignment": "Assigned"
        case "group": "From Display Group"
        case "default": "Default Content"
        case "override", "quick_present": "Show Now"
        case "takeover": "Takeover"
        default: "Expected"
        }
    }

    // MARK: Loading

    private func load() async {
        loadGeneration += 1
        let attempt = loadGeneration
        guard let service = await store.service() else {
            guard attempt == loadGeneration, !Task.isCancelled else { return }
            detail = nil
            error = .unauthenticated
            store.screenPreviews.forget(screenID)
            return
        }
        do {
            let value = try await service.screen(id: screenID)
            guard attempt == loadGeneration, !Task.isCancelled else { return }
            detail = value
            error = nil
            store.screenPreviews.update(screenID: value.id, preview: value.preview)
        } catch {
            guard attempt == loadGeneration, !Task.isCancelled else { return }
            if error == .unauthenticated || error == .forbidden || error == .notFound {
                detail = nil
                store.screenPreviews.forget(screenID)
            }
            self.error = error
        }
    }

    private func keepLoaded() async {
        await load()
        while !Task.isCancelled {
            try? await Task.sleep(for: OperationsStore.interval)
            guard !Task.isCancelled else { return }
            await load()
        }
    }
}

/// A command this app sent, and where it is.
struct TrackedOperationRow: View {
    let operation: TrackedOperation
    var store: OperationsStore?

    var body: some View {
        let phase = OperationPhaseText(operation.phase)
        VStack(alignment: .leading, spacing: 2) {
            if case .command(let type) = operation.kind {
                Text(store?.commandTitle(type) ?? ScreenActionStyle(type).label)
            }
            ToneLabel(text: phase.label, symbol: phase.symbol, tone: phase.tone).font(.footnote)
            if case .refused(let error) = operation.phase {
                Text(error.message).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A Show Now or Takeover. An emergency or life-safety Takeover is shown
/// but never ended here.
struct OverrideRowView: View {
    let item: ScreenOverride
    let store: OperationsStore
    let onChange: () async -> Void

    @State private var confirming = false
    @State private var working = false
    @State private var error: OperationsError?

    private var protected: Bool { item._class == "emergency" || item._class == "life_safety" }

    private var kindText: LocalizedStringResource {
        switch (item.kind, item._class) {
        case ("takeover", "life_safety"): "Life-safety Takeover"
        case ("takeover", "emergency"): "Emergency Takeover"
        case ("takeover", _): "Takeover"
        default: "Show Now"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: item.contentName)
            ToneLabel(text: kindText, symbol: item.kind == "takeover" ? "exclamationmark.bubble.fill" : "play.rectangle.fill",
                      tone: item.kind == "takeover" ? .critical : .active)
                .font(.footnote)
            if let expires = item.expiresAt, expires > .now {
                Text("Ends \(Text(expires, style: .relative))").font(.footnote).foregroundStyle(.secondary)
            } else if item.expiresAt == nil {
                Text("Until it is ended").font(.footnote).foregroundStyle(.secondary)
            }
            if !item.shown {
                Text("Not showing now: something with higher priority plays.").font(.footnote).foregroundStyle(.secondary)
            }
            if let error {
                Text(error.message).font(.footnote).foregroundStyle(.orange)
            }
        }
        .swipeActions {
            if item.endable, !protected {
                Button("End", role: .destructive) { confirming = true }
            }
        }
        .contextMenu {
            if item.endable, !protected {
                Button("End", systemImage: "stop.circle", role: .destructive) { confirming = true }
            }
        }
        .confirmationDialog(Text("End \(item.contentName)?"), isPresented: $confirming, titleVisibility: .visible) {
            Button("End", role: .destructive) { Task { await end() } }
        } message: {
            Text("The screen goes back to what its schedule or default content says.")
        }
        .disabled(working)
    }

    private func end() async {
        guard let service = await store.service() else { return }
        working = true
        defer { working = false }
        do {
            if item.kind == "takeover" {
                try await service.endTakeover(id: item.id)
            } else {
                try await service.endQuickPresent(id: item.id)
            }
            error = nil
        } catch {
            self.error = error
        }
        await onChange()
    }
}

struct IncidentRowView: View {
    let incident: OperationsIncident
    let canAcknowledge: Bool
    let store: OperationsStore
    let onChange: () async -> Void

    @State private var working = false
    @State private var error: OperationsError?

    var body: some View {
        let severity = SeverityStyle(incident.severity)
        VStack(alignment: .leading, spacing: 4) {
            ToneLabel(verbatim: incident.title, symbol: severity.symbol, tone: severity.tone)
            if !incident.description.isEmpty {
                Text(verbatim: incident.description).font(.footnote).foregroundStyle(.secondary)
            }
            if let by = incident.acknowledgedBy {
                Text("Acknowledged by \(by)").font(.footnote).foregroundStyle(.secondary)
            } else if canAcknowledge {
                Button("Acknowledge") { Task { await acknowledge() } }
                    .font(.footnote)
                    .disabled(working)
            }
            if let error {
                Text(error.message).font(.footnote).foregroundStyle(.orange)
            }
        }
    }

    private func acknowledge() async {
        guard let service = await store.service() else { return }
        working = true
        defer { working = false }
        do {
            try await service.acknowledgeIncident(id: incident.id)
            error = nil
        } catch {
            self.error = error
        }
        await onChange()
    }
}
