import SwiftUI
import TilecastOperations

/// One screen, most important first: its health and open incidents, the
/// screenshot, what plays, then Show Now and the common actions. Details
/// stay behind disclosures. While the view is on screen and the wrist is
/// raised, it renews the preview lease and reads the projection every 30
/// seconds, as Studio does.
struct ScreenDetailView: View {
    let screenID: String

    @Environment(WatchModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced
    @State private var detail: Received<ScreenDetail>?
    @State private var error: OperationsError?
    @State private var preview = PreviewState()
    @State private var visible = false
    @State private var viewing = false
    @State private var confirming: ScreenAction?
    @State private var sent: [String: UUID] = [:]
    @State private var showingShowNow = false
    @State private var showingDefault = false

    static let refreshInterval: Duration = .seconds(30)

    private struct LeaseKey: Hashable {
        let visible: Bool
        let active: Bool
        let dimmed: Bool
        let scope: WatchScope?
    }

    var body: some View {
        List {
            if let detail {
                content(detail.value)
            } else if let error {
                ErrorRow(error: error) { await reload(fetchImage: true) }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle(detail?.value.name ?? "")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                let favorite = model.isFavorite(screen: screenID)
                Button { model.toggleFavorite(screen: screenID) } label: {
                    Image(systemName: favorite ? "star.fill" : "star")
                        .foregroundStyle(favorite ? AnyShapeStyle(.yellow) : AnyShapeStyle(.primary))
                        .contentTransition(.symbolEffect(.replace))
                }
                .accessibilityLabel(Text(favorite ? "Remove Favorite" : "Add Favorite"))
            }
        }
        .navigationDestination(isPresented: $viewing) {
            ScreenshotViewer(screenID: screenID, state: preview, metadata: detail?.value.preview) {
                await reload(fetchImage: false)
                return detail?.value.preview
            }
        }
        .confirmationDialog(confirmationTitle, isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            presenting: confirming) { action in
            Button(role: .destructive) { send(action) } label: { Text(ScreenActionStyle(action.id).label) }
        } message: { _ in
            Text("This interrupts what the screen shows.")
        }
        .sheet(isPresented: $showingShowNow) {
            if let detail {
                ShowNowFlow(target: .init(kind: .screen, id: screenID, name: detail.value.name, screenCount: 1))
            }
        }
        .sheet(isPresented: $showingDefault) {
            DefaultContentView(screenID: screenID, screenName: detail?.value.name ?? "", current: detail?.value.defaultContent?.name) {
                await reload(fetchImage: false)
            }
        }
        .onAppear {
            visible = true
            model.recordVisit(screen: screenID)
        }
        .onDisappear {
            visible = false
            preview.cancelCapture()
        }
        // Renews only while visible, active, and not dimmed. The task ends
        // when any of them changes.
        .task(id: LeaseKey(visible: visible, active: scenePhase == .active, dimmed: isLuminanceReduced, scope: model.scope)) {
            guard visible, scenePhase == .active, !isLuminanceReduced else { return }
            await reload(fetchImage: true, renewLease: true)
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.refreshInterval)
                guard !Task.isCancelled else { break }
                await reload(fetchImage: true, renewLease: true)
            }
        }
        .studioHandoff(.screen, path: detail?.value.studioPath, title: detail?.value.name ?? "")
    }

    private var confirmationTitle: Text {
        guard let action = confirming else { return Text(verbatim: "") }
        return Text("\(Text(ScreenActionStyle(action.id).label)) on \(detail?.value.name ?? "")?")
    }

    // MARK: Content

    @ViewBuilder
    private func content(_ screen: ScreenDetail) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                StatusLabel(status: screen.status)
                if ScreenStatusStyle.isConnected(screen.status) {
                    let playback = PlaybackStyle(screen.playback.state)
                    ToneLabel(text: playback.label, symbol: playback.symbol, tone: playback.tone)
                }
                if !screen.location.isEmpty {
                    Text(screen.location).font(.footnote).foregroundStyle(.secondary)
                }
                AgeLabel(date: screen.generatedAt)
            }
            if let error { ErrorRow(error: error) }
        }

        if !screen.incidents.isEmpty {
            Section("Incidents") {
                ForEach(screen.incidents, id: \.id) { incident in
                    IncidentRow(incident: incident, canAcknowledge: screen.permissions.manageIncidents) {
                        await reload(fetchImage: false)
                    }
                }
            }
        }

        Section {
            PreviewCard(state: preview, metadata: screen.preview) {
                guard let service = model.service else { return }
                preview.capture(screenID: screenID, service: service) {
                    await reload(fetchImage: true)
                    return detail?.value.preview
                }
            } open: {
                viewing = true
            }
        }

        Section("Playing") {
            NowPlaying(screen: screen)
            ForEach(screen.overrides, id: \.id) { item in
                OverrideRow(item: item) { await reload(fetchImage: false) }
            }
            if screen.permissions.assignContent {
                Button { showingShowNow = true } label: {
                    Label("Show Now", systemImage: "play.rectangle.on.rectangle")
                }
                .buttonStyle(.glassProminent)
                .listRowBackground(Color.clear)
                .disabled(!model.canReach)
            }
        }

        Section("Actions") {
            ForEach(screen.actions.filter(\.available), id: \.id) { action in
                actionRow(action, screen: screen)
            }
            if screen.permissions.assignContent {
                Button { showingDefault = true } label: { Label("Change Default Content", systemImage: "rectangle.stack") }
                    .disabled(!model.canReach)
            }
            if let reason = unavailableReason(screen) {
                Text(reason).font(.footnote).foregroundStyle(.secondary)
            } else if !model.canReach {
                Text(OperationsError.relayUnreachable.message).font(.footnote).foregroundStyle(.secondary)
            }
        }

        Section("More") {
            if !screen.upcoming.isEmpty {
                NavigationLink {
                    List {
                        ForEach(Array(screen.upcoming.prefix(5).enumerated()), id: \.offset) { _, item in
                            VStack(alignment: .leading) {
                                Text(item.contentName)
                                Text(item.start, format: .dateTime.hour().minute())
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .navigationTitle("Up Next")
                } label: {
                    Label("Up Next", systemImage: "calendar")
                }
            }
            if !screen.commands.isEmpty {
                NavigationLink {
                    List {
                        ForEach(screen.commands.prefix(5), id: \.id) { CommandHistoryRow(command: $0) }
                    }
                    .navigationTitle("Recent Commands")
                } label: {
                    Label("Recent Commands", systemImage: "clock.arrow.circlepath")
                }
            }
            NavigationLink {
                List {
                    StackedValue(label: "Platform", value: screen.playerFamily ?? screen.platform)
                    if !screen.playerVersion.isEmpty { StackedValue(label: "Version", value: screen.playerVersion) }
                    if let heartbeat = screen.lastHeartbeatAt {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Heartbeat").font(.footnote).foregroundStyle(.secondary)
                            Text(heartbeat, format: .relative(presentation: .named))
                        }
                        .accessibilityElement(children: .combine)
                    }
                    if let group = screen.syncGroupName { StackedValue(label: "Display Group", value: group) }
                    if let content = screen.defaultContent { StackedValue(label: "Default content", value: content.name) }
                }
                .navigationTitle("Player")
            } label: {
                Label("Player Details", systemImage: "info.circle")
            }
        }
    }

    @ViewBuilder
    private func actionRow(_ action: ScreenAction, screen: ScreenDetail) -> some View {
        let style = ScreenActionStyle(action.id)
        if let id = sent[action.id], let operation = model.operations.operation(id), !operation.phase.isFinal || operation.startedAt > .now.addingTimeInterval(-60) {
            NavigationLink(value: WatchRoute.operations) {
                OperationSummaryRow(operation: operation)
            }
        } else {
            Button {
                if style.disruptive { confirming = action } else { send(action) }
            } label: {
                Label { Text(style.label) } icon: { Image(systemName: style.symbol) }
            }
            .disabled(!model.canReach)
        }
    }

    private func send(_ action: ScreenAction) {
        guard let name = detail?.value.name, let id = model.send(action, screenID: screenID, screenName: name) else { return }
        sent[action.id] = id
    }

    private func unavailableReason(_ screen: ScreenDetail) -> LocalizedStringResource? {
        guard screen.actions.allSatisfy({ !$0.available }), let reason = screen.actions.first?.reason else { return nil }
        return reasonText(reason)
    }

    // MARK: Loading

    private func reload(fetchImage: Bool, renewLease: Bool = false) async {
        guard let service = model.service else {
            error = .relayUnreachable
            return
        }
        let scope = model.scope
        if renewLease { try? await service.renewPreview(screenID: screenID, forceCapture: false) }
        do {
            let value = try await service.screen(id: screenID)
            guard scope == model.scope, !Task.isCancelled else { return }
            detail = Received(value: value, at: .now)
            error = nil
            if fetchImage { await preview.update(from: value.preview, screenID: screenID, service: service) }
        } catch {
            guard scope == model.scope, !Task.isCancelled else { return }
            if error == .notFound || error == .forbidden || error == .unauthenticated {
                detail = nil
                preview.clear()
            }
            self.error = error
        }
    }
}

extension ScreenAction: @retroactive Identifiable {}

/// What the screen plays. When the Player reports the content that the
/// Server expects, one line says so. When they differ, both are shown with
/// the likely reason.
struct NowPlaying: View {
    let screen: ScreenDetail

    var body: some View {
        let actual = screen.actual.presentation ?? screen.actual.content
        let expected = screen.expected
        VStack(alignment: .leading, spacing: 3) {
            if let actual, expected.contentId == nil || actual.id == expected.contentId {
                StackedValue(label: "Showing", value: actual.name)
                Text(sourceText(expected.source, schedule: expected.scheduleName))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else if let name = expected.contentName {
                StackedValue(label: "Should show", value: name)
                if let actual {
                    ToneLabel(text: "The Player reports \(actual.name).", symbol: "arrow.left.arrow.right", tone: .degraded)
                        .font(.footnote)
                    Text("The Player may still be switching, or it can't play the expected content.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    Text(ScreenStatusStyle.isConnected(screen.status)
                         ? "The Player hasn't reported what it shows."
                         : "The Player isn't connected, so what it shows is unknown.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                Text(sourceText(expected.source, schedule: expected.scheduleName))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                Text("Nothing is assigned to this screen.").foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func sourceText(_ source: String, schedule: String?) -> LocalizedStringResource {
        switch source {
        case "takeover": "A Takeover decides what plays."
        case "quick_present": "Show Now decides what plays until it ends."
        case "schedule": "The schedule \(schedule ?? "") decides what plays."
        case "assignment", "assigned_fallback": "The default content plays when nothing else applies."
        default: "Nothing decides what plays yet."
        }
    }
}
