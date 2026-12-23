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
                Section {
                    if let error = model.activityError { ErrorRow(error: error) }
                    AgeLabel(date: activity.value.generatedAt)
                }
            } else if let error = model.activityError ?? (model.canReach ? nil : .relayUnreachable) {
                ErrorRow(error: error) { await model.refreshActivity() }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Activity")
        .task { await model.refreshActivity() }
        .refreshable { await model.refreshActivity() }
        .studioHandoff(.incidents, path: model.activity?.value.items.lazy.compactMap(\.incident).first?.studioPath,
                       title: String(localized: "Incidents"))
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
            let name = ScreenActionStyle(item.commandType ?? "").label
            return "\(name): \(CommandPhaseText(CommandPhase(state: item.commandState ?? item.state ?? "", resultCode: nil)).label)"
        case "deployment":
            return "Player update \(item.deploymentName ?? "") ended"
        default:
            return "Activity"
        }
    }
}
