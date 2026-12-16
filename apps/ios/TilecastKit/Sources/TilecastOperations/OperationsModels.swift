import Foundation
import TilecastClient

// The operational read models are the generated types of the open
// /api/v1/operations/* schemas. These names keep call sites readable; they
// add no fields of their own.
public typealias FleetStatus = Components.Schemas.OperationsFleet
public typealias ScreenRow = Components.Schemas.OperationsScreenRow
public typealias ScreenGroup = Components.Schemas.OperationsGroup
public typealias ScreenDetail = Components.Schemas.OperationsScreen
public typealias ScreenCommand = Components.Schemas.OperationsCommand
public typealias ScreenAction = Components.Schemas.OperationsAction
public typealias ScreenOverride = Components.Schemas.OperationsOverride
public typealias ContentItem = Components.Schemas.OperationsContentItem
public typealias ActivityItem = Components.Schemas.OperationsActivityItem
public typealias DeploymentProgress = Components.Schemas.OperationsDeployment
public typealias OperationsIncident = Components.Schemas.OperationsIncident
public typealias AttentionReason = Components.Schemas.OperationsAttentionReason
public typealias PlaybackHealth = Components.Schemas.OperationsPlaybackHealth
public typealias OperationsPermissions = Components.Schemas.OperationsPermissions
public typealias PreviewMetadata = Components.Schemas.ScreenPreviewMetadata
/// The screenshot state of a screen, in the screen list and the detail.
public typealias ScreenPreview = Components.Schemas.OperationsScreenPreview
/// A Studio presentation the Server offers for a screen or a group, such as
/// Watch Live. The Server names its path.
public typealias ResourcePresentation = Components.Schemas.OperationsPresentation

extension ResourcePresentation {
    /// Studio's live view of a screen.
    public static let watchLive = "watch_live"
    /// Studio's Show Now flow for a screen or a Display Group.
    public static let showNow = "show_now"
}
public typealias GroupDetail = Components.Schemas.OperationsGroupDetail
public typealias GroupAction = Components.Schemas.OperationsGroupAction
public typealias GroupCommand = Components.Schemas.OperationsGroupCommand
public typealias DeploymentScreen = DeploymentProgress.ScreensPayloadPayload

/// What the Server did for each member when it took a group action. A
/// queued member's command has not run yet.
public struct GroupCommandOutcome: Codable, Hashable, Sendable {
    public struct Member: Codable, Hashable, Sendable, Identifiable {
        public enum State: String, Codable, Sendable {
            case queued, skipped, failed
            /// A state from a newer Server. Never shown as queued.
            case unknown
        }

        public var screenID: String
        public var name: String
        public var state: State
        /// The Server's reason code for a skipped or failed member.
        public var reason: String?
        public var commandID: String?

        public var id: String { screenID }

        public init(screenID: String, name: String, state: State, reason: String?, commandID: String?) {
            self.screenID = screenID
            self.name = name
            self.state = state
            self.reason = reason
            self.commandID = commandID
        }
    }

    public var groupID: String
    public var commandType: String
    public var idempotencyKey: String
    public var members: [Member]

    public init(groupID: String, commandType: String, idempotencyKey: String, members: [Member]) {
        self.groupID = groupID
        self.commandType = commandType
        self.idempotencyKey = idempotencyKey
        self.members = members
    }

    public var queued: [Member] { members.filter { $0.state == .queued } }
}

/// One group action: the command, the member set the person confirmed, and
/// the key that makes a repeated request safe.
public struct GroupCommandRequest: Codable, Hashable, Sendable {
    public var groupID: String
    public var commandType: String
    /// The action's fingerprint from the group projection.
    public var fingerprint: String
    public var idempotencyKey: String

    public init(groupID: String, commandType: String, fingerprint: String, idempotencyKey: String) {
        self.groupID = groupID
        self.commandType = commandType
        self.fingerprint = fingerprint
        self.idempotencyKey = idempotencyKey
    }
}

/// The screen list and the Display Groups the caller can reach.
public struct ScreenList: Codable, Hashable, Sendable {
    public var generatedAt: Date
    public var items: [ScreenRow]
    public var groups: [ScreenGroup]

    public init(generatedAt: Date, items: [ScreenRow], groups: [ScreenGroup]) {
        self.generatedAt = generatedAt
        self.items = items
        self.groups = groups
    }
}

/// The recent activity feed.
public struct ActivityFeed: Codable, Hashable, Sendable {
    public var generatedAt: Date
    public var items: [ActivityItem]

    public init(generatedAt: Date, items: [ActivityItem]) {
        self.generatedAt = generatedAt
        self.items = items
    }
}

/// A still screenshot and the time the Player captured it. It is never a
/// live stream: the capture time is shown with it.
public struct PreviewImage: Codable, Hashable, Sendable {
    public var data: Data
    public var contentType: String
    public var capturedAt: Date?

    public init(data: Data, contentType: String, capturedAt: Date?) {
        self.data = data
        self.contentType = contentType
        self.capturedAt = capturedAt
    }
}

/// What the Server returned when it queued a Player command. The command
/// has not run: track it with `CommandProgress`.
public struct QueuedCommand: Codable, Hashable, Sendable {
    /// Nil when the Server answered with a body this client cannot read; the
    /// idempotency key still finds the command.
    public var id: String?
    public var idempotencyKey: String
    public var commandType: String
    public var sentAt: Date

    public init(id: String?, idempotencyKey: String, commandType: String, sentAt: Date) {
        self.id = id
        self.idempotencyKey = idempotencyKey
        self.commandType = commandType
        self.sentAt = sentAt
    }
}

/// The content and duration of a temporary presentation.
public struct ShowNowRequest: Codable, Hashable, Sendable {
    public enum Target: String, Codable, Sendable { case screen, group }
    public enum ContentType: String, Codable, Sendable { case playlist, layout }

    /// The durations that Quick Present offers. Zero means until it is ended.
    public static let durations = [5, 15, 30, 60, 0]

    public var target: Target
    public var targetID: String
    public var contentType: ContentType
    public var contentID: String
    public var durationMinutes: Int

    public init(target: Target, targetID: String, contentType: ContentType, contentID: String, durationMinutes: Int) {
        self.target = target
        self.targetID = targetID
        self.contentType = contentType
        self.contentID = contentID
        self.durationMinutes = durationMinutes
    }
}

/// The permanent default content of a screen.
public struct DefaultContentRequest: Codable, Hashable, Sendable {
    public var screenID: String
    public var contentType: ShowNowRequest.ContentType
    public var contentID: String

    public init(screenID: String, contentType: ShowNowRequest.ContentType, contentID: String) {
        self.screenID = screenID
        self.contentType = contentType
        self.contentID = contentID
    }
}
