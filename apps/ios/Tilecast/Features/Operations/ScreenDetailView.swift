import SwiftUI
import TilecastCore
import TilecastOperations

/// One screen: what it shows, what it should show, what overrides it, and
/// the commands the Server says it can take.
struct ScreenDetailView: View {
    let screenID: String
    let name: String
    let store: OperationsStore
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) private var host
    @Environment(ScreenPreviewRoute.self) private var previews
    @State private var detail: ScreenDetail?
    @State private var loadGeneration = 0
    @State private var error: OperationsError?
    @State private var runner = ActionRunner<ScreenDetail>()

    var body: some View {
        List {
            if let detail {
                if let error { OperationsErrorBanner(error: error) { await load() } }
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
            FocusedResourceActions("Screen", actions: actions, targets: [$0], runner: runner)
        })
        .task(id: screenID) { await keepLoaded() }
        .onChange(of: trackedPhases) { old, new in
            // A command that finished changes what the Server reports.
            if new.filter(\.isFinal).count > old.filter(\.isFinal).count { Task { await load() } }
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
        return host.hasNativeCredential(forServer: profile.id)
    }

    /// The Server's own action list decides what is available and why not.
    /// Disruptive commands ask first.
    private var actions: [ResourceAction<ScreenDetail>] {
        var actions: [ResourceAction<ScreenDetail>] = []
        if canPreview {
            actions.append(ResourceAction(id: "screen.screenshot", title: "Screenshot", systemImage: "photo", section: "view",
                                          shortcut: KeyboardShortcut("p", modifiers: [.command, .shift])) { targets in
                guard let detail = targets.first else { return }
                previews.request = .init(screenID: detail.id, title: detail.name,
                                         serverID: store.serverID, installationID: store.installationID)
            })
        }
        if let detail, let studioPath = detail.studioPath {
            actions.append(ResourceAction(id: "screen.studio", title: "Open in Studio", systemImage: "safari", section: "view") { _ in
                path.append(.studio(path: studioPath, title: detail.name))
            })
        }
        for action in detail?.actions ?? [] {
            let style = ScreenActionStyle(action.id)
            let disruptive = style.disruptive
            actions.append(ResourceAction(
                id: "screen.action.\(action.id)", title: style.label, systemImage: style.symbol,
                section: disruptive ? "disruptive" : "commands",
                submenu: action.id.hasPrefix("display_") ? ("Display Power", "tv") : nil,
                shortcut: action.id == "identify" ? KeyboardShortcut("i", modifiers: [.command, .shift]) : nil,
                confirmation: disruptive ? { targets in
                    .init(title: "\(String(localized: style.label))?",
                          message: "This interrupts what \(targets.first?.name ?? "") shows.",
                          confirmLabel: style.label, destructive: true)
                } : nil,
                availability: { _ in
                    action.available ? .available : .disabled(action.reason.map(reasonText))
                }
            ) { targets in
                guard let detail = targets.first, let service = await store.service() else { return }
                store.tracker.sendCommand(action.commandType, screenID: detail.id, screenName: detail.name,
                                          serverID: store.serverID, installationID: store.installationID, service: service)
            })
        }
        return actions
    }

    // MARK: Sections

    @ViewBuilder private func sections(_ detail: ScreenDetail) -> some View {
        Section {
            StatusLabel(status: detail.status)
            let playback = PlaybackStyle(detail.playback.state)
            ToneLabel(text: playback.label, symbol: playback.symbol, tone: playback.tone)
            if let date = detail.lastContactAt {
                LabeledContent { Text(date, format: .relative(presentation: .named)) } label: { Text("Last Contact") }
            }
            if !detail.location.isEmpty {
                LabeledContent { Text(verbatim: detail.location) } label: { Text("Location") }
            }
        }

        let commandActions = detail.actions.filter(\.available)
        if !commandActions.isEmpty || !tracked.isEmpty {
            Section("Commands") {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(actions.filter { $0.id.hasPrefix("screen.action.") }) { action in
                            let availability = action.resolvedAvailability(for: [detail])
                            if availability != .hidden {
                                Button(role: action.role) { runner.run(action, on: [detail]) } label: {
                                    Label { Text(action.title) } icon: { Image(systemName: action.systemImage) }
                                }
                                .buttonStyle(.bordered)
                                .disabled(availability != .available)
                                .accessibilityIdentifier(action.id)
                            }
                        }
                    }
                }
                ForEach(tracked) { operation in TrackedOperationRow(operation: operation) }
            }
        }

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
            if let fallback = detail.defaultContent {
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

        if let preview = detail.preview {
            Section("Screenshot") {
                if preview.protected == true {
                    Text("The screen shows protected content.").foregroundStyle(.secondary)
                } else if let captured = preview.capturedAt {
                    LabeledContent { Text(captured, format: .relative(presentation: .named)) } label: { Text("Captured") }
                }
                if canPreview {
                    Button("View Screenshot", systemImage: "photo") {
                        previews.request = .init(screenID: detail.id, title: detail.name,
                                                 serverID: store.serverID, installationID: store.installationID)
                    }
                    .accessibilityIdentifier("screen.viewScreenshot")
                }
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
            return
        }
        do {
            let value = try await service.screen(id: screenID)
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

/// A command this app sent, and where it is.
struct TrackedOperationRow: View {
    let operation: TrackedOperation

    var body: some View {
        let phase = OperationPhaseText(operation.phase)
        VStack(alignment: .leading, spacing: 2) {
            if case .command(let type) = operation.kind {
                Text(ScreenActionStyle(type).label)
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
