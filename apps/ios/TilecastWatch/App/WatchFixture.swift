#if DEBUG
import Foundation
import TilecastClient
import TilecastOperations

/// A Debug-only launch with `-TilecastWatchFixture`: one server and canned
/// Server answers, so the screens can be checked in the simulator without a
/// paired iPhone. Release builds contain none of this. Commands move from
/// queued to succeeded as the Player would report them.
@MainActor
enum WatchFixture {
    static func model() -> WatchModel? {
        guard ProcessInfo.processInfo.arguments.contains("-TilecastWatchFixture") else { return nil }
        let model = WatchModel(phone: PhoneConnection(), credentials: InMemoryCredentialStore(), snapshots: nil, defaults: UserDefaults(suiteName: "fixture")!)
        model.serviceOverride = FixtureService()
        let server = WatchContext.Server(id: UUID(uuidString: "6E3B1D9A-4C7E-4F0B-9A55-2D2D7E1C9B10")!, installationID: UUID(),
                                         name: "Ninety Six High School", url: URL(string: "https://signage.example.org")!, signedIn: true)
        model.apply(WatchContext(servers: [server], selectedServerID: server.id, favorites: [server.id: ["b1"]], snapshots: []))
        return model
    }
}

final class FixtureService: OperationsService, @unchecked Sendable {
    private let lock = NSLock()
    private var sent: (key: String, at: Date)?

    private func decode<T: Decodable>(_ json: String) throws(OperationsError) -> T {
        do {
            return try OperationsCoding.decoder().decode(T.self, from: Data(json.replacingOccurrences(of: "NOW", with: Self.now).utf8))
        } catch {
            throw .unexpectedResponse
        }
    }

    static var now: String { Date.now.formatted(Date.ISO8601FormatStyle()) }
    static let permissions = #"{"sendCommands":true,"assignContent":true,"readActivity":true,"manageIncidents":true}"#

    func fleet() async throws(OperationsError) -> FleetStatus {
        try decode(#"""
        {"generatedAt":"NOW","installationId":"7a1f0e5c-2b5d-4d0e-9d1f-2f0b8c3c1a11","installationName":"Ninety Six High School",
         "permissions":\#(Self.permissions),"screens":{"total":14,"online":12,"byStatus":{}},
         "playback":{"measured":12,"online":12,"healthy":11,"impaired":1,"offline":2,"unmeasured":0},
         "attention":{"total":2,"items":[
           {"screenId":"a1","screenName":"Gym Scoreboard","location":"Gym","status":"offline","reasons":[{"kind":"status","status":"offline"}]},
           {"screenId":"a2","screenName":"Cafeteria Menu","location":"","status":"online","reasons":[{"kind":"incident","incidentType":"playback_failed","severity":"critical"}]}]},
         "incidents":{"active":2,"bySeverity":{"critical":1,"warning":1},"items":[]},
         "operations":{"temporaryContent":1,"takeovers":0,"deployments":[
           {"id":"d1","name":"Player 0.27.0","status":"running","versionName":"0.27.0","versionCode":2700000,"platform":"linux","playerFamily":"edge","createdAt":"NOW","terminal":false,"targets":14,"completed":9,"inProgress":4,"failed":1,"blocked":0,"cancelled":0}]}}
        """#)
    }

    func screens() async throws(OperationsError) -> ScreenList {
        let rows: [ScreenRow] = try decode(#"""
        [{"id":"a1","name":"Gym Scoreboard","location":"Gym","status":"offline","playback":{"state":"offline"},"attention":[{"kind":"status","status":"offline"}]},
         {"id":"a2","name":"Cafeteria Menu","location":"","status":"online","playback":{"state":"impaired"},"nowPlayingName":"Lunch Specials","attention":[{"kind":"incident","severity":"critical"}]},
         {"id":"b1","name":"Main Lobby","location":"Front office","status":"online","playback":{"state":"healthy"},"nowPlayingName":"Morning Announcements","attention":[]},
         {"id":"b2","name":"Library","location":"","status":"recent","playback":{"state":"healthy"},"nowPlayingName":"Book Fair","attention":[]}]
        """#)
        return ScreenList(generatedAt: .now, items: rows, groups: [])
    }

    func screen(id: String) async throws(OperationsError) -> ScreenDetail {
        let command: String
        if let sent = lock.withLock({ sent }) {
            let state = Date.now.timeIntervalSince(sent.at) > 4 ? "succeeded" : "delivered"
            command = #"{"id":"c9","type":"identify_screen","state":"\#(state)","createdAt":"NOW","expiresAt":"NOW","idempotencyKey":"\#(sent.key)"}"#
        } else {
            command = #"{"id":"c1","type":"sync_now","state":"succeeded","createdAt":"NOW","expiresAt":"NOW","idempotencyKey":"0b8a2e8c-7d7b-4c1e-9c39-1f7f5d1a2b3c"}"#
        }
        return try decode(#"""
        {"generatedAt":"NOW","id":"\#(id)","name":"Main Lobby","location":"Front office","roomName":"","status":"online","enabled":true,
         "lastContactAt":"NOW","lastHeartbeatAt":"NOW","platform":"linux","playerFamily":"Tilecast Edge","playerVersion":"0.27.0",
         "permissions":\#(Self.permissions),"playback":{"state":"healthy"},
         "actual":{"content":{"type":"playlist","id":"p1","name":"Morning Announcements","startedAt":"NOW"}},
         "expected":{"source":"quick_present","contentType":"playlist","contentId":"p1","contentName":"Morning Announcements"},
         "upcoming":[{"start":"NOW","source":"schedule","contentType":"playlist","contentName":"Lunch Specials"}],
         "defaultContent":{"type":"playlist","id":"p2","name":"Welcome Loop"},
         "overrides":[{"kind":"quick_present","id":"o1","contentType":"playlist","contentId":"p1","contentName":"Morning Announcements","targetType":"screen","targetId":"b1","targetName":"Main Lobby","startedAt":"NOW","shown":true,"endable":true}],
         "preview":{"status":"loading","imageAvailable":false},
         "incidents":[{"id":"i1","incidentType":"playback_failed","severity":"warning","status":"open","title":"A video failed to play","description":"","affectedScreens":1,"openedAt":"NOW","lastSeenAt":"NOW"}],
         "actions":[{"id":"identify","commandType":"identify_screen","available":true},{"id":"sync","commandType":"sync_now","available":true},
                    {"id":"reload","commandType":"reload_playback","available":true},{"id":"restart","commandType":"restart_player_process","available":true},
                    {"id":"display_on","commandType":"display_power_on","available":false,"reason":"unsupported_by_display"}],
         "commands":[\#(command)]}
        """#)
    }

    func content(search: String?) async throws(OperationsError) -> [ContentItem] {
        try decode(#"""
        [{"type":"playlist","id":"p1","name":"Morning Announcements","ready":true,"updatedAt":"NOW"},
         {"type":"layout","id":"l1","name":"Emergency Exits Map","ready":true,"updatedAt":"NOW"},
         {"type":"playlist","id":"p3","name":"Empty Draft","ready":false,"updatedAt":"NOW"}]
        """#)
    }

    func activity() async throws(OperationsError) -> ActivityFeed {
        let items: [ActivityItem] = try decode(#"""
        [{"id":"incident:i1","kind":"incident","occurredAt":"NOW","severity":"critical","screenId":"a2","screenName":"Cafeteria Menu",
          "incident":{"id":"i1","incidentType":"playback_failed","severity":"critical","status":"open","title":"Playback failed on Cafeteria Menu","description":"","affectedScreens":1,"openedAt":"NOW","lastSeenAt":"NOW"}},
         {"id":"command:c2","kind":"command","occurredAt":"NOW","severity":"warning","screenId":"a1","screenName":"Gym Scoreboard","commandType":"restart_player_process","commandState":"expired"}]
        """#)
        return ActivityFeed(generatedAt: .now, items: items)
    }

    func deployment(id: String) async throws(OperationsError) -> DeploymentProgress { throw .notFound }
    func renewPreview(screenID: String, forceCapture: Bool) async throws(OperationsError) {}
    func previewImage(screenID: String, maxWidth: Int) async throws(OperationsError) -> PreviewImage { throw .notFound }

    func sendCommand(screenID: String, commandType: String, idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        lock.withLock { sent = (idempotencyKey, .now) }
        return QueuedCommand(id: "c9", idempotencyKey: idempotencyKey, commandType: commandType, sentAt: .now)
    }

    func showNow(_ request: ShowNowRequest) async throws(OperationsError) {}
    func endQuickPresent(id: String) async throws(OperationsError) {}
    func endTakeover(id: String) async throws(OperationsError) {}
    func setDefaultContent(_ request: DefaultContentRequest) async throws(OperationsError) {}
    func acknowledgeIncident(id: String) async throws(OperationsError) {}
}
#endif
