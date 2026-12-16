import Foundation

/// A small summary of the fleet for complications, Smart Stack widgets, and
/// the WatchConnectivity application context. It holds counts, names, and
/// statuses only: no credential, no screenshot, and no incident text.
public struct FleetSnapshot: Codable, Hashable, Sendable {
    public struct Screen: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var name: String
        /// The computed screen status, as the Server reports it.
        public var status: String
        /// The playback health state, as the Server reports it.
        public var playback: String
        public var needsAttention: Bool

        public init(id: String, name: String, status: String, playback: String, needsAttention: Bool) {
            self.id = id
            self.name = name
            self.status = status
            self.playback = playback
            self.needsAttention = needsAttention
        }
    }

    public var serverID: UUID
    public var installationID: UUID
    public var installationName: String
    /// When the Server made the numbers.
    public var generatedAt: Date
    public var totalScreens: Int
    public var onlineScreens: Int
    public var attentionCount: Int
    /// Nil when the account cannot read Activity.
    public var activeIncidents: Int?
    public var criticalIncidents: Int?
    public var activeDeployments: Int
    /// The first screens that need attention, in the Server's order.
    public var attention: [Screen]
    /// The favorite screens, in the person's order.
    public var favorites: [Screen]

    public init(
        serverID: UUID, installationID: UUID, installationName: String, generatedAt: Date,
        totalScreens: Int, onlineScreens: Int, attentionCount: Int, activeIncidents: Int?,
        criticalIncidents: Int?, activeDeployments: Int, attention: [Screen], favorites: [Screen]
    ) {
        self.serverID = serverID
        self.installationID = installationID
        self.installationName = installationName
        self.generatedAt = generatedAt
        self.totalScreens = totalScreens
        self.onlineScreens = onlineScreens
        self.attentionCount = attentionCount
        self.activeIncidents = activeIncidents
        self.criticalIncidents = criticalIncidents
        self.activeDeployments = activeDeployments
        self.attention = attention
        self.favorites = favorites
    }

    /// The most items that a snapshot keeps in each list.
    public static let listLimit = 5

    /// Builds the summary from the Server's projections. The screen list is
    /// optional: without it, favorites are left out rather than guessed.
    public init(serverID: UUID, installationID: UUID, fleet: FleetStatus, screens: ScreenList?, favoriteIDs: [String]) {
        let rows = Dictionary((screens?.items ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        func summary(_ row: ScreenRow) -> Screen {
            Screen(id: row.id, name: row.name, status: row.status, playback: row.playback.state, needsAttention: !row.attention.isEmpty)
        }
        self.init(
            serverID: serverID,
            installationID: installationID,
            installationName: fleet.installationName,
            generatedAt: fleet.generatedAt,
            totalScreens: fleet.screens.total,
            onlineScreens: fleet.screens.online,
            attentionCount: fleet.attention.total,
            activeIncidents: fleet.incidents?.active,
            criticalIncidents: fleet.incidents.map { $0.bySeverity.additionalProperties["critical", default: 0] },
            activeDeployments: fleet.operations.deployments.filter { !$0.terminal }.count,
            attention: fleet.attention.items.prefix(Self.listLimit).map {
                Screen(id: $0.screenId, name: $0.screenName, status: $0.status,
                       playback: rows[$0.screenId]?.playback.state ?? "unknown", needsAttention: true)
            },
            favorites: favoriteIDs.compactMap { rows[$0] }.prefix(Self.listLimit).map(summary)
        )
    }

    public func freshness(at now: Date) -> Freshness {
        Freshness(age: now.timeIntervalSince(generatedAt))
    }
}

/// How old a value from the Server is. A client never shows a stale value
/// as current: it shows the age, and past `stale` it marks the value.
public enum Freshness: Equatable, Sendable {
    /// At most two minutes old.
    case current
    /// More than two minutes and at most fifteen minutes old.
    case aging
    /// More than fifteen minutes old.
    case stale

    public static let currentLimit: TimeInterval = 120
    public static let agingLimit: TimeInterval = 15 * 60

    public init(age: TimeInterval) {
        if age <= Self.currentLimit {
            self = .current
        } else if age <= Self.agingLimit {
            self = .aging
        } else {
            self = .stale
        }
    }
}
