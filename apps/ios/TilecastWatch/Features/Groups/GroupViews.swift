import SwiftUI
import TilecastOperations

/// Every Display Group the account can see, favorites first.
struct GroupListView: View {
    @Environment(WatchModel.self) private var model

    var body: some View {
        List {
            if let screens = model.screens?.value {
                let favorites = model.currentFavorites?.groups ?? []
                let groups = screens.groups.sorted { a, b in
                    let fa = favorites.firstIndex(of: a.id), fb = favorites.firstIndex(of: b.id)
                    switch (fa, fb) {
                    case let (x?, y?): return x < y
                    case (.some, nil): return true
                    case (nil, .some): return false
                    default: return a.name.localizedStandardCompare(b.name) == .orderedAscending
                    }
                }
                if groups.isEmpty {
                    ContentUnavailableView("No Display Groups", systemImage: "rectangle.3.group",
                                           description: Text("Groups made in Studio appear here."))
                }
                ForEach(groups, id: \.id) { group in
                    NavigationLink(value: WatchRoute.group(group.id)) {
                        GroupRowView(group: group, rows: screens.items, favorite: model.isFavorite(group: group.id))
                    }
                    .swipeActions {
                        let favorite = model.isFavorite(group: group.id)
                        Button {
                            model.toggleFavorite(group: group.id)
                        } label: {
                            Label(favorite ? "Remove Favorite" : "Add Favorite", systemImage: favorite ? "star.slash" : "star")
                        }
                        .tint(.yellow)
                    }
                }
            } else if let error = model.screensError ?? (model.canReach ? nil : .relayUnreachable) {
                ErrorRow(error: error) { await model.refresh(force: true) }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Display Groups")
        .refreshable { await model.refresh(force: true) }
    }
}

/// A group with the health of the members the account can see.
struct GroupRowView: View {
    let group: ScreenGroup
    let rows: [ScreenRow]
    var favorite = false

    var body: some View {
        let members = rows.filter { group.screenIds.contains($0.id) }
        let online = members.filter { ScreenStatusStyle.isConnected($0.status) }.count
        let attention = members.filter { !$0.attention.isEmpty }.count
        let tone: Tone = members.isEmpty ? .neutral : attention > 0 ? .degraded : online == members.count ? .healthy : .degraded
        HStack(alignment: .top) {
            Image(systemName: "rectangle.3.group.fill")
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(tone.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 3) {
                    Text(group.name).lineLimit(2)
                    if favorite {
                        Image(systemName: "star.fill").font(.caption2).foregroundStyle(.yellow)
                            .accessibilityLabel(Text("Favorite"))
                    }
                }
                Text("\(online) of \(members.count) online")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                if attention > 0 {
                    ToneLabel(text: "\(attention) need attention", symbol: "exclamationmark.triangle.fill", tone: .degraded)
                        .font(.footnote)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// One Display Group: its health, what it plays, its actions, and its
/// members. Group actions use the Server's group operations, which decide
/// which members can take them. A disruptive action names the group and
/// the number of screens before it is sent.
struct GroupDetailView: View {
    let groupID: String

    @Environment(WatchModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var detail: Received<GroupDetail>?
    @State private var error: OperationsError?
    @State private var confirming: GroupAction?
    @State private var showingShowNow = false
    @State private var sent: [String: UUID] = [:]

    var body: some View {
        List {
            if let detail {
                content(detail.value)
            } else if let error {
                ErrorRow(error: error) { await reload() }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle(detail?.value.name ?? "")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                let favorite = model.isFavorite(group: groupID)
                Button { model.toggleFavorite(group: groupID) } label: {
                    Image(systemName: favorite ? "star.fill" : "star")
                        .foregroundStyle(favorite ? AnyShapeStyle(.yellow) : AnyShapeStyle(.primary))
                        .contentTransition(.symbolEffect(.replace))
                }
                .accessibilityLabel(Text(favorite ? "Remove Favorite" : "Add Favorite"))
            }
        }
        .confirmationDialog(confirmationTitle, isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            presenting: confirming) { action in
            Button(role: .destructive) { send(action) } label: { Text(ScreenActionStyle(action.commandType).label) }
        } message: { action in
            Text("\(action.eligible) of \(action.total) screens. Screens that can't take it are skipped.")
        }
        .sheet(isPresented: $showingShowNow) {
            if let detail {
                ShowNowFlow(target: .init(kind: .group, id: groupID, name: detail.value.name, screenCount: detail.value.summary.total))
            }
        }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await reload()
                try? await Task.sleep(for: .seconds(30))
            }
        }
        .studioHandoff(.group, path: detail?.value.studioPath, title: detail?.value.name ?? "")
    }

    private var confirmationTitle: Text {
        guard let action = confirming else { return Text(verbatim: "") }
        return Text("\(Text(ScreenActionStyle(action.commandType).label)) on \(detail?.value.name ?? "")?")
    }

    @ViewBuilder
    private func content(_ group: GroupDetail) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                GroupHealth(group: group)
                AgeLabel(date: group.generatedAt)
            }
            if let error { ErrorRow(error: error) }
        }

        let issues = group.screens.filter { !$0.attention.isEmpty }
        if !issues.isEmpty {
            Section("Needs attention") {
                ForEach(issues, id: \.id) { row in
                    NavigationLink(value: WatchRoute.screen(row.id)) {
                        ScreenRowView(row: row, favorite: model.isFavorite(screen: row.id))
                    }
                }
            }
        }

        Section("Playing") {
            if group.overrides.isEmpty, group.defaultContent == nil {
                Text("Nothing is assigned to the group.").foregroundStyle(.secondary)
            }
            ForEach(group.overrides, id: \.id) { item in
                OverrideRow(item: item) { await reload() }
            }
            if let content = group.defaultContent {
                StackedValue(label: "Default content", value: content.name)
            }
            if group.summary.takeoverScreens > 0 {
                ToneLabel(text: "\(group.summary.takeoverScreens) screens show a Takeover", symbol: "exclamationmark.bubble.fill", tone: .critical)
                    .font(.footnote)
            }
            if group.permissions.assignContent {
                Button { showingShowNow = true } label: {
                    Label("Show Now on Group", systemImage: "play.rectangle.on.rectangle")
                }
                .buttonStyle(.glassProminent)
                .listRowBackground(Color.clear)
                .disabled(!model.canReach)
            }
        }

        Section("Group actions") {
            ForEach(group.actions, id: \.id) { action in
                actionRow(action, group: group)
            }
        }

        Section("Screens (\(group.screens.count))") {
            ForEach(group.screens, id: \.id) { row in
                NavigationLink(value: WatchRoute.screen(row.id)) {
                    ScreenRowView(row: row, favorite: model.isFavorite(screen: row.id))
                }
            }
        }
    }

    @ViewBuilder
    private func actionRow(_ action: GroupAction, group: GroupDetail) -> some View {
        let style = ScreenActionStyle(action.commandType)
        if let id = sent[action.id], let operation = model.operations.operation(id) {
            NavigationLink(value: WatchRoute.operations) {
                OperationSummaryRow(operation: operation)
            }
            if operation.phase.isFinal {
                Button("Send Again") { sent[action.id] = nil }
                    .font(.footnote)
            }
        } else if action.available {
            Button {
                if style.disruptive { confirming = action } else { send(action) }
            } label: {
                VStack(alignment: .leading, spacing: 1) {
                    Label { Text(style.label) } icon: { Image(systemName: style.symbol) }
                    Text("\(action.eligible) of \(action.total) screens")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .disabled(!model.canReach)
        } else {
            VStack(alignment: .leading, spacing: 1) {
                Label { Text(style.label) } icon: { Image(systemName: style.symbol) }
                    .foregroundStyle(.secondary)
                Text(reasonText(action.reason ?? ""))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func send(_ action: GroupAction) {
        guard let name = detail?.value.name, let id = model.send(action, groupID: groupID, groupName: name) else { return }
        sent[action.id] = id
        // A refused fingerprint means the group changed: read it again.
        Task {
            while let operation = model.operations.operation(id), !operation.phase.isFinal {
                try? await Task.sleep(for: .seconds(1))
            }
            if case .refused(.conflict)? = model.operations.operation(id)?.phase { await reload() }
        }
    }

    private func reload() async {
        guard let service = model.service else {
            error = .relayUnreachable
            return
        }
        let scope = model.scope
        do {
            let value = try await service.group(id: groupID)
            guard scope == model.scope, !Task.isCancelled else { return }
            detail = Received(value: value, at: .now)
            error = nil
        } catch {
            guard scope == model.scope, !Task.isCancelled else { return }
            if error == .notFound || error == .forbidden { detail = nil }
            self.error = error
        }
    }
}

/// The group's health in one place. A group with members in different
/// states says so instead of showing one status.
struct GroupHealth: View {
    let group: GroupDetail

    var body: some View {
        let summary = group.summary
        let byStatus = summary.byStatus.additionalProperties.filter { $0.value > 0 }
        let tone: Tone = summary.total == 0 ? .neutral : summary.online == 0 ? .critical
            : summary.attention > 0 || summary.online < summary.total ? .degraded : .healthy
        HStack(spacing: 10) {
            Gauge(value: Double(summary.online), in: 0...Double(max(summary.total, 1))) {
                Image(systemName: "rectangle.3.group")
            } currentValueLabel: {
                Text(summary.online, format: .number)
            }
            .gaugeStyle(.accessoryCircular)
            .tint(tone.color)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("\(summary.online) of \(summary.total) online").font(.headline)
                if byStatus.count > 1 {
                    Text("Mixed status").font(.footnote).foregroundStyle(.secondary)
                    ForEach(byStatus.sorted { $0.key < $1.key }, id: \.key) { status, count in
                        let style = ScreenStatusStyle(status)
                        ToneLabel(text: "\(count) \(style.label)", symbol: style.symbol, tone: style.tone)
                            .font(.footnote)
                    }
                }
                if summary.attention > 0 {
                    ToneLabel(text: "\(summary.attention) need attention", symbol: "exclamationmark.triangle.fill", tone: .degraded)
                        .font(.footnote)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
