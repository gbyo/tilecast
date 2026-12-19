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
        .focusedSceneValue(\.resourceActions, detail.map {
            FocusedResourceActions("Display Group", actions: actions, targets: [$0], runner: runner)
        })
        .task(id: groupID) { await keepLoaded() }
        .onChange(of: tracked.map(\.phase)) { old, new in
            if new.filter(\.isFinal).count > old.filter(\.isFinal).count { Task { await load() } }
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
        if let detail {
            actions.append(ResourceAction(id: "group.studio", title: "Open in Studio", systemImage: "safari", section: "view") { _ in
                path.append(.studio(path: detail.studioPath, title: detail.name))
            })
        }
        for action in detail?.actions ?? [] {
            let style = ScreenActionStyle(action.id)
            actions.append(ResourceAction(
                id: "group.action.\(action.id)", title: style.label, systemImage: style.symbol,
                section: style.disruptive ? "disruptive" : "commands",
                submenu: action.id.hasPrefix("display_") ? ("Display Power", "tv") : nil,
                // Every group command reaches several screens, so each asks
                // first and names how many.
                confirmation: { targets in
                    .init(title: "\(String(localized: style.label))?",
                          message: "Screens that can take it: \(action.eligible) of \(action.total) in \(targets.first?.name ?? "").",
                          confirmLabel: style.label, destructive: style.disruptive)
                },
                availability: { _ in
                    action.available ? .available : .disabled(action.reason.map(reasonText))
                }
            ) { targets in
                guard let detail = targets.first, let service = await store.service() else { return }
                store.tracker.sendGroupCommand(action, groupID: detail.id, groupName: detail.name,
                                               serverID: store.serverID, installationID: store.installationID, service: service)
            })
        }
        return actions
    }

    @ViewBuilder private func sections(_ detail: GroupDetail) -> some View {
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

        if !detail.actions.isEmpty || !tracked.isEmpty {
            Section("Commands") {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(actions.filter { $0.id.hasPrefix("group.action.") }) { action in
                            let availability = action.resolvedAvailability(for: [detail])
                            if availability != .hidden {
                                Button { runner.run(action, on: [detail]) } label: {
                                    Label { Text(action.title) } icon: { Image(systemName: action.systemImage) }
                                }
                                .buttonStyle(.bordered)
                                .disabled(availability != .available)
                                .accessibilityIdentifier(action.id)
                            }
                        }
                    }
                }
                ForEach(tracked) { operation in
                    VStack(alignment: .leading, spacing: 4) {
                        TrackedOperationRow(operation: operation)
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
            }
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
                    ScreenRowPreview(row: row)
                }
            }
        }

        Section {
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
