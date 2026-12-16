import SwiftUI
import TilecastOperations

/// Recent incidents, failed commands, and finished Player updates, newest
/// first, as the Server lists them.
struct ActivityView: View {
    @Environment(WatchModel.self) private var model

    var body: some View {
        List {
            if let activity = model.activity {
                if activity.value.items.isEmpty {
                    Text("Nothing recent").foregroundStyle(.secondary)
                }
                ForEach(activity.value.items, id: \.id) { item in
                    row(item)
                }
                Section { AgeLabel(date: activity.value.generatedAt) }
            } else if let error = model.lastError {
                Text(error.message).foregroundStyle(.orange)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Activity")
        .task { await model.refreshActivity() }
        .refreshable { await model.refreshActivity() }
    }

    @ViewBuilder
    private func row(_ item: ActivityItem) -> some View {
        if let incident = item.incident {
            IncidentRow(incident: incident, canAcknowledge: model.fleet?.value.permissions.manageIncidents ?? false) {
                await model.refreshActivity()
            }
        } else {
            let content = VStack(alignment: .leading, spacing: 2) {
                Text(title(item)).lineLimit(2)
                HStack(spacing: 4) {
                    if let name = item.screenName { Text(name) }
                    Text(item.occurredAt, format: .relative(presentation: .named))
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            if let screenID = item.screenId {
                NavigationLink(value: WatchRoute.screen(screenID)) { content }
            } else {
                content
            }
        }
    }

    private func title(_ item: ActivityItem) -> LocalizedStringResource {
        switch item.kind {
        case "command":
            let name = ScreenActionStyle(commandAction(item.commandType ?? "")).label
            return "\(name): \(CommandPhaseText(CommandPhase(state: item.commandState ?? item.state ?? "", resultCode: nil)).label)"
        case "deployment":
            return "Player update \(item.deploymentName ?? ""): \(item.state ?? "")"
        default:
            return "Activity"
        }
    }

    /// The action id of a command type, for its label.
    private func commandAction(_ type: String) -> String {
        switch type {
        case "identify_screen": "identify"
        case "sync_now": "sync"
        case "reload_playback": "reload"
        case "restart_player_process": "restart"
        case "display_power_on": "display_on"
        case "display_power_off": "display_off"
        default: type
        }
    }
}
