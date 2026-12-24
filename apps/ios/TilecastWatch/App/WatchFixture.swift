#if DEBUG
import CoreGraphics
import Foundation
import ImageIO
import TilecastClient
import TilecastOperations

/// A Debug-only launch with `-TilecastWatchFixture`: one server and canned
/// Server answers, so the screens can be checked in the simulator without a
/// paired iPhone. Release builds contain none of this. Commands move from
/// queued to succeeded as the Player would report them, and a Show Now
/// moves from accepted to preparing to playing.
///
/// `-TilecastWatchFixtureState <state>` picks another scenario: `empty`
/// (no screens), `unreachable` (the Server cannot be reached), or
/// `takeover` (a Takeover holds Show Now back).
@MainActor
enum WatchFixture {
    nonisolated static let installationID = UUID(uuidString: "7A1F0E5C-2B5D-4D0E-9D1F-2F0B8C3C1A11")!

    static func model() -> WatchModel? {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("-TilecastWatchFixture") else { return nil }
        let state = arguments.firstIndex(of: "-TilecastWatchFixtureState").flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
        let defaults = UserDefaults(suiteName: "fixture")!
        defaults.removePersistentDomain(forName: "fixture")
        let model = WatchModel(phone: PhoneConnection(), credentials: InMemoryCredentialStore(), snapshots: nil, defaults: defaults,
                               operations: OperationTracker(interval: .seconds(2)))
        model.serviceOverride = FixtureService(state: state ?? "")
        let server = WatchContext.Server(id: UUID(uuidString: "6E3B1D9A-4C7E-4F0B-9A55-2D2D7E1C9B10")!, installationID: installationID,
                                         name: "Ninety Six High School", url: URL(string: "https://signage.example.org")!, signedIn: true)
        model.apply(WatchContext(servers: [server], selectedServerID: server.id,
                                 favorites: [server.id: Favorites(installationID: installationID, screens: ["b1", "b2"], groups: ["g1"])],
                                 snapshots: []))
        return model
    }
}

final class FixtureService: OperationsService, @unchecked Sendable {
    private let state: String
    private let lock = NSLock()
    private var sent: [String: (type: String, at: Date)] = [:]
    private var groupSent: (key: String, at: Date)?
    private var shown: (contentID: String, name: String, at: Date)?

    init(state: String) {
        self.state = state
    }

    private func decode<T: Decodable>(_ json: String) throws(OperationsError) -> T {
        do {
            return try OperationsCoding.decoder().decode(T.self, from: Data(json.replacingOccurrences(of: "NOW", with: Self.now).utf8))
        } catch {
            throw .unexpectedResponse
        }
    }

    private func reachable() throws(OperationsError) {
        if state == "unreachable" { throw .unavailable }
    }

    static var now: String { Date.now.formatted(Date.ISO8601FormatStyle()) }
    static func later(_ minutes: Int) -> String { Date.now.addingTimeInterval(Double(minutes) * 60).formatted(Date.ISO8601FormatStyle()) }
    static let permissions = #"{"sendCommands":true,"assignContent":true,"readActivity":true,"manageIncidents":true}"#
    static let installation = WatchFixture.installationID.uuidString.lowercased()

    func fleet() async throws(OperationsError) -> FleetStatus {
        try reachable()
        if state == "empty" {
            return try decode(#"""
            {"generatedAt":"NOW","installationId":"\#(Self.installation)","installationName":"Ninety Six High School","studioPath":"/screens",
             "permissions":\#(Self.permissions),"screens":{"total":0,"online":0,"byStatus":{}},
             "playback":{"measured":0,"online":0,"healthy":0,"impaired":0,"offline":0,"unmeasured":0},
             "attention":{"total":0,"items":[]},"incidents":{"active":0,"bySeverity":{},"items":[]},
             "operations":{"temporaryContent":0,"takeovers":0,"deployments":[]}}
            """#)
        }
        return try decode(#"""
        {"generatedAt":"NOW","installationId":"\#(Self.installation)","installationName":"Ninety Six High School","studioPath":"/screens",
         "permissions":\#(Self.permissions),"screens":{"total":14,"online":12,"byStatus":{"online":11,"recent":1,"offline":2}},
         "playback":{"measured":12,"online":12,"healthy":11,"impaired":1,"offline":2,"unmeasured":0},
         "attention":{"total":2,"items":[
           {"screenId":"a1","screenName":"Gym Scoreboard","location":"Gym","status":"offline","reasons":[{"kind":"status","status":"offline"}]},
           {"screenId":"a2","screenName":"Cafeteria Menu","location":"","status":"online","reasons":[{"kind":"incident","incidentType":"playback_failed","severity":"critical"}]}]},
         "incidents":{"active":2,"bySeverity":{"critical":1,"warning":1},"items":[]},
         "operations":{"temporaryContent":1,"takeovers":\#(state == "takeover" ? 1 : 0),"deployments":[
           {"id":"d1","name":"Player 0.27.0","status":"active","versionName":"0.27.0","versionCode":2700000,"platform":"linux","playerFamily":"edge","createdAt":"NOW","terminal":false,"targets":14,"completed":9,"inProgress":4,"failed":1,"blocked":0,"cancelled":0}]}}
        """#)
    }

    func screens() async throws(OperationsError) -> ScreenList {
        try reachable()
        if state == "empty" { return ScreenList(generatedAt: .now, items: [], groups: []) }
        let rows: [ScreenRow] = try decode(#"""
        [{"id":"a1","name":"Gym Scoreboard","location":"Gym","status":"offline","playback":{"state":"offline"},"attention":[{"kind":"status","status":"offline"}]},
         {"id":"a2","name":"Cafeteria Menu","location":"Cafeteria","status":"online","playback":{"state":"impaired"},"nowPlayingName":"Lunch Specials","attention":[{"kind":"incident","severity":"critical"}]},
         {"id":"b1","name":"Main Lobby","location":"Front office","status":"online","playback":{"state":"healthy"},"nowPlayingName":"Morning Announcements","attention":[]},
         {"id":"b2","name":"Library","location":"Library","status":"recent","playback":{"state":"healthy"},"nowPlayingName":"Book Fair","attention":[]},
         {"id":"b3","name":"Front Hall Left","location":"Front office","status":"online","playback":{"state":"healthy"},"nowPlayingName":"Welcome Loop","attention":[]},
         {"id":"b4","name":"Front Hall Right","location":"Front office","status":"online","playback":{"state":"healthy"},"nowPlayingName":"Welcome Loop","attention":[]}]
        """#)
        let groups: [ScreenGroup] = try decode(#"""
        [{"id":"g1","name":"Front Hall Wall","displayMode":"span","screenIds":["b3","b4","a1"]}]
        """#)
        return ScreenList(generatedAt: .now, items: rows, groups: groups)
    }

    func screen(id: String) async throws(OperationsError) -> ScreenDetail {
        try reachable()
        let commands = lock.withLock { sent }.map { key, value in
            let state = Date.now.timeIntervalSince(value.at) > 4 ? "succeeded" : "delivered"
            return #"{"id":"c-\#(key.prefix(8))","type":"\#(value.type)","state":"\#(state)","createdAt":"NOW","expiresAt":"NOW","idempotencyKey":"\#(key)"}"#
        } + [#"{"id":"c1","type":"sync_now","state":"succeeded","createdAt":"NOW","expiresAt":"NOW","idempotencyKey":"0b8a2e8c-7d7b-4c1e-9c39-1f7f5d1a2b3c"}"#]
        var overrides = [#"{"kind":"quick_present","id":"o1","contentType":"playlist","contentId":"p1","contentName":"Morning Announcements","targetType":"screen","targetId":"b1","targetName":"Main Lobby","startedAt":"NOW","expiresAt":"\#(Self.later(12))","shown":true,"endable":true}"#]
        var expected = #"{"source":"quick_present","contentType":"playlist","contentId":"p1","contentName":"Morning Announcements"}"#
        var actual = #"{"content":{"type":"playlist","id":"p1","name":"Morning Announcements","startedAt":"NOW"}}"#
        if let shown = lock.withLock({ shown }) {
            let age = Date.now.timeIntervalSince(shown.at)
            overrides.insert(#"{"kind":"quick_present","id":"o2","contentType":"playlist","contentId":"\#(shown.contentID)","contentName":"\#(shown.name)","targetType":"screen","targetId":"\#(id)","targetName":"","startedAt":"NOW","expiresAt":"\#(Self.later(15))","shown":\#(state != "takeover"),"endable":true}"#, at: 0)
            if state == "takeover" {
                expected = #"{"source":"takeover","contentType":"playlist","contentId":"t1","contentName":"Shelter in Place"}"#
                actual = #"{"content":{"type":"playlist","id":"t1","name":"Shelter in Place","startedAt":"NOW"}}"#
                overrides.insert(#"{"kind":"takeover","id":"t1","class":"emergency","contentType":"playlist","contentId":"t1","contentName":"Shelter in Place","targetType":"all","targetId":"00000000-0000-0000-0000-000000000000","targetName":"All screens","startedAt":"NOW","shown":true,"endable":false}"#, at: 0)
            } else if age > 3 {
                expected = #"{"source":"quick_present","contentType":"playlist","contentId":"\#(shown.contentID)","contentName":"\#(shown.name)"}"#
                if age > 7 { actual = #"{"content":{"type":"playlist","id":"\#(shown.contentID)","name":"\#(shown.name)","startedAt":"NOW"}}"# }
            }
        }
        return try decode(#"""
        {"generatedAt":"NOW","id":"\#(id)","name":"Main Lobby","location":"Front office","roomName":"","status":"online","enabled":true,
         "studioPath":"/screens/\#(id)","lastContactAt":"NOW","lastHeartbeatAt":"NOW","platform":"linux","playerFamily":"Tilecast Edge","playerVersion":"0.27.0",
         "permissions":\#(Self.permissions),"playback":{"state":"healthy"},
         "actual":\#(actual),"expected":\#(expected),
         "upcoming":[{"start":"NOW","source":"schedule","contentType":"playlist","contentName":"Lunch Specials"}],
         "defaultContent":{"type":"playlist","id":"p2","name":"Welcome Loop"},
         "overrides":[\#(overrides.joined(separator: ","))],
         "preview":{"status":"ready","imageAvailable":true,"capturedAt":"NOW","width":1920,"height":1080,"captureAvailable":true},
         "incidents":[{"id":"i1","incidentType":"playback_failed","severity":"warning","status":"open","title":"A video failed to play","description":"","affectedScreens":1,"openedAt":"NOW","lastSeenAt":"NOW","studioPath":"/activity?tab=incidents"}],
         "actions":[{"id":"identify","commandType":"identify_screen","available":true},{"id":"sync","commandType":"sync_now","available":true},
                    {"id":"reload","commandType":"reload_playback","available":true},{"id":"restart","commandType":"restart_player_process","available":true},
                    {"id":"display_on","commandType":"display_power_on","available":false,"reason":"unsupported_by_display"}],
         "commands":[\#(commands.joined(separator: ","))]}
        """#)
    }

    func group(id: String) async throws(OperationsError) -> GroupDetail {
        try reachable()
        var commands: [String] = []
        if let sent = lock.withLock({ groupSent }) {
            let done = Date.now.timeIntervalSince(sent.at) > 4
            commands = [
                #"{"id":"gc-b3","type":"identify_screen","state":"\#(done ? "succeeded" : "delivered")","createdAt":"NOW","expiresAt":"NOW","idempotencyKey":"k1","screenId":"b3","screenName":"Front Hall Left"}"#,
                #"{"id":"gc-b4","type":"identify_screen","state":"\#(done ? "succeeded" : "queued")","createdAt":"NOW","expiresAt":"NOW","idempotencyKey":"k2","screenId":"b4","screenName":"Front Hall Right"}"#,
            ]
        }
        let overrides = lock.withLock({ shown }).map { shown in
            [#"{"kind":"quick_present","id":"o3","contentType":"playlist","contentId":"\#(shown.contentID)","contentName":"\#(shown.name)","targetType":"group","targetId":"\#(id)","targetName":"Front Hall Wall","startedAt":"NOW","expiresAt":"\#(Self.later(15))","shown":true,"endable":true}"#]
        } ?? []
        return try decode(#"""
        {"generatedAt":"NOW","id":"\#(id)","name":"Front Hall Wall","description":"","displayMode":"span","studioPath":"/groups/\#(id)",
         "permissions":\#(Self.permissions),
         "summary":{"total":3,"online":2,"attention":1,"byStatus":{"online":2,"offline":1},"byPlayback":{"healthy":2,"offline":1},"takeoverScreens":\#(state == "takeover" ? 3 : 0)},
         "defaultContent":{"type":"layout","id":"l2","name":"Front Hall Span"},
         "overrides":[\#(overrides.joined(separator: ","))],
         "screens":[
           {"id":"b3","name":"Front Hall Left","location":"Front office","status":"online","playback":{"state":"healthy"},"nowPlayingName":"Front Hall Span","attention":[]},
           {"id":"b4","name":"Front Hall Right","location":"Front office","status":"online","playback":{"state":"healthy"},"nowPlayingName":"Front Hall Span","attention":[]},
           {"id":"a1","name":"Gym Scoreboard","location":"Gym","status":"offline","playback":{"state":"offline"},"attention":[{"kind":"status","status":"offline"}]}],
         "actions":[
           {"id":"identify","commandType":"identify_screen","available":true,"eligible":2,"total":3,"fingerprint":"f1"},
           {"id":"sync","commandType":"sync_now","available":true,"eligible":2,"total":3,"fingerprint":"f2"},
           {"id":"reload","commandType":"reload_playback","available":true,"eligible":2,"total":3,"fingerprint":"f3"},
           {"id":"display_off","commandType":"display_power_off","available":false,"reason":"no_eligible_screens","eligible":0,"total":3,"fingerprint":"f4"}],
         "commands":[\#(commands.joined(separator: ","))]}
        """#)
    }

    func content(search: String?) async throws(OperationsError) -> [ContentItem] {
        try reachable()
        let items: [ContentItem] = try decode(#"""
        [{"type":"playlist","id":"p1","name":"Morning Announcements","ready":true,"updatedAt":"NOW"},
         {"type":"playlist","id":"p4","name":"Spirit Week","ready":true,"updatedAt":"NOW"},
         {"type":"layout","id":"l1","name":"Emergency Exits Map","ready":true,"updatedAt":"NOW"},
         {"type":"playlist","id":"p3","name":"Empty Draft","ready":false,"updatedAt":"NOW"}]
        """#)
        guard let search, !search.isEmpty else { return items }
        return items.filter { $0.name.localizedStandardContains(search) }
    }

    func activity() async throws(OperationsError) -> ActivityFeed {
        try reachable()
        let items: [ActivityItem] = try decode(#"""
        [{"id":"incident:i1","kind":"incident","occurredAt":"NOW","severity":"critical","screenId":"a2","screenName":"Cafeteria Menu",
          "incident":{"id":"i1","incidentType":"playback_failed","severity":"critical","status":"open","title":"Playback failed on Cafeteria Menu","description":"","affectedScreens":1,"openedAt":"NOW","lastSeenAt":"NOW","studioPath":"/activity?tab=incidents"}},
         {"id":"command:c2","kind":"command","occurredAt":"NOW","severity":"warning","screenId":"a1","screenName":"Gym Scoreboard","commandType":"restart_player_process","commandState":"expired"}]
        """#)
        return ActivityFeed(generatedAt: .now, items: items)
    }

    func deployment(id: String) async throws(OperationsError) -> DeploymentProgress {
        try reachable()
        return try decode(#"""
        {"id":"\#(id)","name":"Player 0.27.0","status":"active","versionName":"0.27.0","versionCode":2700000,"platform":"linux","playerFamily":"edge",
         "createdAt":"NOW","terminal":false,"targets":14,"completed":9,"inProgress":4,"failed":1,"blocked":0,"cancelled":0,
         "studioPath":"/settings/system/updates",
         "screens":[
           {"screenId":"a1","name":"Gym Scoreboard","state":"failed","updatedAt":"NOW","safeError":"The download did not finish."},
           {"screenId":"b1","name":"Main Lobby","state":"installing","updatedAt":"NOW"},
           {"screenId":"b2","name":"Library","state":"succeeded","updatedAt":"NOW"}]}
        """#)
    }

    func renewPreview(screenID: String, forceCapture: Bool) async throws(OperationsError) { try reachable() }
    func previewImage(screenID: String, maxWidth: Int) async throws(OperationsError) -> PreviewImage {
        try reachable()
        return PreviewImage(data: Self.screenshot(width: maxWidth), contentType: "image/png", capturedAt: .now)
    }

    /// A drawn 16:9 sign, so the viewer has something to zoom.
    private static func screenshot(width: Int) -> Data {
        let height = width * 9 / 16
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return Data() }
        let w = CGFloat(width), h = CGFloat(height)
        context.setFillColor(CGColor(srgbRed: 0.07, green: 0.16, blue: 0.38, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: w, height: h))
        context.setFillColor(CGColor(srgbRed: 0.24, green: 0.44, blue: 0.88, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: w, height: h * 0.2))
        // Lines of "text": a heading and three body lines, top-down.
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: w * 0.06, y: h * 0.74, width: w * 0.62, height: h * 0.1))
        context.setFillColor(CGColor(srgbRed: 0.85, green: 0.88, blue: 0.95, alpha: 1))
        for (index, fraction) in [0.84, 0.72, 0.5].enumerated() {
            context.fill(CGRect(x: w * 0.06, y: h * (0.58 - 0.1 * CGFloat(index)), width: w * fraction, height: h * 0.045))
        }
        context.setFillColor(CGColor(srgbRed: 0.98, green: 0.75, blue: 0.2, alpha: 1))
        context.fillEllipse(in: CGRect(x: w * 0.8, y: h * 0.62, width: h * 0.22, height: h * 0.22))
        guard let image = context.makeImage() else { return Data() }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { return Data() }
        CGImageDestinationAddImage(destination, image, nil)
        CGImageDestinationFinalize(destination)
        return data as Data
    }

    func sendCommand(screenID: String, commandType: String, idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        try reachable()
        lock.withLock { sent[idempotencyKey] = (commandType, .now) }
        return QueuedCommand(id: "c-\(idempotencyKey.prefix(8))", idempotencyKey: idempotencyKey, commandType: commandType, sentAt: .now)
    }

    func sendGroupCommand(_ request: GroupCommandRequest) async throws(OperationsError) -> GroupCommandOutcome {
        try reachable()
        lock.withLock { groupSent = (request.idempotencyKey, .now) }
        return GroupCommandOutcome(groupID: request.groupID, commandType: request.commandType, idempotencyKey: request.idempotencyKey, members: [
            .init(screenID: "b3", name: "Front Hall Left", state: .queued, reason: nil, commandID: "gc-b3"),
            .init(screenID: "b4", name: "Front Hall Right", state: .queued, reason: nil, commandID: "gc-b4"),
            .init(screenID: "a1", name: "Gym Scoreboard", state: .skipped, reason: "no_active_credential", commandID: nil),
        ])
    }

    func showNow(_ request: ShowNowRequest) async throws(OperationsError) {
        try reachable()
        let names = ["p1": "Morning Announcements", "p4": "Spirit Week", "l1": "Emergency Exits Map"]
        lock.withLock { shown = (request.contentID, names[request.contentID] ?? "Content", .now) }
    }

    func endQuickPresent(id: String) async throws(OperationsError) {
        try reachable()
        lock.withLock { shown = nil }
    }

    func endTakeover(id: String) async throws(OperationsError) { throw .forbidden }
    func setDefaultContent(_ request: DefaultContentRequest) async throws(OperationsError) { try reachable() }
    func acknowledgeIncident(id: String) async throws(OperationsError) { try reachable() }
}
#endif
