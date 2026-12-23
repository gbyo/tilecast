import Foundation
import Testing
@testable import TilecastOperations

let serverID = UUID()
let installationID = UUID()

func screenList(_ rows: [String]) throws -> ScreenList {
    let items = try rows.map { try decode(ScreenRow.self, $0) }
    return ScreenList(generatedAt: .now, items: items, groups: [])
}

@Suite struct FleetSnapshotTests {
    @Test func decodesTheProjectionAndIgnoresFieldsFromANewerServer() throws {
        let fleet = try decode(FleetStatus.self, fleetJSON)
        #expect(fleet.installationName == "Ninety Six High School")
        #expect(fleet.screens.online == 2)
        #expect(fleet.attention.items.map(\.screenId) == ["s-gym", "s-lobby"])
    }

    @Test func summarizesWithTheServersNumbersOnly() throws {
        let fleet = try decode(FleetStatus.self, fleetJSON)
        let rows = try screenList([
            screenRowJSON(id: "s-gym", name: "Gym Board", status: "stale", playback: "offline", attention: true),
            screenRowJSON(id: "s-hall", name: "Hallway", status: "online", playback: "healthy", attention: false),
        ])
        let snapshot = FleetSnapshot(serverID: serverID, installationID: installationID, fleet: fleet, screens: rows,
                                     favorites: Favorites(installationID: installationID, screens: ["s-hall", "s-gone"]))
        #expect(snapshot.totalScreens == 4)
        #expect(snapshot.onlineScreens == 2, "the online count comes from the Server, never from heartbeats")
        #expect(snapshot.attentionCount == 2)
        #expect(snapshot.activeIncidents == 3)
        #expect(snapshot.criticalIncidents == 1)
        #expect(snapshot.activeDeployments == 1)
        #expect(snapshot.attention.map(\.id) == ["s-gym", "s-lobby"])
        #expect(snapshot.attention[0].playback == "offline")
        #expect(snapshot.attention[1].playback == "unknown", "a screen missing from the list is not guessed")
        #expect(snapshot.favorites.map(\.id) == ["s-hall"], "a favorite that is gone is left out")
    }

    @Test func withoutActivityAccessIncidentsAreUnknownNotZero() throws {
        var json = fleetJSON
        json = json.replacingOccurrences(of: #" "incidents":{"active":3,"bySeverity":{"critical":1,"warning":2},"items":[]},"#, with: "")
        let fleet = try decode(FleetStatus.self, json)
        let snapshot = FleetSnapshot(serverID: serverID, installationID: installationID, fleet: fleet, screens: nil,
                                     favorites: Favorites(installationID: installationID, screens: ["s-gym"]))
        #expect(snapshot.activeIncidents == nil)
        #expect(snapshot.criticalIncidents == nil)
        #expect(snapshot.favorites.isEmpty)
    }

    @Test(arguments: [
        (0.0, Freshness.current), (120.0, .current), (121.0, .aging), (900.0, .aging), (901.0, .stale),
    ])
    func freshnessUsesTheScreenStatusThresholds(age: Double, expected: Freshness) {
        #expect(Freshness(age: age) == expected)
    }
}

@Suite struct SnapshotStoreTests {
    func makeStore() -> SnapshotStore {
        SnapshotStore(directory: FileManager.default.temporaryDirectory.appending(path: "tilecast-snapshots-\(UUID().uuidString)"))
    }

    func snapshot(server: UUID, installation: UUID, name: String = "School") -> FleetSnapshot {
        FleetSnapshot(serverID: server, installationID: installation, installationName: name, generatedAt: .now,
                      totalScreens: 3, onlineScreens: 2, attentionCount: 1, activeIncidents: nil, criticalIncidents: nil,
                      activeDeployments: 0, attention: [], favorites: [])
    }

    @Test func roundTripsAndIsolatesInstallations() throws {
        let store = makeStore()
        let a = snapshot(server: UUID(), installation: UUID(), name: "A")
        let b = snapshot(server: UUID(), installation: UUID(), name: "B")
        try store.save(a)
        try store.save(b)
        #expect(store.snapshot(serverID: a.serverID, installationID: a.installationID)?.installationName == "A")
        #expect(store.snapshot(serverID: a.serverID, installationID: b.installationID) == nil, "a changed installation sees nothing")
        #expect(store.all().count == 2)
    }

    @Test func deletesProfilesThatNoLongerExist() throws {
        let store = makeStore()
        let kept = snapshot(server: UUID(), installation: UUID())
        let removed = snapshot(server: UUID(), installation: UUID())
        try store.save(kept)
        try store.save(removed)
        store.delete(except: [kept.serverID])
        #expect(store.all().map(\.serverID) == [kept.serverID])
        store.delete(serverID: kept.serverID)
        #expect(store.all().isEmpty)
    }
}

@Suite struct CommandProgressTests {
    @Test(arguments: [
        ("pending", CommandPhase.queued), ("delivered", .delivered), ("acknowledged", .delivered),
        ("running", .running), ("succeeded", .succeeded), ("expired", .expired), ("cancelled", .cancelled),
        ("something_new", .unconfirmed),
    ])
    func namesEveryServerState(state: String, phase: CommandPhase) {
        #expect(CommandPhase(state: state, resultCode: nil) == phase)
    }

    @Test func aFailureKeepsItsSafeResultCode() {
        #expect(CommandPhase(state: "failed", resultCode: "renderer_unavailable") == .failed(resultCode: "renderer_unavailable"))
        #expect(CommandPhase.failed(resultCode: nil).isFinal)
        #expect(!CommandPhase.queued.isFinal)
    }

    @Test func followsTheCommandUntilThePlayerReports() async throws {
        let service = FakeOperationsService()
        let key = UUID().uuidString.lowercased()
        service.details = try [
            .success(decode(ScreenDetail.self, screenDetailJSON(commands: [commandJSON(id: "c1", key: key, state: "pending")]))),
            .failure(.unavailable),
            .success(decode(ScreenDetail.self, screenDetailJSON(commands: [commandJSON(id: "c1", key: key, state: "running")]))),
            .success(decode(ScreenDetail.self, screenDetailJSON(commands: [commandJSON(id: "c1", key: key, state: "succeeded")]))),
        ]
        let queued = QueuedCommand(id: "c1", idempotencyKey: key, commandType: "reload", sentAt: .now)
        let progress = CommandProgress(service: service, screenID: "s-gym", queued: queued, interval: .milliseconds(1))
        var phases: [CommandPhase] = []
        for await phase in progress.phases() { phases.append(phase) }
        #expect(phases == [.queued, .running, .succeeded], "a read failure does not end tracking, and acceptance is not success")
    }

    @Test func findsACommandByItsKeyWhenTheIDIsUnknown() throws {
        let key = "8a6f4a4e-0c1b-4b8f-9d58-6a5d2d1f3c21"
        let detail = try decode(ScreenDetail.self, screenDetailJSON(commands: [
            commandJSON(id: "other", key: "11111111-1111-4111-8111-111111111111", state: "pending"),
            commandJSON(id: "mine", key: key, state: "failed", resultCode: "busy"),
        ]))
        let queued = QueuedCommand(id: nil, idempotencyKey: key, commandType: "reload", sentAt: .now)
        #expect(CommandProgress.find(queued, in: detail)?.id == "mine")
    }

    @Test func reportsUnconfirmedAfterTheTimeout() async throws {
        let service = FakeOperationsService()
        service.details = try [.success(decode(ScreenDetail.self, screenDetailJSON(commands: [])))]
        let queued = QueuedCommand(id: "c1", idempotencyKey: "k", commandType: "reload", sentAt: .now)
        let progress = CommandProgress(service: service, screenID: "s-gym", queued: queued, timeout: 0, interval: .milliseconds(1))
        var phases: [CommandPhase] = []
        for await phase in progress.phases() { phases.append(phase) }
        #expect(phases == [.queued, .unconfirmed])
    }
}

/// Connects a `RelayedOperationsService` to a `RelayResponder` in memory,
/// as WatchConnectivity does between the Watch and the iPhone.
struct LoopbackChannel: RelayChannel {
    let responder: RelayResponder
    func send(_ request: Data) async throws(OperationsError) -> Data { await responder.respond(to: request) }
}

struct UnreachableChannel: RelayChannel {
    func send(_ request: Data) async throws(OperationsError) -> Data { throw .relayUnreachable }
}

@Suite struct RelayTests {
    @Test func carriesProjectionsAndActionsThroughTheiPhone() async throws {
        let backend = FakeOperationsService()
        backend.fleetResult = .success(try decode(FleetStatus.self, fleetJSON))
        let responder = RelayResponder { server, installation in
            server == serverID && installation == installationID ? backend : nil
        }
        let relayed = RelayedOperationsService(serverID: serverID, installationID: installationID, channel: LoopbackChannel(responder: responder))
        #expect(try await relayed.fleet().installationName == "Ninety Six High School")
        let queued = try await relayed.sendCommand(screenID: "s-gym", commandType: "reload", idempotencyKey: "k1")
        #expect(queued.id == "c1")
        #expect(queued.idempotencyKey == "k1")
        try await relayed.showNow(ShowNowRequest(target: .screen, targetID: "s-gym", contentType: .playlist, contentID: "p1", durationMinutes: 15))
        let image = try await relayed.previewImage(screenID: "s-gym", maxWidth: 320)
        #expect(image.data == Data([0xFF, 0xD8]))
        #expect(backend.calls == ["fleet", "command:s-gym:reload", "showNow:p1:15", "image:s-gym:320"])
    }

    @Test func passesTheServersRefusalThrough() async throws {
        let backend = FakeOperationsService()
        let responder = RelayResponder { _, _ in backend }
        let relayed = RelayedOperationsService(serverID: serverID, installationID: installationID, channel: LoopbackChannel(responder: responder))
        await #expect(throws: OperationsError.notFound) { try await relayed.endQuickPresent(id: "gone") }
        await #expect(throws: OperationsError.forbidden) { try await relayed.activity() }
    }

    @Test func refusesAnotherInstallation() async throws {
        let backend = FakeOperationsService()
        let responder = RelayResponder { server, installation in
            server == serverID && installation == installationID ? backend : nil
        }
        let relayed = RelayedOperationsService(serverID: serverID, installationID: UUID(), channel: LoopbackChannel(responder: responder))
        await #expect(throws: OperationsError.unauthenticated) { try await relayed.fleet() }
        #expect(backend.calls.isEmpty)
    }

    @Test func anUnreachableiPhoneFailsAtOnceAndQueuesNothing() async throws {
        let relayed = RelayedOperationsService(serverID: serverID, installationID: installationID, channel: UnreachableChannel())
        await #expect(throws: OperationsError.relayUnreachable) {
            try await relayed.sendCommand(screenID: "s-gym", commandType: "restart_player", idempotencyKey: "k")
        }
    }

    @Test func answersGarbageWithAFailure() async throws {
        let responder = RelayResponder { _, _ in nil }
        let reply = await responder.respond(to: Data("not json".utf8))
        let response = try OperationsCoding.decoder().decode(RelayResponse.self, from: reply)
        guard case .failed(.unexpectedResponse) = response else {
            Issue.record("expected a failure, got \(response)")
            return
        }
    }
}

@Suite struct WatchSyncTests {
    @Test func contextRoundTripsWithoutCredentials() throws {
        let context = WatchContext(
            servers: [.init(id: serverID, installationID: installationID, name: "School", url: URL(string: "https://signage.example.org")!, signedIn: true)],
            selectedServerID: serverID, favorites: [serverID: Favorites(installationID: installationID, screens: ["s-gym"])], snapshots: []
        )
        let encoded = try context.encoded()
        let data = try #require(encoded[WatchContext.key] as? Data)
        let text = String(decoding: data, as: UTF8.self)
        #expect(!text.contains("tcr_") && !text.contains("tca_"))
        #expect(WatchContext(applicationContext: encoded) == context)
        #expect(WatchContext(applicationContext: ["other": 1]) == nil)
    }

    @Test func messagesAndFavoritesRoundTrip() throws {
        let message = WatchMessage.delegationRequest(serverID: serverID, installationID: installationID, codeChallenge: "abc")
        guard case .delegationRequest(let server, _, let challenge) = try WatchMessage(data: message.encoded()) else {
            Issue.record("wrong case")
            return
        }
        #expect(server == serverID && challenge == "abc")
        let favorites = FavoritesUpdate(serverID: serverID, favorites: Favorites(installationID: installationID, screens: ["a", "b"], groups: ["g"]))
        #expect(FavoritesUpdate(userInfo: try favorites.userInfo()) == favorites)
    }
}

@Suite struct PlayerUpdateProgressTests {
    func progress(status: String = "running", failed: Int = 0, blocked: Int = 0, terminal: Bool) -> PlayerUpdateProgress {
        PlayerUpdateProgress(status: status, targets: 4, completed: 4 - failed - blocked, inProgress: 0, failed: failed,
                             blocked: blocked, cancelled: 0, terminal: terminal, checkedAt: .now)
    }

    @Test func reportsHowTheDeploymentEnded() {
        #expect(progress(terminal: false).outcome == .running)
        #expect(progress(status: "completed", terminal: true).outcome == .completed)
        #expect(progress(status: "completed", failed: 1, terminal: true).outcome == .completedWithFailures)
        #expect(progress(status: "completed", blocked: 1, terminal: true).outcome == .completedWithFailures)
        #expect(progress(status: "cancelled", terminal: true).outcome == .cancelled)
    }

    @Test func takesTheServersCounts() throws {
        let fleet = try decode(FleetStatus.self, fleetJSON)
        let value = PlayerUpdateProgress(fleet.operations.deployments[0], checkedAt: .now)
        #expect((value.targets, value.completed, value.inProgress, value.failed) == (4, 1, 2, 1))
        #expect(value.outcome == .running)
    }
}

@Suite struct SnapshotSelectionTests {
    @Test func prefersTheSelectedServerThenTheNewest() throws {
        let store = SnapshotStore(directory: FileManager.default.temporaryDirectory.appending(path: "tilecast-snapshots-\(UUID().uuidString)"))
        func make(_ name: String, age: TimeInterval) -> FleetSnapshot {
            FleetSnapshot(serverID: UUID(), installationID: UUID(), installationName: name, generatedAt: Date(timeIntervalSinceNow: -age),
                          totalScreens: 1, onlineScreens: 1, attentionCount: 0, activeIncidents: nil, criticalIncidents: nil,
                          activeDeployments: 0, attention: [], favorites: [])
        }
        let old = make("Old", age: 600)
        let new = make("New", age: 10)
        try store.save(old)
        try store.save(new)
        #expect(store.preferred()?.installationName == "New")
        store.selectedServerID = old.serverID
        #expect(store.preferred()?.installationName == "Old")
        store.selectedServerID = nil
        #expect(store.selectedServerID == nil)
    }
}


@Test func largeWatchReplyChunksStayWithinImmediateMessageLimit() throws {
    let image = PreviewImage(data: Data(repeating: 0xFF, count: 500 * 1024), contentType: "image/jpeg", capturedAt: nil)
    let original = try OperationsCoding.encoder().encode(RelayResponse.previewImage(image))
    let reply = try WatchMessage.relayResponse(original).encoded()
    #expect(reply.count > 65_536)
    let id = UUID()
    var received = Data()
    while received.count < original.count {
        let chunk = try #require(WatchReplyChunk(id: id, data: original, offset: received.count))
        let encoded = try WatchMessage.replyChunk(chunk).encoded()
        #expect(encoded.count < 65_536)
        guard case .replyChunk(let decoded) = try WatchMessage(data: encoded) else {
            Issue.record("Expected a reply chunk")
            return
        }
        #expect(decoded.isValid(id: id, offset: received.count, total: original.count))
        #expect(!decoded.isValid(id: UUID(), offset: received.count, total: original.count))
        received.append(decoded.bytes)
    }
    #expect(received == original)
    guard case .previewImage(let decodedImage) = try OperationsCoding.decoder().decode(RelayResponse.self, from: received) else {
        Issue.record("Expected a preview image")
        return
    }
    #expect(decodedImage.data == image.data)
    #expect(WatchReplyChunk(id: id, data: Data(repeating: 0, count: WatchReplyChunk.maximumBytes + 1), offset: 0) == nil)
}
