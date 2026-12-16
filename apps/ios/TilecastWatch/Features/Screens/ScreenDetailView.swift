import SwiftUI
import TilecastOperations

/// One screen: what it shows, what it should show, and why. While the view
/// is visible and the wrist is raised it renews the preview lease and
/// re-reads the projection every 30 seconds, as Studio does. It stops when
/// the view leaves the screen or the Watch dims.
struct ScreenDetailView: View {
    let screenID: String

    @Environment(WatchModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var detail: Received<ScreenDetail>?
    @State private var error: OperationsError?
    @State private var preview = PreviewState()
    @State private var activeCommand: ScreenAction?
    @State private var showingShowNow = false
    @State private var showingDefault = false

    static let refreshInterval: Duration = .seconds(30)

    var body: some View {
        List {
            if let detail {
                content(detail.value, receivedAt: detail.at)
            } else if let error {
                Text(error.message).foregroundStyle(.orange)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle(detail?.value.name ?? "")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    model.toggleFavorite(screenID)
                } label: {
                    Image(systemName: model.isFavorite(screenID) ? "star.fill" : "star")
                }
                .accessibilityLabel(Text(model.isFavorite(screenID) ? "Remove Favorite" : "Add Favorite"))
            }
        }
        .sheet(item: $activeCommand) { action in
            CommandSheet(screenID: screenID, screenName: detail?.value.name ?? "", action: action) {
                await reload(fetchImage: false)
            }
        }
        .sheet(isPresented: $showingShowNow) {
            ShowNowView(target: .screen, targetID: screenID, targetName: detail?.value.name ?? "") {
                await reload(fetchImage: false)
            }
        }
        .sheet(isPresented: $showingDefault) {
            DefaultContentView(screenID: screenID, screenName: detail?.value.name ?? "", current: detail?.value.defaultContent?.name) {
                await reload(fetchImage: false)
            }
        }
        // Renews only while visible and active; the task ends with the view.
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            await reload(fetchImage: true, renewLease: true)
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.refreshInterval)
                if Task.isCancelled { break }
                await reload(fetchImage: true, renewLease: true)
            }
        }
    }

    @ViewBuilder
    private func content(_ screen: ScreenDetail, receivedAt: Date) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                StatusLabel(status: screen.status)
                let playback = PlaybackStyle(screen.playback.state)
                Label { Text(playback.label) } icon: { Image(systemName: playback.symbol).foregroundStyle(playback.color) }
                AgeLabel(date: screen.generatedAt)
            }
        }

        Section("Preview") {
            PreviewCard(state: preview, metadata: screen.preview, status: screen.status) {
                Task { await capture() }
            }
        }

        Section("Now playing") {
            if let content = screen.actual.content ?? screen.actual.presentation {
                LabeledContent("Showing", value: content.name)
            } else {
                Text("The Player hasn't reported what it shows.")
                    .foregroundStyle(.secondary)
            }
            LabeledContent("Expected") {
                Text(screen.expected.contentName ?? String(localized: "Nothing assigned"))
            }
            Text(sourceText(screen.expected.source, schedule: screen.expected.scheduleName))
                .font(.footnote)
                .foregroundStyle(.secondary)
        }

        if !screen.overrides.isEmpty {
            Section("Temporary content") {
                ForEach(screen.overrides, id: \.id) { item in
                    OverrideRow(item: item) { await reload(fetchImage: false) }
                }
            }
        }

        if !screen.upcoming.isEmpty {
            Section("Up next") {
                ForEach(Array(screen.upcoming.prefix(3).enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading) {
                        Text(item.contentName)
                        Text(item.start, format: .dateTime.hour().minute())
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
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

        Section("Actions") {
            ForEach(screen.actions.filter(\.available), id: \.id) { action in
                Button {
                    activeCommand = action
                } label: {
                    Label { Text(ScreenActionStyle(action.id).label) } icon: { Image(systemName: ScreenActionStyle(action.id).symbol) }
                }
            }
            if screen.permissions.assignContent {
                Button { showingShowNow = true } label: { Label("Show Now", systemImage: "play.rectangle.on.rectangle") }
                Button { showingDefault = true } label: { Label("Change Default Content", systemImage: "rectangle.stack") }
            }
            if let reason = unavailableReason(screen) {
                Text(reason)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }

        if !screen.commands.isEmpty {
            Section("Recent commands") {
                ForEach(screen.commands.prefix(5), id: \.id) { command in
                    CommandHistoryRow(command: command)
                }
            }
        }

        Section("Player") {
            LabeledContent("Platform", value: screen.playerFamily ?? screen.platform)
            if !screen.playerVersion.isEmpty { LabeledContent("Version", value: screen.playerVersion) }
            if let heartbeat = screen.lastHeartbeatAt {
                LabeledContent("Heartbeat") { Text(heartbeat, format: .relative(presentation: .named)) }
            }
            if let group = screen.syncGroupName { LabeledContent("Display Group", value: group) }
        }
    }

    private func sourceText(_ source: String, schedule: String?) -> LocalizedStringResource {
        switch source {
        case "takeover": "A Takeover decides what plays."
        case "quick_present": "Temporary content decides what plays until it ends."
        case "schedule": "The schedule \(schedule ?? "") decides what plays."
        case "assignment", "assigned_fallback": "The default content plays when nothing else applies."
        default: "Nothing decides what plays yet."
        }
    }

    private func unavailableReason(_ screen: ScreenDetail) -> LocalizedStringResource? {
        guard screen.actions.allSatisfy({ !$0.available }) else { return nil }
        switch screen.actions.first?.reason {
        case "permission_denied": return "Your account can't control this screen."
        case "no_active_credential": return "This screen has no active Player credential."
        case "screen_disabled": return "This screen is disabled."
        default: return nil
        }
    }

    private func reload(fetchImage: Bool, renewLease: Bool = false) async {
        guard let service = model.service else {
            error = .relayUnreachable
            return
        }
        if renewLease { try? await service.renewPreview(screenID: screenID, forceCapture: false) }
        do {
            let value = try await service.screen(id: screenID)
            detail = Received(value: value, at: .now)
            error = nil
            if fetchImage { await preview.update(from: value.preview, screenID: screenID, service: service) }
        } catch {
            self.error = error
        }
    }

    /// Asks the Player for a new still image now.
    private func capture() async {
        guard let service = model.service else { return }
        preview.requestingCapture = true
        defer { preview.requestingCapture = false }
        try? await service.renewPreview(screenID: screenID, forceCapture: true)
        for _ in 0..<6 {
            try? await Task.sleep(for: .seconds(3))
            let previous = preview.capturedAt
            await reload(fetchImage: true)
            if preview.capturedAt != previous { break }
        }
    }
}

extension ScreenAction: @retroactive Identifiable {}

/// How a Player command reads, and whether it needs a confirmation.
struct ScreenActionStyle {
    let label: LocalizedStringResource
    let symbol: String
    /// The command interrupts what the screen shows.
    let disruptive: Bool

    init(_ id: String) {
        switch id {
        case "identify": (label, symbol, disruptive) = ("Identify", "rectangle.badge.checkmark", false)
        case "sync": (label, symbol, disruptive) = ("Sync Content", "arrow.triangle.2.circlepath", false)
        case "reload": (label, symbol, disruptive) = ("Reload Playback", "arrow.clockwise", true)
        case "restart": (label, symbol, disruptive) = ("Restart Player", "power", true)
        case "display_on": (label, symbol, disruptive) = ("Turn Display On", "sun.max", false)
        case "display_off": (label, symbol, disruptive) = ("Turn Display Off", "moon", true)
        default: (label, symbol, disruptive) = ("Run Command", "terminal", true)
        }
    }
}

struct CommandHistoryRow: View {
    let command: ScreenCommand

    var body: some View {
        let phase = CommandPhase(state: command.state, resultCode: command.resultCode)
        VStack(alignment: .leading) {
            Text(command._type.replacingOccurrences(of: "_", with: " ").capitalized)
            HStack(spacing: 4) {
                Text(CommandPhaseText(phase).label)
                Text(command.createdAt, format: .relative(presentation: .named))
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}
