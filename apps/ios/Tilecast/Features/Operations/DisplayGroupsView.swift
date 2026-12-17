import SwiftUI
import TilecastCore
import TilecastOperations

/// The Display Groups this account can see, from the screen list's groups.
struct DisplayGroupsView: View {
    let store: OperationsStore
    @Binding var path: [NativeRoute]
    @State private var search = ""

    private var groups: [ScreenGroup] {
        let all = (store.screens?.groups ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        let query = search.trimmingCharacters(in: .whitespaces)
        return query.isEmpty ? all : all.filter { $0.name.localizedStandardContains(query) }
    }

    /// How many of a group's screens need attention, from the screen list.
    private func attentionCount(_ group: ScreenGroup) -> Int {
        let ids = Set(group.screenIds)
        return (store.screens?.items ?? []).filter { ids.contains($0.id) && !$0.attention.isEmpty }.count
    }

    var body: some View {
        List {
            if let error = store.error, store.screens != nil {
                OperationsErrorBanner(error: error) { await store.refresh() }
            }
            ForEach(groups, id: \.id) { group in
                NavigationLink(value: NativeRoute.group(id: group.id, name: group.name)) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: group.name).font(.body.weight(.medium))
                        HStack(spacing: 12) {
                            Label { Text(group.screenIds.count, format: .number) } icon: { Image(systemName: "tv") }
                                .accessibilityLabel(Text("Screens: \(group.screenIds.count)"))
                            let attention = attentionCount(group)
                            if attention > 0 {
                                ToneLabel(text: "Needs attention: \(attention)", symbol: "exclamationmark.circle.fill", tone: .degraded)
                            }
                        }
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                .contextMenu {
                    Button("Open", systemImage: "info.circle") { path.append(.group(id: group.id, name: group.name)) }
                }
            }
        }
        .navigationTitle(Text("Display Groups"))
        .searchable(text: $search, prompt: Text("Search Display Groups"))
        .refreshable { await store.refresh() }
        .overlay {
            if store.screens == nil {
                if let error = store.error {
                    ContentUnavailableView {
                        Label { Text("Display Groups Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                    } description: {
                        Text(error.message)
                    } actions: {
                        Button("Try Again") { Task { await store.refresh() } }
                    }
                } else {
                    ProgressView()
                }
            } else if groups.isEmpty {
                if search.isEmpty {
                    ContentUnavailableView {
                        Label { Text("No Display Groups") } icon: { Image(systemName: "rectangle.3.group") }
                    } description: {
                        Text("Create Display Groups in Studio.")
                    }
                } else {
                    ContentUnavailableView.search(text: search)
                }
            }
        }
        .task { await store.keepFresh() }
    }
}

/// One Display Group: its screens, overrides and group commands. The
/// Server picks the members of each command; the fingerprint it sent with
/// the action makes it refuse when the group changed since this read.
struct GroupDetailView: View {
    let groupID: String
    let name: String
    let store: OperationsStore
    @Binding var path: [NativeRoute]

    @State private var detail: GroupDetail?
    @State private var loadGeneration = 0
    @State private var error: OperationsError?
    @State private var runner = ActionRunner<GroupDetail>()
    @State private var presentationFailed = false
    @Environment(StudioHost.self) private var host

    /// The header's large buttons, in this order.
    static let primaryActionIDs = ["group.showNow", "group.action.identify"]

    var body: some View {
        List {
            if let detail {
                if let error { OperationsErrorBanner(error: error) { await load() } }
                sections(detail)
            } else if let error {
                ContentUnavailableView {
                    Label { Text("Display Group Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await load() } }
                }
            }
        }
        .overlay { if detail == nil, error == nil { ProgressView() } }
        .navigationTitle(Text(verbatim: detail?.name ?? name))
        .refreshable { await load() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if let detail {
                    ResourceActionOverflowMenu(actions: actions, targets: [detail], runner: runner)
                }
            }
        }
        .actionConfirmations(runner)
        .alert("Studio can't open this now. Try again.", isPresented: $presentationFailed) {
            Button("OK", role: .cancel) {}
        }
        .focusedSceneValue(\.resourceActions, detail.map {
            FocusedResourceActions("Display Group", actions: actions, targets: [$0], runner: runner)
        })
        .task(id: groupID) { await keepLoaded() }
        .task { await store.loadCommandCatalog() }
        .onChange(of: tracked.map(\.phase)) { old, new in
            if new.filter(\.isFinal).count > old.filter(\.isFinal).count { Task { await load() } }
        }
        .onChange(of: host.page?.presentations.presentation != nil) { wasShown, isShown in
            if wasShown, !isShown { Task { await load() } }
        }
    }

    private var tracked: [TrackedOperation] {
        store.tracker.operations.filter {
            if case .group(let id, _) = $0.target { return id == groupID && $0.serverID == store.serverID }
            return false
        }
    }

    private var actions: [ResourceAction<GroupDetail>] {
        var actions: [ResourceAction<GroupDetail>] = []
        if let showNow = detail?.presentations?.first(where: { $0.id == ResourcePresentation.showNow }) {
            actions.append(ResourceAction(
                id: "group.showNow", title: "Show Now", systemImage: "play.rectangle.on.rectangle", section: "primary",
                availability: { _ in showNow.available ? .available : .disabled(showNow.reason.map(reasonText)) }
            ) { targets in
                guard let detail = targets.first else { return }
                if !(await host.openPresentation(path: showNow.path, title: detail.name, serverID: store.serverID, installationID: store.installationID)) { presentationFailed = true }
            })
        }
        for action in detail?.actions ?? [] {
            let style = ScreenActionStyle(action.id)
            let group = CommandPlacement.placement(action.id)
            actions.append(ResourceAction(
                id: "group.action.\(action.id)", title: style.label, systemImage: style.symbol,
                section: group.section,
                submenu: group.submenu,
                // Every group command reaches several screens, so each asks
                // first and names how many.
                confirmation: { targets in
                    .init(title: "\(String(localized: style.label))?",
                          message: "Screens that can take it: \(action.eligible) of \(action.total) in \(targets.first?.name ?? "").",
                          confirmLabel: style.label, destructive: style.disruptive)
                },
                availability: { targets in
                    guard action.available else { return .disabled(action.reason.map(reasonText)) }
                    // One of each command at a time: the Server already has it.
                    if let detail = targets.first, store.tracker.inProgress(
                        target: .group(id: detail.id, name: detail.name), kind: .command(type: action.commandType),
                        serverID: store.serverID) != nil {
                        return .disabled("Waiting for the Player.")
                    }
                    return .available
                }
            ) { targets in
                guard let detail = targets.first, let service = await store.service() else { return }
                store.tracker.sendGroupCommand(action, groupID: detail.id, groupName: detail.name,
                                               serverID: store.serverID, installationID: store.installationID, service: service)
            })
        }
        if let detail, store.commandCatalog != nil {
            // A Server with the command catalog also projects group settings.
            actions.append(ResourceAction(id: "group.playerSettings", title: "Player Settings", systemImage: "gearshape",
                                          section: "manage", submenu: ("Manage Group", "slider.horizontal.3")) { _ in
                path.append(.groupSettings(id: detail.id, name: detail.name, studioPath: detail.studioPath))
            })
        }
        if let detail {
            actions.append(ResourceAction(id: "group.studio", title: "Open in Studio", systemImage: "safari", section: "manage",
                                          submenu: ("Manage Group", "slider.horizontal.3")) { _ in
                path.append(.studio(path: detail.studioPath, title: detail.name))
            })
        }
        return actions
    }

    @ViewBuilder private func sections(_ detail: GroupDetail) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 12) {
                ResourcePrimaryActions(actions: actions, ids: Self.primaryActionIDs, targets: [detail], runner: runner)
            }
            .padding(.vertical, 4)
        }

        Section {
            LabeledContent("Screens", value: detail.summary.total, format: .number)
            LabeledContent("Online", value: detail.summary.online, format: .number)
            if detail.summary.attention > 0 {
                LabeledContent("Needs Attention", value: detail.summary.attention, format: .number)
            }
            if detail.summary.takeoverScreens > 0 {
                LabeledContent("Showing a Takeover", value: detail.summary.takeoverScreens, format: .number)
            }
            if let fallback = detail.defaultContent {
                LabeledContent { Text(verbatim: fallback.name) } label: { Text("Default Content") }
            }
        } footer: {
            if !detail.description.isEmpty { Text(verbatim: detail.description) }
        }

        // What this app asked of the group, apart from the controls, with
        // each member's own outcome.
        if !tracked.isEmpty {
            Section {
                ForEach(tracked) { operation in
                    VStack(alignment: .leading, spacing: 4) {
                        TrackedOperationRow(operation: operation, store: store)
                        ForEach(operation.members) { member in
                            let phase = CommandPhaseText(member.phase)
                            HStack {
                                Text(verbatim: member.name)
                                Spacer()
                                ToneLabel(text: phase.label, symbol: phase.symbol, tone: phase.tone).labelStyle(.iconOnly)
                                    .accessibilityLabel(Text(phase.label))
                            }
                            .font(.footnote)
                        }
                    }
                }
            } header: {
                Text("Activity")
            } footer: {
                Text("The Server queues each command. It is done when the Player reports it.")
            }
            .accessibilityIdentifier("group.activity")
        }

        if !detail.overrides.isEmpty {
            Section("Overrides") {
                ForEach(detail.overrides, id: \.id) { item in
                    OverrideRowView(item: item, store: store) { await load() }
                }
            }
        }

        Section("Screens") {
            ForEach(detail.screens, id: \.id) { row in
                NavigationLink(value: NativeRoute.screen(id: row.id, name: row.name)) {
                    ScreenRowView(row: row)
                }
                .contextMenu {
                    Button("Open", systemImage: "info.circle") { path.append(.screen(id: row.id, name: row.name)) }
                } preview: {
                    ScreenRowPreview(row: row, thumbnail: store.screenPreviews.thumbnails[row.id])
                }
            }
        }

        Section {
            if store.commandCatalog != nil {
                NavigationLink(value: NativeRoute.groupSettings(id: detail.id, name: detail.name, studioPath: detail.studioPath)) {
                    Label("Player Settings", systemImage: "gearshape")
                }
                .accessibilityIdentifier("group.playerSettings")
            }
            NavigationLink(value: NativeRoute.studio(path: detail.studioPath, title: detail.name)) {
                Label("Open in Studio", systemImage: "safari")
            }
            .accessibilityIdentifier("group.openInStudio")
        } footer: {
            Text("Studio edits the group's screens, schedule and default content.")
        }
    }

    private func load() async {
        loadGeneration += 1
        let attempt = loadGeneration
        guard let service = await store.service() else {
            guard attempt == loadGeneration, !Task.isCancelled else { return }
            detail = nil
            error = .unauthenticated
            return
        }
        do {
            let value = try await service.group(id: groupID)
            guard attempt == loadGeneration, !Task.isCancelled else { return }
            detail = value
            error = nil
        } catch {
            guard attempt == loadGeneration, !Task.isCancelled else { return }
            if error == .unauthenticated || error == .forbidden || error == .notFound { detail = nil }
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
