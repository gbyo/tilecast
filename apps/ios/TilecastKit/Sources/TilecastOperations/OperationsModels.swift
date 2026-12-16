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
/// The preview block of a screen detail.
public typealias ScreenPreview = ScreenDetail.PreviewPayload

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
