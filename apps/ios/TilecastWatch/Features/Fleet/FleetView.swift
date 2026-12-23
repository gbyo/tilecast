import SwiftUI
import TilecastOperations

/// The fleet at a glance: health first, problems right below it, then the
/// ways in. Numbers come from the Server's fleet projection; before the
/// first answer the saved summary is shown with its age.
struct FleetView: View {
    @Environment(WatchModel.self) private var model
    @State private var showingShowNow = false

    var body: some View {
        List {
            summary
            if let fleet = model.fleet?.value {
                problems(fleet)
                operations(fleet)
            } else if let snapshot = model.cachedSnapshot, !snapshot.attention.isEmpty {
                Section("Needs attention") {
                    ForEach(snapshot.attention) { screen in
                        NavigationLink(value: WatchRoute.screen(screen.id)) {
                            ScreenSummaryRow(name: screen.name, status: screen.status, reason: nil)
                        }
                    }
                }
            }
            if model.scope != nil { destinations }
        }
        .navigationTitle("Tilecast")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                NavigationLink(value: WatchRoute.servers) {
                    Image(systemName: "server.rack")
                }
                .accessibilityLabel(Text("Servers"))
            }
            if model.fleet?.value.permissions.assignContent == true, (model.fleet?.value.screens.total ?? 0) > 0 {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showingShowNow = true } label: { Image(systemName: "play.rectangle.on.rectangle") }
                        .accessibilityLabel(Text("Show Now"))
                }
            }
        }
        .sheet(isPresented: $showingShowNow) { ShowNowFlow(target: nil) }
        .refreshable { await model.refresh(force: true) }
        .task(id: model.scope) { await model.refresh() }
        .studioHandoff(.fleet, path: model.fleet?.value.studioPath, title: model.fleet?.value.installationName ?? "")
    }

    // MARK: Summary

    @ViewBuilder
    private var summary: some View {
        Section {
            if let server = model.selectedServer, !server.signedIn {
                ContentUnavailableView {
                    Label("Signed out", systemImage: "person.crop.circle.badge.xmark")
                } description: {
                    Text("Sign in to \(server.name) in Tilecast on iPhone.")
                }
            } else if let fleet = model.fleet {
                if fleet.value.screens.total == 0 {
                    ContentUnavailableView {
                        Label("No screens yet", systemImage: "rectangle.dashed")
                    } description: {
                        Text("Pair a screen in Tilecast Studio. It appears here when it is approved.")
                    }
                } else {
                    HealthSummary(name: fleet.value.installationName, online: fleet.value.screens.online,
                                  total: fleet.value.screens.total, attention: fleet.value.attention.total,
                                  offline: fleet.value.screens.byStatus.additionalProperties["offline", default: 0],
                                  generatedAt: fleet.value.generatedAt, saved: false)
                }
                if let error = model.lastError {
                    ErrorRow(error: error) { await model.refresh(force: true) }
                }
            } else if let snapshot = model.cachedSnapshot {
                HealthSummary(name: snapshot.installationName, online: snapshot.onlineScreens, total: snapshot.totalScreens,
                              attention: snapshot.attentionCount, offline: nil, generatedAt: snapshot.generatedAt, saved: true)
                if let error = model.lastError {
                    ErrorRow(error: error) { await model.refresh(force: true) }
                } else if model.isRefreshing {
                    ProgressView().frame(maxWidth: .infinity)
                }
            } else if let error = model.lastError {
                ContentUnavailableView {
                    Label("Can't reach \(model.selectedServer?.name ?? "")", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await model.refresh(force: true) } }
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            }
        }
    }

    // MARK: Problems

    @ViewBuilder
    private func problems(_ fleet: FleetStatus) -> some View {
        if fleet.attention.total > 0 {
            Section {
                ForEach(fleet.attention.items.prefix(5), id: \.screenId) { item in
                    NavigationLink(value: WatchRoute.screen(item.screenId)) {
                        ScreenSummaryRow(name: item.screenName, status: item.status, reason: item.reasons.first)
                    }
                }
                if fleet.attention.total > 5 {
                    NavigationLink("All \(fleet.attention.total)", value: WatchRoute.screens(.attention))
                }
            } header: {
                Text("Needs attention")
            }
        } else if fleet.screens.total > 0 {
            Section {
                ToneLabel(text: "No screens need attention", symbol: "checkmark.seal.fill", tone: .healthy)
            }
        }
        if let incidents = fleet.incidents, incidents.active > 0 {
            Section {
                NavigationLink(value: WatchRoute.activity) {
                    let critical = incidents.bySeverity.additionalProperties["critical", default: 0]
                    VStack(alignment: .leading, spacing: 2) {
                        ToneLabel(text: "\(incidents.active) open incidents", symbol: critical > 0 ? "exclamationmark.octagon.fill" : "exclamationmark.triangle.fill",
                                  tone: critical > 0 ? .critical : .degraded)
                        if critical > 0 {
                            Text("\(critical) critical").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }

    // MARK: Operations

    @ViewBuilder
    private func operations(_ fleet: FleetStatus) -> some View {
        let running = fleet.operations.deployments.filter { !$0.terminal }
        let pending = model.currentOperations.filter { !$0.phase.isFinal }
        if !running.isEmpty || fleet.operations.temporaryContent > 0 || fleet.operations.takeovers > 0 || !pending.isEmpty {
            Section("In progress") {
                if !pending.isEmpty {
                    NavigationLink(value: WatchRoute.operations) {
                        ToneLabel(text: "\(pending.count) of your actions", symbol: "clock.arrow.circlepath", tone: .active)
                    }
                }
                ForEach(running, id: \.id) { deployment in
                    NavigationLink(value: WatchRoute.deployment(deployment.id)) {
                        DeploymentRow(deployment: deployment)
                    }
                }
                if fleet.operations.temporaryContent > 0 {
                    ToneLabel(text: "\(fleet.operations.temporaryContent) Show Now presentations", symbol: "play.rectangle.fill", tone: .active)
                }
                if fleet.operations.takeovers > 0 {
                    ToneLabel(text: "\(fleet.operations.takeovers) Takeovers", symbol: "exclamationmark.bubble.fill", tone: .critical)
                }
            }
        }
    }

    // MARK: Destinations

    private var destinations: some View {
        Section {
            NavigationLink(value: WatchRoute.screens(.all)) {
                DestinationLabel(title: "All Screens", symbol: "rectangle.on.rectangle")
            }
            NavigationLink(value: WatchRoute.groups) {
                DestinationLabel(title: "Display Groups", symbol: "rectangle.3.group")
            }
            NavigationLink(value: WatchRoute.screens(.favorites)) {
                DestinationLabel(title: "Favorites", symbol: "star.fill", color: .yellow)
            }
            NavigationLink(value: WatchRoute.screens(.recent)) {
                DestinationLabel(title: "Recent", symbol: "clock")
            }
            NavigationLink(value: WatchRoute.activity) {
                DestinationLabel(title: "Activity", symbol: "list.bullet.rectangle")
            }
            if !model.currentOperations.isEmpty {
                NavigationLink(value: WatchRoute.operations) {
                    DestinationLabel(title: "Your Actions", symbol: "clock.arrow.circlepath")
                }
            }
        }
    }
}

/// A way into the app, its symbol in the Tilecast accent.
struct DestinationLabel: View {
    let title: LocalizedStringResource
    let symbol: String
    var color: Color = .accentColor

    var body: some View {
        Label {
            Text(title)
        } icon: {
            Image(systemName: symbol)
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(color)
        }
    }
}

/// The installation's health: a gauge of screens online, the count that
/// needs attention, and how old the numbers are.
struct HealthSummary: View {
    let name: String
    let online: Int
    let total: Int
    let attention: Int
    let offline: Int?
    let generatedAt: Date
    /// The numbers come from the saved summary, not a fresh answer.
    let saved: Bool

    private var tone: Tone {
        if total == 0 { return .neutral }
        if online == 0 { return .critical }
        return attention > 0 ? .degraded : .healthy
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(name)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { gauge; counts }
                VStack(alignment: .leading, spacing: 4) { gauge; counts }
            }
            if saved {
                ToneLabel(text: "Saved summary", symbol: "tray.full", tone: .neutral)
                    .font(.footnote)
            }
            AgeLabel(date: generatedAt)
        }
        .accessibilityElement(children: .combine)
    }

    private var gauge: some View {
        Gauge(value: Double(online), in: 0...Double(max(total, 1))) {
            Image(systemName: "rectangle.on.rectangle")
        } currentValueLabel: {
            Text(online, format: .number)
                .contentTransition(.numericText(value: Double(online)))
        }
        .gaugeStyle(.accessoryCircular)
        .tint(tone.color)
        .accessibilityHidden(true)
    }

    private var counts: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("\(online) of \(total) online")
                .font(.headline)
                .contentTransition(.numericText(value: Double(online)))
            if attention > 0 {
                ToneLabel(text: "\(attention) need attention", symbol: "exclamationmark.triangle.fill", tone: .degraded)
                    .font(.footnote)
            }
            if let offline, offline > 0 {
                ToneLabel(text: "\(offline) offline", symbol: "xmark.circle.fill", tone: .critical)
                    .font(.footnote)
            }
        }
    }
}

struct ScreenSummaryRow: View {
    let name: String
    let status: String
    let reason: AttentionReason?

    var body: some View {
        let style = ScreenStatusStyle(status)
        let mark = reason.map(attentionStyle) ?? (symbol: style.symbol, tone: style.tone)
        HStack {
            Image(systemName: mark.symbol)
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(mark.tone.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading) {
                Text(name)
                    .lineLimit(2)
                Text(reason.map(attentionText) ?? style.label)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(style.label))
    }
}

/// A Player update deployment by its target counts.
struct DeploymentRow: View {
    let deployment: DeploymentProgress

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(deployment.name)
                .lineLimit(2)
            ProgressView(value: Double(deployment.completed), total: Double(max(deployment.targets, 1)))
                .tint(deployment.failed > 0 ? Tone.degraded.color : Tone.active.color)
                .accessibilityHidden(true)
            Text("\(deployment.completed) of \(deployment.targets) updated")
                .font(.footnote)
                .contentTransition(.numericText(value: Double(deployment.completed)))
            if deployment.failed > 0 || deployment.blocked > 0 {
                ToneLabel(text: "\(deployment.failed) failed, \(deployment.blocked) blocked", symbol: "exclamationmark.triangle.fill", tone: .degraded)
                    .font(.footnote)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
