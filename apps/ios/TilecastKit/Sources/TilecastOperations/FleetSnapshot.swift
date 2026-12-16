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

    /// A favorite Display Group's counts, for widgets.
    public struct Group: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var total: Int
        public var online: Int
        public var attention: Int

        public init(id: String, name: String, total: Int, online: Int, attention: Int) {
            self.id = id
            self.name = name
            self.total = total
            self.online = online
            self.attention = attention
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
    /// The favorite Display Groups, in the person's order. Nil in a summary
    /// written before groups existed.
    public var favoriteGroups: [Group]?
    /// Every screen the account can reach, attention first, up to
    /// `directoryLimit`, so a widget can show a screen the person chose.
    /// Names and computed status only. Nil in an older summary.
    public var directory: [Screen]?
    /// Every Display Group, up to `directoryLimit`. Nil in an older summary.
    public var groups: [Group]?

    public init(
        serverID: UUID, installationID: UUID, installationName: String, generatedAt: Date,
        totalScreens: Int, onlineScreens: Int, attentionCount: Int, activeIncidents: Int?,
        criticalIncidents: Int?, activeDeployments: Int, attention: [Screen], favorites: [Screen],
        favoriteGroups: [Group]? = nil, directory: [Screen]? = nil, groups: [Group]? = nil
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
        self.favoriteGroups = favoriteGroups
        self.directory = directory
        self.groups = groups
    }

    /// The most items that a snapshot keeps in each list.
    public static let listLimit = 5
    /// The most screens and groups that the directory keeps.
    public static let directoryLimit = 100

    /// A screen of this summary by ID, from any of its lists.
    public func screen(id: String) -> Screen? {
        favorites.first { $0.id == id } ?? attention.first { $0.id == id } ?? directory?.first { $0.id == id }
    }

    public func group(id: String) -> Group? {
        favoriteGroups?.first { $0.id == id } ?? groups?.first { $0.id == id }
    }

    /// Builds the summary from the Server's projections. The screen list is
    /// optional: without it, favorites are left out rather than guessed.
    /// Favorites made for another installation are ignored.
    public init(serverID: UUID, installationID: UUID, fleet: FleetStatus, screens: ScreenList?, favorites: Favorites?) {
        let favorites = favorites?.installationID == installationID ? favorites : nil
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
            favorites: (favorites?.screens ?? []).compactMap { rows[$0] }.prefix(Self.listLimit).map(summary),
            favoriteGroups: screens.map { list in
                let groups = Dictionary(list.groups.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                return (favorites?.groups ?? []).compactMap { groups[$0] }.prefix(Self.listLimit).map { Self.group($0, rows: rows) }
            },
            directory: screens.map { list in
                let ordered = list.items.filter { !$0.attention.isEmpty } + list.items.filter { $0.attention.isEmpty }
                return ordered.prefix(Self.directoryLimit).map(summary)
            },
            groups: screens.map { list in list.groups.prefix(Self.directoryLimit).map { Self.group($0, rows: rows) } }
        )
    }

    private static func group(_ group: ScreenGroup, rows: [String: ScreenRow]) -> Group {
        let members = group.screenIds.compactMap { rows[$0] }
        return Group(id: group.id, name: group.name, total: members.count,
                     online: members.filter { $0.status == "online" || $0.status == "recent" }.count,
                     attention: members.filter { !$0.attention.isEmpty }.count)
    }

    /// The summary with the person's new favorites, from the screens and
    /// groups it already holds. Used when a favorite changes while the
    /// Server cannot be reached.
    public func with(favorites: Favorites) -> FleetSnapshot {
        guard favorites.installationID == installationID else { return self }
        var copy = self
        copy.favorites = favorites.screens.compactMap { screen(id: $0) }.prefix(Self.listLimit).map { $0 }
        if let known = groups ?? favoriteGroups {
            copy.favoriteGroups = favorites.groups.compactMap { id in known.first { $0.id == id } }.prefix(Self.listLimit).map { $0 }
        }
        return copy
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
