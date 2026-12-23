import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastOperations

@MainActor
@Suite struct OperationTrackerTests {
    func tracker() -> OperationTracker { OperationTracker(interval: .milliseconds(5), timeout: 2) }

    func waitUntilFinal(_ tracker: OperationTracker, _ id: UUID) async throws -> TrackedOperation {
        for _ in 0..<400 {
            if let operation = tracker.operation(id), operation.phase.isFinal { return operation }
            try await Task.sleep(for: .milliseconds(5))
        }
        return try #require(tracker.operation(id))
    }

    @Test func followsAScreenCommandToTheServersResult() async throws {
        let service = FakeOperationsService()
        let tracker = tracker()
        let id = tracker.sendCommand("reload_playback", screenID: "s-gym", screenName: "Gym Board",
                                     serverID: serverID, installationID: installationID, service: service)
        let key = id.uuidString.lowercased()
        service.details = [
            .success(try decode(ScreenDetail.self, screenDetailJSON(commands: [commandJSON(id: "c1", key: key, state: "delivered")]))),
            .success(try decode(ScreenDetail.self, screenDetailJSON(commands: [commandJSON(id: "c1", key: key, state: "succeeded")]))),
        ]
        let operation = try await waitUntilFinal(tracker, id)
        #expect(operation.phase == .succeeded)
        #expect(operation.members.first?.phase == .succeeded)
    }

    @Test func aSecondTapReturnsTheCommandInProgress() async throws {
        let service = FakeOperationsService()
        service.details = [.success(try decode(ScreenDetail.self, screenDetailJSON()))]
        let tracker = tracker()
        let first = tracker.sendCommand("identify_screen", screenID: "s-gym", screenName: "Gym", serverID: serverID,
                                        installationID: installationID, service: service)
        let second = tracker.sendCommand("identify_screen", screenID: "s-gym", screenName: "Gym", serverID: serverID,
                                         installationID: installationID, service: service)
        #expect(first == second)
        try await Task.sleep(for: .milliseconds(30))
        #expect(service.calls.filter { $0.hasPrefix("command:") }.count == 1)
    }

    @Test func renamedTargetsAndContentDoNotBypassDuplicateCheck() {
        let service = FakeOperationsService()
        let tracker = tracker()
        let first = tracker.sendCommand("identify_screen", screenID: "s-gym", screenName: "Gym", serverID: serverID,
                                        installationID: installationID, service: service)
        let renamed = tracker.sendCommand("identify_screen", screenID: "s-gym", screenName: "New Gym", serverID: serverID,
                                          installationID: installationID, service: service)
        #expect(first == renamed)
        let request = ShowNowRequest(target: .group, targetID: "g-wall", contentType: .playlist, contentID: "p1", durationMinutes: 15)
        let original = tracker.showNow(request, contentName: "Assembly", targetName: "Wall", serverID: serverID,
                                       installationID: installationID, service: service)
        let updated = tracker.showNow(request, contentName: "New Assembly", targetName: "New Wall", serverID: serverID,
                                      installationID: installationID, service: service)
        #expect(original == updated)
        tracker.discard(serverID: serverID)
    }

    @Test func finishedHistoryIsTrimmedWhenOperationsFinish() async throws {
        let service = FakeOperationsService()
        service.commandResult = .failure(.rateLimited)
        let tracker = tracker()
        for index in 0...OperationTracker.historyLimit {
            let id = tracker.sendCommand("sync_now", screenID: "screen-\(index)", screenName: "Screen", serverID: serverID,
                                         installationID: installationID, service: service)
            _ = try await waitUntilFinal(tracker, id)
        }
        #expect(tracker.operations.count == OperationTracker.historyLimit)
        #expect(tracker.operations.allSatisfy { $0.phase.isFinal })
    }

    @Test func aRefusedCommandIsNotRetried() async throws {
        let service = FakeOperationsService()
        service.commandResult = .failure(.rateLimited)
        let tracker = tracker()
        let id = tracker.sendCommand("sync_now", screenID: "s-gym", screenName: "Gym", serverID: serverID,
                                     installationID: installationID, service: service)
        let operation = try await waitUntilFinal(tracker, id)
        #expect(operation.phase == .refused(.rateLimited))
        #expect(service.calls.filter { $0.hasPrefix("command:") }.count == 1)
    }

    @Test func aGroupActionReportsEachMember() async throws {
        let service = FakeOperationsService()
        service.groupOutcome = .success(GroupCommandOutcome(groupID: "g-wall", commandType: "identify_screen", idempotencyKey: "k", members: [
            .init(screenID: "a", name: "A", state: .queued, reason: nil, commandID: "c-a"),
            .init(screenID: "b", name: "B", state: .queued, reason: nil, commandID: "c-b"),
            .init(screenID: "c", name: "C", state: .skipped, reason: "no_active_credential", commandID: nil),
        ]))
        service.groups = [.success(try decode(GroupDetail.self, groupDetailJSON(commands: [
            groupCommandJSON(id: "c-a", screen: "a", state: "succeeded"),
            groupCommandJSON(id: "c-b", screen: "b", state: "failed"),
        ])))]
        let action = try decode(GroupAction.self, #"{"id":"identify","commandType":"identify_screen","available":true,"eligible":2,"total":3,"fingerprint":"f1"}"#)
        let tracker = tracker()
        let id = tracker.sendGroupCommand(action, groupID: "g-wall", groupName: "Lobby wall", serverID: serverID,
                                          installationID: installationID, service: service)
        let operation = try await waitUntilFinal(tracker, id)
        #expect(operation.phase == .partial, "one succeeded, one failed, one was skipped")
        #expect(operation.members.map(\.phase) == [.succeeded, .failed(resultCode: nil), .cancelled])
        #expect(operation.members[2].reason == "no_active_credential")
        #expect(service.calls.contains("groupCommand:g-wall:identify_screen:f1"), "the confirmed fingerprint goes to the Server")
    }

    @Test func discardingAServerDropsItsOperations() async throws {
        let service = FakeOperationsService()
        service.details = [.success(try decode(ScreenDetail.self, screenDetailJSON()))]
        let tracker = tracker()
        tracker.sendCommand("sync_now", screenID: "s-gym", screenName: "Gym", serverID: serverID,
                            installationID: installationID, service: service)
        tracker.discard(serverID: serverID)
        #expect(tracker.operations.isEmpty)
    }

    @Test func showNowIsPlayingOnlyWhenThePlayerReportsIt() async throws {
        let service = FakeOperationsService()
        let selected = #"{"source":"quick_present","contentType":"playlist","contentId":"p1","contentName":"Assembly"}"#
        service.details = [
            .success(try decode(ScreenDetail.self, screenDetailJSON(overrides: [quickPresentJSON(contentID: "p1")]))),
            .success(try decode(ScreenDetail.self, screenDetailJSON(expected: selected, overrides: [quickPresentJSON(contentID: "p1")]))),
            .success(try decode(ScreenDetail.self, screenDetailJSON(
                expected: selected,
                actual: #"{"presentation":{"type":"playlist","id":"p1","name":"Assembly","startedAt":"2026-12-15T20:00:05Z"}}"#,
                overrides: [quickPresentJSON(contentID: "p1")]))),
        ]
        let tracker = tracker()
        let request = ShowNowRequest(target: .screen, targetID: "s-gym", contentType: .playlist, contentID: "p1", durationMinutes: 15)
        let id = tracker.showNow(request, contentName: "Assembly", targetName: "Gym Board", serverID: serverID,
                                 installationID: installationID, service: service)
        #expect(tracker.operation(id)?.phase == .sending, "acceptance is not success")
        let operation = try await waitUntilFinal(tracker, id)
        #expect(operation.phase == .showNow(.playing))
    }

    @Test func aTakeoverHoldsShowNowBack() throws {
        let detail = try decode(ScreenDetail.self, screenDetailJSON(
            expected: #"{"source":"takeover","contentType":"playlist","contentId":"t1","contentName":"Lockdown"}"#,
            overrides: [quickPresentJSON(contentID: "p1")]))
        #expect(ShowNowPhase.evaluate(detail, contentID: "p1") == .blockedByTakeover)
        #expect(ShowNowPhase.evaluate(detail, contentID: "other") == nil)
    }

    @Test func aGroupShowNowCountsTakeoverScreens() throws {
        let group = try decode(GroupDetail.self, groupDetailJSON(overrides: [quickPresentJSON(contentID: "p1")], takeoverScreens: 1))
        #expect(ShowNowPhase.evaluate(group, contentID: "p1") == .groupActive(blocked: 1))
    }
}

@Suite struct FavoritesTests {
    @Test func togglesAndMovesInThePersonsOrder() {
        var favorites = Favorites(installationID: installationID)
        for id in ["a", "b", "c"] { favorites.toggle(screen: id) }
        favorites.move(screens: ["c"], before: "a")
        #expect(favorites.screens == ["c", "a", "b"])
        favorites.move(screens: ["c"], before: nil)
        #expect(favorites.screens == ["a", "b", "c"])
        favorites.toggle(screen: "b")
        #expect(favorites.screens == ["a", "c"])
        favorites.toggle(group: "g")
        #expect(favorites.contains(group: "g"))
    }

    @Test func favoritesOfAnotherInstallationAreIgnored() throws {
        let fleet = try decode(FleetStatus.self, fleetJSON)
        let rows = try screenList([screenRowJSON(id: "s-hall", name: "Hallway", status: "online", playback: "healthy", attention: false)])
        let snapshot = FleetSnapshot(serverID: serverID, installationID: installationID, fleet: fleet, screens: rows,
                                     favorites: Favorites(installationID: UUID(), screens: ["s-hall"]))
        #expect(snapshot.favorites.isEmpty)
    }

    @Test func favoriteGroupsCountTheirVisibleMembers() throws {
        let fleet = try decode(FleetStatus.self, fleetJSON)
        var rows = try screenList([
            screenRowJSON(id: "a", name: "A", status: "online", playback: "healthy", attention: false),
            screenRowJSON(id: "b", name: "B", status: "offline", playback: "offline", attention: true),
        ])
        rows.groups = [try decode(ScreenGroup.self, #"{"id":"g","name":"Wall","displayMode":"mirror","screenIds":["a","b"]}"#)]
        let snapshot = FleetSnapshot(serverID: serverID, installationID: installationID, fleet: fleet, screens: rows,
                                     favorites: Favorites(installationID: installationID, groups: ["g"]))
        #expect(snapshot.favoriteGroups == [.init(id: "g", name: "Wall", total: 2, online: 1, attention: 1)])
    }
}

@Suite struct StudioActivityTests {
    let address = try! ServerAddressPolicy.normalize("signage.example.org").get()

    @Test func buildsTheBrowserAddressOnTheVerifiedOrigin() throws {
        let activity = try #require(StudioActivity(kind: .screen, installationID: installationID, path: "/screens/s-gym", title: "Gym"))
        #expect(activity.webpageURL(on: address)?.absoluteString == "https://signage.example.org/screens/s-gym")
        #expect(activity.userInfo.keys.sorted() == ["installation", "path"], "no credential or operational data")
    }

    @Test(arguments: ["https://evil.example/x", "//evil.example/x", "/login", "/__native/modal/x", "/screens/../login", "", "/a b"])
    func refusesPathsThatLeaveStudio(path: String) {
        #expect(StudioActivity(kind: .studio, installationID: installationID, path: path, title: "") == nil)
    }

    @Test func readsOnlyItsOwnActivityTypes() {
        let info: [AnyHashable: Any] = ["installation": installationID.uuidString, "path": "/groups/g"]
        #expect(StudioActivity(activityType: StudioActivity.Kind.group.activityType, userInfo: info)?.path == "/groups/g")
        #expect(StudioActivity(activityType: "com.example.other", userInfo: info) == nil)
        #expect(StudioActivity(activityType: StudioActivity.Kind.group.activityType, userInfo: ["path": "/groups/g"]) == nil)
    }

    @Test(arguments: ["Tilecast/Info.plist", "Config/TilecastWatch-Info.plist"])
    func everyActivityTypeIsRegistered(plist: String) throws {
        let app = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: app.appending(path: plist))
        let info = try #require(try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        #expect(info["NSUserActivityTypes"] as? [String] == StudioActivity.activityTypes)
    }
}

@Suite struct WatchLinkTests {
    @Test func roundTripsWithItsInstallation() throws {
        for destination: WatchLink.Destination in [.fleet, .screens, .activity, .screen("s-1"), .group("g_2"), .deployment("d3")] {
            let link = WatchLink(destination, installationID: installationID)
            #expect(WatchLink(url: link.url) == link)
        }
    }

    @Test func aLinkToOneObjectNeedsItsInstallation() throws {
        #expect(WatchLink(url: try #require(URL(string: "tilecast-watch://screen/s-1"))) == nil)
        #expect(WatchLink(url: try #require(URL(string: "tilecast-watch://home")))?.destination == .fleet)
        #expect(WatchLink(url: try #require(URL(string: "tilecast-watch://screen/../x?installation=\(installationID)"))) == nil)
        #expect(WatchLink(url: try #require(URL(string: "https://screen/s-1?installation=\(installationID)"))) == nil)
    }
}

@Suite struct FallbackTests {
    func unreachable() -> FakeOperationsService {
        let service = FakeOperationsService()
        service.fleetResult = .failure(.unavailable)
        service.commandResult = .failure(.unavailable)
        return service
    }

    @Test func aReadTriesTheiPhoneWhenTheServerIsUnreachable() async throws {
        let direct = unreachable(), relay = FakeOperationsService()
        relay.fleetResult = .success(try decode(FleetStatus.self, fleetJSON))
        let service = FallbackOperationsService(primary: direct, transport: .direct, fallback: relay)
        _ = try await service.fleet()
        #expect(service.lastSuccess == .iPhone)
    }

    @Test func aMutationIsNeverSentTwice() async {
        let direct = unreachable(), relay = FakeOperationsService()
        let service = FallbackOperationsService(primary: direct, transport: .direct, fallback: relay)
        await #expect(throws: OperationsError.unavailable) {
            _ = try await service.sendCommand(screenID: "s", commandType: "sync_now", idempotencyKey: "k")
        }
        #expect(relay.calls.isEmpty)
        #expect(service.lastSuccess == nil)
    }

    @Test func aRefusalIsAnAnswer() async {
        let direct = FakeOperationsService(), relay = FakeOperationsService()
        direct.fleetResult = .failure(.forbidden)
        let service = FallbackOperationsService(primary: direct, transport: .direct, fallback: relay)
        await #expect(throws: OperationsError.forbidden) { _ = try await service.fleet() }
        #expect(relay.calls.isEmpty)
        #expect(service.lastSuccess == .direct)
    }
}
