import Foundation
import TilecastClient

// The read models of the native Overview. Like the operational models,
// these are the generated types of the Server's schemas.
public typealias OperationsOverview = Components.Schemas.OperationsOverview
public typealias OverviewOverride = Components.Schemas.OperationsOverviewOverride
public typealias UpcomingChange = Components.Schemas.OperationsUpcomingChange
public typealias OverviewRecommendation = Components.Schemas.OperationsRecommendation
public typealias FleetRecap = Components.Schemas.OperationsRecap
public typealias ContentHealthReport = Components.Schemas.ContentHealthReport
public typealias UptimeReport = Components.Schemas.UptimeReport
public typealias UptimeBucket = Components.Schemas.UptimeBucket

extension ResourcePresentation {
    /// Studio's Add Screen flow, which pairs a Player.
    public static let addScreen = "add_screen"
}

/// The windows of the Activity uptime report.
public enum UptimeWindow: String, Codable, CaseIterable, Sendable, Identifiable {
    case day = "24h"
    case week = "7d"
    case month = "30d"

    public var id: String { rawValue }

    var query: Operations.GetActivityUptime.Input.Query.WindowPayload {
        switch self {
        case .day: ._24h
        case .week: ._7d
        case .month: ._30d
        }
    }
}

// MARK: - On Air

/// Online screens grouped by the content they are set to show, as Studio's
/// On Air section groups them. `nowPlayingName` is the assigned content;
/// `confirmed` counts the screens whose Player reports healthy playback, so
/// the two are never presented as the same fact.
public struct OnAirSummary: Equatable, Sendable {
    public struct Group: Equatable, Sendable, Identifiable {
        public let contentType: String
        public let contentName: String
        public let screenIDs: [String]
        public let confirmed: Int

        public var id: String { "\(contentType):\(contentName)" }
        public var screens: Int { screenIDs.count }
    }

    public let groups: [Group]
    /// Online screens with nothing assigned.
    public let idle: Int

    public var online: Int { groups.reduce(idle) { $0 + $1.screens } }

    public init(rows: [ScreenRow]) {
        var order: [String] = []
        var members: [String: (type: String, name: String, ids: [String], confirmed: Int)] = [:]
        var idle = 0
        let online = rows.filter { $0.status == "online" }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        for row in online {
            guard let name = row.nowPlayingName, !name.isEmpty else {
                idle += 1
                continue
            }
            let type = row.nowPlayingType ?? ""
            let key = "\(type):\(name)"
            if members[key] == nil {
                order.append(key)
                members[key] = (type, name, [], 0)
            }
            members[key]!.ids.append(row.id)
            if row.playback.state == "healthy" { members[key]!.confirmed += 1 }
        }
        groups = order.compactMap { key in
            members[key].map { Group(contentType: $0.type, contentName: $0.name, screenIDs: $0.ids, confirmed: $0.confirmed) }
        }
        .sorted {
            if $0.screens != $1.screens { return $0.screens > $1.screens }
            return $0.contentName.localizedStandardCompare($1.contentName) == .orderedAscending
        }
        self.idle = idle
    }
}

// MARK: - Player updates

/// What the Player update deployments ask of a person, as Studio's Player
/// Updates section summarizes them: the newest deployment and any that is
/// still moving. An old failure that a later release replaced is history.
public struct UpdatesSummary: Equatable, Sendable {
    public struct Item: Equatable, Sendable, Identifiable {
        public enum State: Equatable, Sendable {
            case pending, updating, completed, completedWithFailures, cancelled
        }

        public let deployment: DeploymentProgress
        public var id: String { deployment.id }

        /// Target screens that have not started.
        public var pending: Int64 {
            max(0, deployment.targets - deployment.completed - deployment.inProgress
                - deployment.failed - deployment.blocked - deployment.cancelled)
        }

        public var state: State {
            let progress = PlayerUpdateProgress(deployment, checkedAt: .distantPast)
            switch progress.outcome {
            case .completed: return .completed
            case .completedWithFailures: return .completedWithFailures
            case .cancelled: return .cancelled
            case .running: return deployment.inProgress > 0 || deployment.completed > 0 ? .updating : .pending
            }
        }
    }

    public let items: [Item]
    public let failed: Int64
    public let blocked: Int64

    public var needsAction: Int64 { failed + blocked }

    public init?(deployments: [DeploymentProgress]) {
        let newestFirst = deployments.sorted { $0.createdAt > $1.createdAt }
        guard let latest = newestFirst.first else { return nil }
        let relevant = newestFirst.filter { $0.id == latest.id || !$0.terminal }
        items = relevant.map(Item.init(deployment:))
        failed = relevant.reduce(0) { $0 + $1.failed }
        blocked = relevant.reduce(0) { $0 + $1.blocked }
    }
}

// MARK: - Availability

/// Fleet availability from the Activity uptime report, in the states the
/// chart keeps apart. A failed read and a missing permission are not here:
/// the store reports those before there is a report.
public struct AvailabilitySummary: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        /// No screen in the caller's access was tracked in the window.
        case noScreens
        /// Screens were tracked, but no Player reported in the window.
        case notMeasured
        /// Measured. `unmeasured` screens reported nothing and are left out.
        case measured(uptime: Double, unmeasured: Int)
    }

    public struct Point: Equatable, Sendable, Identifiable {
        public enum Series: String, CaseIterable, Sendable {
            case up, impaired, down, unknown
        }

        public let start: Date
        public let series: Series
        public let percent: Double
        public var id: String { "\(start.timeIntervalSince1970):\(series.rawValue)" }
    }

    public let window: UptimeWindow
    public let state: State
    /// The change in uptime percentage points from the previous window of
    /// the same length, when both were measured.
    public let change: Double?
    public let bucketSeconds: Int64
    /// One value per series for each bucket. The four add up to 100.
    public let points: [Point]
    public let screensWithDowntime: Int

    public init(report: UptimeReport, window: UptimeWindow) {
        self.window = window
        bucketSeconds = report.bucketSeconds
        screensWithDowntime = report.screensWithDowntime
        if report.screensTracked == 0 && report.screensUnmeasured == 0 {
            state = .noScreens
        } else if let uptime = report.uptimePercent {
            state = .measured(uptime: uptime, unmeasured: report.screensUnmeasured)
        } else {
            state = .notMeasured
        }
        if let current = report.uptimePercent, let previous = report.previousUptimePercent {
            change = current - previous
        } else {
            change = nil
        }
        points = report.buckets.flatMap { bucket in
            [
                Point(start: bucket.start, series: .up, percent: bucket.upPercent),
                Point(start: bucket.start, series: .impaired, percent: bucket.impairedPercent),
                Point(start: bucket.start, series: .down, percent: bucket.downPercent),
                Point(start: bucket.start, series: .unknown, percent: bucket.unknownPercent),
            ]
        }
    }

    /// The bucket with the least uptime, for the chart's audio and text
    /// description.
    public var lowestBucket: (start: Date, up: Double)? {
        points.filter { $0.series == .up }.min { $0.percent < $1.percent }.map { ($0.start, $0.percent) }
    }
}

// MARK: - Content health

/// The content health findings the Overview counts. Each count is the
/// Server's list as read; the client does not decide what is unhealthy.
public struct ContentHealthCounts: Equatable, Sendable {
    public let staleSources: Int
    /// Stale sources whose Players fall back to cached data.
    public let staleUsingCache: Int
    public let expiringAssets: Int
    public let expiringInUse: Int
    public let emptyPlaylists: Int
    /// Empty playlists that a screen is set to show.
    public let emptyPlaylistsInUse: Int
    public let unassignedScreens: Int

    public init(_ report: ContentHealthReport) {
        staleSources = report.staleSources.count
        staleUsingCache = report.staleSources.filter(\.usingCachedData).count
        expiringAssets = report.expiringAssets.count
        expiringInUse = report.expiringAssets.filter(\.inUse).count
        emptyPlaylists = report.emptyPlaylists.count
        emptyPlaylistsInUse = report.emptyPlaylists.filter { $0.screenCount > 0 }.count
        unassignedScreens = report.unassignedScreens.count
    }

    public var isHealthy: Bool {
        staleSources == 0 && expiringAssets == 0 && emptyPlaylists == 0 && unassignedScreens == 0
    }
}
