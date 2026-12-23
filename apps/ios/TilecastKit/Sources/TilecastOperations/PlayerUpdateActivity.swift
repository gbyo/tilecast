import Foundation

/// The content of a Player update Live Activity. The numbers are target
/// screen counts from the Server; the activity shows them and never a
/// computed percentage.
public struct PlayerUpdateProgress: Codable, Hashable, Sendable {
    public var status: String
    public var targets: Int
    public var completed: Int
    public var inProgress: Int
    public var failed: Int
    public var blocked: Int
    public var cancelled: Int
    public var terminal: Bool
    /// When the app last read the deployment from the Server.
    public var checkedAt: Date

    public init(status: String, targets: Int, completed: Int, inProgress: Int, failed: Int, blocked: Int, cancelled: Int, terminal: Bool, checkedAt: Date) {
        self.status = status
        self.targets = targets
        self.completed = completed
        self.inProgress = inProgress
        self.failed = failed
        self.blocked = blocked
        self.cancelled = cancelled
        self.terminal = terminal
        self.checkedAt = checkedAt
    }

    public init(_ deployment: DeploymentProgress, checkedAt: Date) {
        self.init(
            status: deployment.status,
            targets: Int(deployment.targets),
            completed: Int(deployment.completed),
            inProgress: Int(deployment.inProgress),
            failed: Int(deployment.failed),
            blocked: Int(deployment.blocked),
            cancelled: Int(deployment.cancelled),
            terminal: deployment.terminal,
            checkedAt: checkedAt
        )
    }

    /// How the deployment ended, for the final state of the activity.
    public enum Outcome: Equatable, Sendable {
        case running
        case completed
        case completedWithFailures
        case cancelled
    }

    public var outcome: Outcome {
        guard terminal else { return .running }
        if status == "cancelled" { return .cancelled }
        return failed > 0 || blocked > 0 ? .completedWithFailures : .completed
    }

    /// The activity becomes stale when the app has not read the deployment
    /// for this long. It then shows its last check time.
    public static let staleAfter: TimeInterval = 15 * 60
}

#if canImport(ActivityKit) && os(iOS)
import ActivityKit

/// The Live Activity of one Player update deployment. The iOS app starts
/// and updates it; the iOS widget extension draws it on the Lock Screen,
/// in the Dynamic Island, and on the paired Watch's Smart Stack.
public struct PlayerUpdateActivityAttributes: ActivityAttributes {
    public typealias ContentState = PlayerUpdateProgress

    public var serverID: UUID
    public var installationID: UUID
    public var deploymentID: String
    public var deploymentName: String
    public var versionName: String

    public init(serverID: UUID, installationID: UUID, deploymentID: String, deploymentName: String, versionName: String) {
        self.serverID = serverID
        self.installationID = installationID
        self.deploymentID = deploymentID
        self.deploymentName = deploymentName
        self.versionName = versionName
    }
}
#endif
