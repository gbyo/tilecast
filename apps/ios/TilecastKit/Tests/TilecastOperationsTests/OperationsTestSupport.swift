import Foundation
@testable import TilecastOperations

/// Decodes a projection the way the client receives it from the Server.
func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try OperationsCoding.decoder().decode(T.self, from: Data(json.utf8))
}

let permissionsJSON = #"{"sendCommands":true,"assignContent":false,"readActivity":true,"manageIncidents":true}"#

let fleetJSON = #"""
{"generatedAt":"2026-12-15T20:00:00.123456789Z","installationId":"7a1f0e5c-2b5d-4d0e-9d1f-2f0b8c3c1a11","installationName":"Ninety Six High School",
 "permissions":\#(permissionsJSON),
 "screens":{"total":4,"online":2,"byStatus":{"online":2,"offline":1,"stale":1}},
 "playback":{"measured":3,"online":2,"healthy":1,"impaired":1,"offline":1,"unmeasured":1},
 "attention":{"total":2,"items":[
   {"screenId":"s-gym","screenName":"Gym Board","location":"","status":"stale","reasons":[{"kind":"status","status":"stale"}]},
   {"screenId":"s-lobby","screenName":"Lobby","location":"","status":"online","reasons":[{"kind":"incident","incidentType":"playback_failed","severity":"critical"}]}]},
 "incidents":{"active":3,"bySeverity":{"critical":1,"warning":2},"items":[]},
 "operations":{"deployments":[
   {"id":"d1","name":"Player 0.27","versionName":"0.27.0","versionCode":2700000,"platform":"linux","playerFamily":"edge","createdAt":"2026-12-15T19:00:00Z","status":"running","targets":4,"completed":1,"inProgress":2,"failed":1,"blocked":0,"cancelled":0,"terminal":false},
   {"id":"d0","name":"Player 0.26","versionName":"0.27.0","versionCode":2700000,"platform":"linux","playerFamily":"edge","createdAt":"2026-12-15T19:00:00Z","status":"completed","targets":4,"completed":4,"inProgress":0,"failed":0,"blocked":0,"cancelled":0,"terminal":true}],
   "temporaryContent":1,"takeovers":0},
 "futureField":{"ignored":true}}
"""#

func screenRowJSON(id: String, name: String, status: String, playback: String, attention: Bool) -> String {
    let reasons = attention ? #"[{"kind":"status","status":"\#(status)"}]"# : "[]"
    return #"{"id":"\#(id)","name":"\#(name)","location":"","status":"\#(status)","playback":{"state":"\#(playback)"},"attention":\#(reasons)}"#
}

func commandJSON(id: String, key: String, state: String, resultCode: String? = nil) -> String {
    let result = resultCode.map { #","resultCode":"\#($0)""# } ?? ""
    return #"{"id":"\#(id)","type":"reload","state":"\#(state)","createdAt":"2026-12-15T20:00:00Z","expiresAt":"2026-12-15T20:10:00Z","idempotencyKey":"\#(key)"\#(result)}"#
}

func screenDetailJSON(commands: [String] = [], expected: String = #"{"source":"none"}"#, actual: String = "{}", overrides: [String] = [], preview: String? = nil) -> String {
    let previewField = preview.map { #","preview":\#($0)"# } ?? ""
    return #"""
    {"generatedAt":"2026-12-15T20:00:00Z","id":"s-gym","name":"Gym Board","location":"","roomName":"","status":"online","enabled":true,
     "platform":"edge","playerVersion":"0.27.0","permissions":\#(permissionsJSON),"playback":{"state":"healthy"},
     "actual":\#(actual),"expected":\#(expected),"overrides":[\#(overrides.joined(separator: ","))],"upcoming":[],"incidents":[],"attention":[],
     "commands":[\#(commands.joined(separator: ","))],"actions":[]\#(previewField)}
    """#
}

/// A Server that answers from values the test sets. Every call is recorded.
final class FakeOperationsService: OperationsService, @unchecked Sendable {
    private let lock = NSLock()
    var fleetResult: Result<FleetStatus, OperationsError> = .failure(.unavailable)
    var screensResult: Result<ScreenList, OperationsError> = .failure(.unavailable)
    /// Answers to successive screen detail reads; the last one repeats.
    var details: [Result<ScreenDetail, OperationsError>] = []
    private var detailReads = 0
    private(set) var calls: [String] = []

    private func record(_ call: String) { lock.withLock { calls.append(call) } }
    func hasCall(_ call: String) -> Bool { lock.withLock { calls.contains(call) } }

    func fleet() async throws(OperationsError) -> FleetStatus { record("fleet"); return try fleetResult.get() }
    func screens() async throws(OperationsError) -> ScreenList { record("screens"); return try screensResult.get() }
    func screen(id: String) async throws(OperationsError) -> ScreenDetail {
        record("screen:\(id)")
        let index = lock.withLock { () -> Int in defer { detailReads += 1 }; return min(detailReads, details.count - 1) }
        return try details[index].get()
    }
    /// Preview metadata polls are deliberately independent of full detail reads.
    var previewStates: [Result<ScreenPreview, OperationsError>] = []
    private var previewReads = 0
    func previewState(screenID: String) async throws(OperationsError) -> ScreenPreview {
        record("preview:\(screenID)")
        let index = lock.withLock { () -> Int in
            defer { previewReads += 1 }
            return min(previewReads, previewStates.count - 1)
        }
        guard index >= 0 else { throw .unavailable }
        return try previewStates[index].get()
    }

    /// Answers to successive group reads; the last one repeats.
    var groups: [Result<GroupDetail, OperationsError>] = []
    private var groupReads = 0
    var groupOutcome: Result<GroupCommandOutcome, OperationsError> = .failure(.unavailable)
    var showNowResult: Result<Void, OperationsError> = .success(())
    var commandResult: Result<Void, OperationsError> = .success(())

    func group(id: String) async throws(OperationsError) -> GroupDetail {
        record("group:\(id)")
        let index = lock.withLock { () -> Int in defer { groupReads += 1 }; return min(groupReads, groups.count - 1) }
        guard index >= 0 else { throw .unavailable }
        return try groups[index].get()
    }
    func sendGroupCommand(_ request: GroupCommandRequest) async throws(OperationsError) -> GroupCommandOutcome {
        record("groupCommand:\(request.groupID):\(request.commandType):\(request.fingerprint)")
        return try groupOutcome.get()
    }
    func content(search: String?) async throws(OperationsError) -> [ContentItem] { record("content:\(search ?? "")"); return [] }
    func activity() async throws(OperationsError) -> ActivityFeed { record("activity"); throw .forbidden }
    func deployment(id: String) async throws(OperationsError) -> DeploymentProgress { record("deployment:\(id)"); throw .notFound }
    func renewPreview(screenID: String, forceCapture: Bool) async throws(OperationsError) {
        record("renew:\(screenID):\(forceCapture)")
        try renewResult.get()
    }
    /// Answers to successive image reads; the last one repeats. Empty
    /// answers a two-byte JPEG.
    var images: [Result<PreviewImage, OperationsError>] = []
    private var imageReads = 0
    var beforeImageRead: (@Sendable () async -> Void)?
    var renewResult: Result<Void, OperationsError> = .success(())
    func previewImage(screenID: String, maxWidth: Int) async throws(OperationsError) -> PreviewImage {
        record("image:\(screenID):\(maxWidth)")
        await beforeImageRead?()
        let index = lock.withLock { () -> Int in defer { imageReads += 1 }; return min(imageReads, images.count - 1) }
        guard index >= 0 else { return PreviewImage(data: Data([0xFF, 0xD8]), contentType: "image/jpeg", capturedAt: nil) }
        return try images[index].get()
    }
    func sendCommand(screenID: String, commandType: String, idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        record("command:\(screenID):\(commandType)")
        try commandResult.get()
        return QueuedCommand(id: "c1", idempotencyKey: idempotencyKey, commandType: commandType, sentAt: .now)
    }
    func showNow(_ request: ShowNowRequest) async throws(OperationsError) {
        record("showNow:\(request.contentID):\(request.durationMinutes)")
        try showNowResult.get()
    }
    func endQuickPresent(id: String) async throws(OperationsError) { record("endQuickPresent:\(id)"); throw .notFound }
    func endTakeover(id: String) async throws(OperationsError) { record("endTakeover:\(id)") }
    func setDefaultContent(_ request: DefaultContentRequest) async throws(OperationsError) { record("default:\(request.contentID)") }
    func acknowledgeIncident(id: String) async throws(OperationsError) { record("ack:\(id)") }
}

func groupDetailJSON(commands: [String] = [], overrides: [String] = [], takeoverScreens: Int = 0) -> String {
    #"""
    {"generatedAt":"2026-12-15T20:00:00Z","id":"g-wall","name":"Lobby wall","description":"","displayMode":"mirror","studioPath":"/groups/g-wall",
     "permissions":\#(permissionsJSON),
     "summary":{"total":2,"online":1,"attention":1,"byStatus":{"online":1,"offline":1},"byPlayback":{"healthy":1},"takeoverScreens":\#(takeoverScreens)},
     "overrides":[\#(overrides.joined(separator: ","))],"screens":[],"actions":[],
     "commands":[\#(commands.joined(separator: ","))]}
    """#
}

func groupCommandJSON(id: String, screen: String, state: String) -> String {
    #"{"screenId":"\#(screen)","screenName":"\#(screen)","id":"\#(id)","type":"identify_screen","state":"\#(state)","createdAt":"2026-12-15T20:00:00Z","expiresAt":"2026-12-15T20:10:00Z","idempotencyKey":"k-\#(id)"}"#
}

func quickPresentJSON(contentID: String) -> String {
    #"{"kind":"quick_present","id":"qp1","contentType":"playlist","contentId":"\#(contentID)","contentName":"Assembly","targetType":"screen","targetId":"s-gym","targetName":"Gym Board","startedAt":"2026-12-15T20:00:00Z","shown":true,"endable":true}"#
}
