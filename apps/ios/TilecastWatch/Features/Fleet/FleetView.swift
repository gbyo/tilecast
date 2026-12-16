import SwiftUI
import TilecastOperations

/// The fleet at a glance. Numbers come from the Server's fleet projection;
/// before the first answer the cached summary is shown with its age.
struct FleetView: View {
    @Environment(WatchModel.self) private var model

    var body: some View {
        List {
            if let fleet = model.fleet {
                FleetSummary(
                    name: fleet.value.installationName, online: fleet.value.screens.online, total: fleet.value.screens.total,
                    generatedAt: fleet.value.generatedAt
                )
                attention(fleet.value)
                incidents(fleet.value)
                favorites
                operations(fleet.value)
            } else if let snapshot = model.cachedSnapshot {
                FleetSummary(name: snapshot.installationName, online: snapshot.onlineScreens, total: snapshot.totalScreens,
                             generatedAt: snapshot.generatedAt)
                if !snapshot.attention.isEmpty {
                    Section("Needs attention") {
                        ForEach(snapshot.attention) { screen in
                            NavigationLink(value: WatchRoute.screen(screen.id)) {
                                ScreenSummaryRow(name: screen.name, status: screen.status, detail: nil)
                            }
                        }
                    }
                }
            } else if model.isRefreshing {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            }
            if let error = model.lastError {
                Section {
                    Label { Text(error.message) } icon: { Image(systemName: "exclamationmark.triangle") }
                        .font(.footnote)
                        .foregroundStyle(.orange)
                }
            }
            Section {
                NavigationLink(value: WatchRoute.screens) {
                    Label("All Screens", systemImage: "rectangle.on.rectangle")
                }
                NavigationLink(value: WatchRoute.activity) {
                    Label("Activity", systemImage: "list.bullet.rectangle")
                }
            }
        }
        .navigationTitle(model.selectedServer?.name ?? String(localized: "Tilecast"))
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                NavigationLink(value: WatchRoute.servers) {
                    Image(systemName: "server.rack")
                }
                .accessibilityLabel(Text("Servers"))
            }
        }
        .refreshable { await model.refresh() }
        .task { await model.refresh() }
    }

    @ViewBuilder
    private func attention(_ fleet: FleetStatus) -> some View {
        if fleet.attention.total > 0 {
            Section {
                ForEach(fleet.attention.items, id: \.screenId) { item in
                    NavigationLink(value: WatchRoute.screen(item.screenId)) {
                        ScreenSummaryRow(name: item.screenName, status: item.status, detail: item.reasons.first.map(attentionText))
                    }
                }
            } header: {
                Text("Needs attention (\(fleet.attention.total))")
            }
        } else {
            Section {
                Label("No screens need attention", systemImage: "checkmark.seal")
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func incidents(_ fleet: FleetStatus) -> some View {
        if let incidents = fleet.incidents, incidents.active > 0 {
            Section("Incidents") {
                NavigationLink(value: WatchRoute.activity) {
                    VStack(alignment: .leading) {
                        Text("\(incidents.active) open")
                            .font(.headline)
                        let critical = incidents.bySeverity.additionalProperties["critical", default: 0]
                        if critical > 0 {
                            Text("\(critical) critical")
                                .font(.footnote)
                                .foregroundStyle(.red)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var favorites: some View {
        let ids = model.selectedServerID.flatMap { model.favorites[$0] } ?? []
        let rows = model.screens?.value.items ?? []
        let favorites = ids.compactMap { id in rows.first { $0.id == id } }
        if !favorites.isEmpty {
            Section("Favorites") {
                ForEach(favorites, id: \.id) { row in
                    NavigationLink(value: WatchRoute.screen(row.id)) {
                        ScreenSummaryRow(name: row.name, status: row.status, detail: PlaybackStyle(row.playback.state).label)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func operations(_ fleet: FleetStatus) -> some View {
        let running = fleet.operations.deployments.filter { !$0.terminal }
        if !running.isEmpty || fleet.operations.temporaryContent > 0 || fleet.operations.takeovers > 0 {
            Section("Active operations") {
                ForEach(running, id: \.id) { deployment in
                    DeploymentRow(deployment: deployment)
                }
                if fleet.operations.temporaryContent > 0 {
                    Label("\(fleet.operations.temporaryContent) temporary presentations", systemImage: "play.rectangle")
                }
                if fleet.operations.takeovers > 0 {
                    Label("\(fleet.operations.takeovers) Takeovers", systemImage: "exclamationmark.bubble")
                }
            }
        }
    }
}

struct FleetSummary: View {
    let name: String
    let online: Int
    let total: Int
    let generatedAt: Date

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text("\(online) of \(total) online")
                    .font(.title3.weight(.semibold))
                    .contentTransition(.numericText())
                AgeLabel(date: generatedAt)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

struct ScreenSummaryRow: View {
    let name: String
    let status: String
    let detail: LocalizedStringResource?

    var body: some View {
        let style = ScreenStatusStyle(status)
        HStack {
            Image(systemName: style.symbol)
                .foregroundStyle(style.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading) {
                Text(name)
                    .lineLimit(2)
                Text(detail ?? style.label)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(style.label))
    }
}

/// A Player update deployment by its target counts. No percentage is shown.
struct DeploymentRow: View {
    let deployment: DeploymentProgress

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(deployment.name)
                .lineLimit(2)
            Text("\(deployment.completed) of \(deployment.targets) updated")
                .font(.footnote)
            if deployment.failed > 0 || deployment.blocked > 0 {
                Text("\(deployment.failed) failed, \(deployment.blocked) blocked")
                    .font(.footnote)
                    .foregroundStyle(.orange)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
