import ActivityKit
import Foundation
import TilecastOperations

/// Keeps one Live Activity for each running Player update deployment of the
/// connected server. The app updates them from the Server's deployment
/// counts while it runs; an activity shows its last check time and turns
/// stale when the app has not checked for fifteen minutes. Remote updates
/// through push are not used yet.
@MainActor
final class PlayerUpdateActivities {
    /// How long a finished deployment stays on the Lock Screen.
    static let finishedDismissal: TimeInterval = 15 * 60

    func refresh(using service: any OperationsService, serverID: UUID, installationID: UUID, now: Date = .now) async {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let current = Activity<PlayerUpdateActivityAttributes>.activities
        // An activity of a server that is no longer connected cannot be
        // updated; end it rather than leave old numbers up.
        for activity in current where activity.attributes.serverID != serverID || activity.attributes.installationID != installationID {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        guard let fleet = try? await service.fleet() else { return }
        let running = fleet.operations.deployments.filter { !$0.terminal }
        var shown = Set<String>()
        for activity in current where activity.attributes.serverID == serverID && activity.attributes.installationID == installationID {
            shown.insert(activity.attributes.deploymentID)
            let deployment: DeploymentProgress?
            if let listed = fleet.operations.deployments.first(where: { $0.id == activity.attributes.deploymentID }) {
                deployment = listed
            } else {
                deployment = try? await service.deployment(id: activity.attributes.deploymentID)
            }
            guard let deployment else {
                await activity.end(nil, dismissalPolicy: .immediate)
                continue
            }
            let state = PlayerUpdateProgress(deployment, checkedAt: now)
            let content = ActivityContent(state: state, staleDate: now.addingTimeInterval(PlayerUpdateProgress.staleAfter))
            if state.terminal {
                await activity.end(content, dismissalPolicy: .after(now.addingTimeInterval(Self.finishedDismissal)))
            } else {
                await activity.update(content)
            }
        }
        for deployment in running where !shown.contains(deployment.id) {
            let attributes = PlayerUpdateActivityAttributes(
                serverID: serverID, installationID: installationID, deploymentID: deployment.id,
                deploymentName: deployment.name, versionName: deployment.versionName
            )
            let state = PlayerUpdateProgress(deployment, checkedAt: now)
            _ = try? Activity.request(
                attributes: attributes,
                content: ActivityContent(state: state, staleDate: now.addingTimeInterval(PlayerUpdateProgress.staleAfter))
            )
        }
    }

    /// Ends every activity, for example after sign-out.
    func endAll() async {
        for activity in Activity<PlayerUpdateActivityAttributes>.activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }
}
