import SwiftUI
import TilecastCore
import TilecastOperations

/// The fleet at a glance: the Server's counts, what needs attention, and
/// open incidents. Every number is the Server's.
struct OverviewView: View {
    let store: OperationsStore
    @Binding var path: [NativeRoute]

    var body: some View {
        List {
            if let fleet = store.fleet {
                if let error = store.error {
                    OperationsErrorBanner(error: error) { await store.refresh() }
                }
                summary(fleet)
                attention(fleet)
                incidents(fleet)
                operations(fleet)
                if let studioPath = fleet.studioPath {
                    Section {
                        NavigationLink(value: NativeRoute.studio(path: studioPath, title: fleet.installationName)) {
                            Label("Open in Studio", systemImage: "safari")
                        }
                        .accessibilityIdentifier("overview.openInStudio")
                    }
                }
            }
        }
        .navigationTitle(Text(verbatim: store.fleet?.installationName ?? String(localized: "Overview")))
        .refreshable { await store.refresh() }
        .overlay {
            if store.fleet == nil {
                if let error = store.error {
                    ContentUnavailableView {
                        Label { Text("Overview Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                    } description: {
                        Text(error.message)
                    } actions: {
                        Button("Try Again") { Task { await store.refresh() } }
                    }
                } else {
                    ProgressView()
                }
            }
        }
        .toolbar {
            if let updated = store.updatedAt {
                ToolbarItem(placement: .status) {
                    Text("Updated \(Text(updated, format: .relative(presentation: .named)))")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .task { await store.keepFresh() }
    }

    @ViewBuilder private func summary(_ fleet: FleetStatus) -> some View {
        Section("Screens") {
            LabeledContent("Total", value: fleet.screens.total, format: .number)
            LabeledContent("Online", value: fleet.screens.online, format: .number)
            ForEach(["offline", "stale", "disabled", "awaiting_player"], id: \.self) { status in
                if let count = fleet.screens.byStatus.additionalProperties[status], count > 0 {
                    let style = ScreenStatusStyle(status)
                    LabeledContent {
                        Text(count, format: .number)
                    } label: {
                        ToneLabel(text: style.label, symbol: style.symbol, tone: style.tone)
                    }
                }
            }
        }
        Section("Playback") {
            playbackRow("healthy", fleet.playback.healthy)
            playbackRow("impaired", fleet.playback.impaired)
            playbackRow("offline", fleet.playback.offline)
            playbackRow("unmeasured", fleet.playback.unmeasured)
        }
    }

    private func playbackRow(_ state: String, _ count: Int64) -> some View {
        let style = PlaybackStyle(state)
        return LabeledContent {
            Text(count, format: .number)
        } label: {
            ToneLabel(text: style.label, symbol: style.symbol, tone: style.tone)
        }
    }

    @ViewBuilder private func attention(_ fleet: FleetStatus) -> some View {
        Section {
            if fleet.attention.items.isEmpty {
                ToneLabel(text: "Every screen is working.", symbol: "checkmark.circle.fill", tone: .healthy)
            }
            ForEach(fleet.attention.items, id: \.screenId) { item in
                NavigationLink(value: NativeRoute.screen(id: item.screenId, name: item.screenName)) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: item.screenName).font(.body.weight(.medium))
                        ForEach(Array(item.reasons.enumerated()), id: \.offset) { _, reason in
                            let style = attentionStyle(reason)
                            ToneLabel(text: attentionText(reason), symbol: style.symbol, tone: style.tone).font(.footnote)
                        }
                        if !item.location.isEmpty {
                            Text(verbatim: item.location).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } header: {
            Text("Needs Attention")
        }
    }

    @ViewBuilder private func incidents(_ fleet: FleetStatus) -> some View {
        if let incidents = fleet.incidents, !incidents.items.isEmpty {
            Section("Open Incidents") {
                ForEach(incidents.items, id: \.id) { incident in
                    let severity = SeverityStyle(incident.severity)
                    let row = VStack(alignment: .leading, spacing: 4) {
                        ToneLabel(verbatim: incident.title, symbol: severity.symbol, tone: severity.tone)
                        if let screen = incident.primaryScreenName {
                            Text(verbatim: screen).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    if let id = incident.primaryScreenId {
                        NavigationLink(value: NativeRoute.screen(id: id, name: incident.primaryScreenName ?? "")) { row }
                    } else {
                        row
                    }
                }
            }
        }
    }

    @ViewBuilder private func operations(_ fleet: FleetStatus) -> some View {
        if fleet.operations.takeovers > 0 || fleet.operations.temporaryContent > 0 {
            Section("Overrides") {
                if fleet.operations.takeovers > 0 {
                    LabeledContent("Takeovers", value: fleet.operations.takeovers, format: .number)
                }
                if fleet.operations.temporaryContent > 0 {
                    LabeledContent("Show Now", value: fleet.operations.temporaryContent, format: .number)
                }
            }
        }
    }
}
