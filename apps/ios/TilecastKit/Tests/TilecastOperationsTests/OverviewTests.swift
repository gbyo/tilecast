import Foundation
import Testing
@testable import TilecastOperations

private let overviewJSON = #"""
{"generatedAt":"2026-12-15T20:00:00Z","accountId":"0f8d7b4e-6a3c-4c2e-9b1d-5e7f8a9b0c1d",
 "overrides":[{"kind":"takeover","id":"5a0d3b8e-1c2f-4e6a-8b9d-0c1e2f3a4b5c","class":"emergency","contentType":"playlist",
   "contentId":"6b1e4c9f-2d3a-4f7b-9c0e-1d2f3a4b5c6d","contentName":"Shelter in place","screens":3,"startedAt":"2026-12-15T19:55:00Z"}],
 "overridesTotal":1,
 "upcoming":{"defaultTimezone":"America/New_York","items":[{"scheduleId":"7c2f5d0a-3e4b-4a8c-8d1f-2e3a4b5c6d7e","scheduleName":"Lunch",
   "kind":"starts","at":"2026-12-15T21:00:00Z","timezone":"America/New_York","contentType":"playlist","contentName":"Lunch loop",
   "targets":[{"type":"screen","id":"8d3a6e1b-4f5c-4b9d-9e2a-3f4b5c6d7e8f","name":"Cafeteria"}],"targetCount":1}]},
 "recommendations":[{"id":"https","studioPath":"/settings/system/network","subject":"https"},
   {"id":"unassigned","studioPath":"/screens","count":2,"subject":"s-a,s-b"}],
 "setup":{"steps":[{"id":"screen","complete":true},{"id":"content","complete":true},{"id":"assign","complete":false},{"id":"playback","complete":false}]},
 "presentations":[{"id":"add_screen","available":true,"path":"/__native/modal/add-screen"}],
 "futureField":1}
"""#

private let uptimeJSON = #"""
{"range":{"from":"2026-12-08T20:00:00Z","to":"2026-12-15T20:00:00Z"},"window":"7d","windowLabel":"Last 7 days","bucketSeconds":86400,
 "screensTracked":4,"screensWithDowntime":1,"screensUnmeasured":1,"trackedSeconds":2419200,"upSeconds":2300000,"impairedSeconds":60000,
 "downSeconds":59200,"uptimePercent":95.07,"previousUptimePercent":97.5,
 "buckets":[{"start":"2026-12-14T00:00:00Z","upPercent":90,"impairedPercent":5,"downPercent":3,"unknownPercent":2,"uptimePercent":92,"screensDown":1},
            {"start":"2026-12-15T00:00:00Z","upPercent":100,"impairedPercent":0,"downPercent":0,"unknownPercent":0,"uptimePercent":100,"screensDown":0}],
 "screens":[]}
"""#

private func row(_ id: String, status: String = "online", playback: String = "healthy", playing: String? = nil, type: String = "playlist") throws -> ScreenRow {
    let nowPlaying = playing.map { #","nowPlayingName":"\#($0)","nowPlayingType":"\#(type)""# } ?? ""
    return try decode(ScreenRow.self, #"{"id":"\#(id)","name":"\#(id)","location":"","status":"\#(status)","playback":{"state":"\#(playback)"},"attention":[]\#(nowPlaying)}"#)
}

private func deployment(_ id: String, created: String, status: String, terminal: Bool, completed: Int = 0, inProgress: Int = 0, failed: Int = 0, blocked: Int = 0) throws -> DeploymentProgress {
    try decode(DeploymentProgress.self, #"""
    {"id":"\#(id)","name":"Player","versionName":"0.27.0","versionCode":2700000,"platform":"linux","playerFamily":"edge",
     "createdAt":"\#(created)","status":"\#(status)","targets":10,"completed":\#(completed),"inProgress":\#(inProgress),
     "failed":\#(failed),"blocked":\#(blocked),"cancelled":0,"terminal":\#(terminal)}
    """#)
}

@Suite struct OverviewProjectionTests {
    @Test func decodesTheOverviewAndIgnoresNewerFields() throws {
        let overview = try decode(OperationsOverview.self, overviewJSON)
        #expect(overview.accountId == "0f8d7b4e-6a3c-4c2e-9b1d-5e7f8a9b0c1d")
        #expect(overview.overrides.first?._class == "emergency")
        #expect(overview.upcoming?.items.first?.contentName == "Lunch loop")
        #expect(overview.recommendations.map(\.id) == ["https", "unassigned"])
        #expect(overview.setup?.steps.map(\.complete) == [true, true, false, false])
        #expect(overview.presentations.first?.id == ResourcePresentation.addScreen)
    }

    @Test func readsTheFleetRecapWhenTheServerSendsIt() throws {
        let withRecap = fleetJSON.replacingOccurrences(
            of: #""futureField":{"ignored":true}"#,
            with: #""recap":{"kind":"someOnline","online":2,"total":4,"attention":{"kind":"atLeast","count":2}}"#)
        let fleet = try decode(FleetStatus.self, withRecap)
        #expect(fleet.recap?.kind == "someOnline")
        #expect(fleet.recap?.attention.kind == "atLeast")
        #expect(try decode(FleetStatus.self, fleetJSON).recap == nil, "an older Server sends no recap")
    }
}

@Suite struct OnAirSummaryTests {
    @Test func groupsOnlineScreensByAssignedContentAndCountsConfirmedPlayback() throws {
        let summary = OnAirSummary(rows: [
            try row("a", playing: "Lunch"),
            try row("b", playback: "impaired", playing: "Lunch"),
            try row("c", playing: "Sports", type: "layout"),
            try row("d"),
            try row("e", status: "offline", playback: "offline", playing: "Lunch"),
            try row("f", status: "recent", playing: "Lunch"),
        ])
        #expect(summary.groups.map(\.contentName) == ["Lunch", "Sports"])
        #expect(summary.groups[0].screens == 2, "only online screens are on air")
        #expect(summary.groups[0].confirmed == 1, "assigned content is not confirmed playback")
        #expect(summary.groups[1].contentType == "layout")
        #expect(summary.idle == 1)
        #expect(summary.online == 4)
    }

    @Test func keepsContentOfTheSameNameAndAnotherTypeApart() throws {
        let summary = OnAirSummary(rows: [try row("a", playing: "Lobby"), try row("b", playing: "Lobby", type: "layout")])
        #expect(summary.groups.count == 2)
    }
}

@Suite struct UpdatesSummaryTests {
    @Test func countsTheNewestAndTheMovingDeploymentsOnly() throws {
        let summary = try #require(UpdatesSummary(deployments: [
            try deployment("old", created: "2026-10-01T00:00:00Z", status: "completed", terminal: true, completed: 8, failed: 2),
            try deployment("moving", created: "2026-12-01T00:00:00Z", status: "active", terminal: false, completed: 3, inProgress: 2, blocked: 1),
            try deployment("new", created: "2026-12-10T00:00:00Z", status: "active", terminal: false),
        ]))
        #expect(summary.items.map(\.id) == ["new", "moving"], "a replaced failure is history")
        #expect(summary.failed == 0)
        #expect(summary.blocked == 1)
        #expect(summary.items[0].state == .pending)
        #expect(summary.items[1].state == .updating)
        #expect(summary.items[1].pending == 4)
    }

    @Test func reportsAFinishedDeploymentWithFailures() throws {
        let summary = try #require(UpdatesSummary(deployments: [
            try deployment("done", created: "2026-12-10T00:00:00Z", status: "completed", terminal: true, completed: 9, failed: 1),
        ]))
        #expect(summary.items.first?.state == .completedWithFailures)
        #expect(summary.needsAction == 1)
        #expect(UpdatesSummary(deployments: []) == nil)
    }
}

@Suite struct AvailabilitySummaryTests {
    @Test func keepsMeasuredPartialAndChange() throws {
        let summary = AvailabilitySummary(report: try decode(UptimeReport.self, uptimeJSON), window: .week)
        #expect(summary.state == .measured(uptime: 95.07, unmeasured: 1))
        #expect(abs((summary.change ?? 0) - -2.43) < 0.001)
        #expect(summary.points.count == 8)
        #expect(summary.lowestBucket?.up == 90)
    }

    @Test func separatesNoScreensFromNotMeasured() throws {
        let none = uptimeJSON
            .replacingOccurrences(of: #""screensTracked":4"#, with: #""screensTracked":0"#)
            .replacingOccurrences(of: #""screensUnmeasured":1"#, with: #""screensUnmeasured":0"#)
            .replacingOccurrences(of: #""uptimePercent":95.07"#, with: #""uptimePercent":null"#)
        #expect(AvailabilitySummary(report: try decode(UptimeReport.self, none), window: .week).state == .noScreens)
        let unmeasured = uptimeJSON
            .replacingOccurrences(of: #""uptimePercent":95.07,"previousUptimePercent":97.5"#, with: #""uptimePercent":null,"previousUptimePercent":97.5"#)
        let summary = AvailabilitySummary(report: try decode(UptimeReport.self, unmeasured), window: .week)
        #expect(summary.state == .notMeasured)
        #expect(summary.change == nil)
    }
}

@Suite struct OverviewPreferencesTests {
    private let installation = UUID()

    @Test func movesHidesAndRestoresTheLayout() {
        var preferences = OverviewPreferences(installationID: installation)
        preferences.move([.availability], before: .attention)
        #expect(preferences.order.first == .availability)
        preferences.move(fromOffsets: IndexSet(integer: 0), toOffset: OverviewSection.allCases.count)
        #expect(preferences.order.last == .availability)
        preferences.setVisible(.onAir, false)
        #expect(!preferences.visibleSections.contains(.onAir))
        preferences.favorites.toggle(screen: "s-1")
        preferences.restoreLayout()
        #expect(preferences.hasDefaultLayout)
        #expect(preferences.favorites.screens == ["s-1"], "restoring the layout keeps favorites")
    }

    @Test func showsADismissedRecommendationAgainWhenItsSubjectChanges() throws {
        let overview = try decode(OperationsOverview.self, overviewJSON)
        var preferences = OverviewPreferences(installationID: installation)
        let unassigned = overview.recommendations[1]
        preferences.dismiss(unassigned)
        #expect(preferences.isDismissed(unassigned))
        var changed = unassigned
        changed.subject = "s-a,s-b,s-c"
        #expect(!preferences.isDismissed(changed))
        preferences.undismiss(id: "unassigned")
        #expect(!preferences.isDismissed(unassigned))
    }

    @Test func decodesASavedOrderFromAnotherVersion() throws {
        let saved = #"{"order":["recommendations","retiredSection","attention","attention"],"hidden":["onAir","retiredSection"],"favorites":{"installationID":"\#(installation.uuidString)","screens":["s-1"],"groups":[]},"dismissed":{"https":"https"},"chartWindow":"30d"}"#
        let preferences = try JSONDecoder().decode(OverviewPreferences.self, from: Data(saved.utf8))
        #expect(preferences.order.count == OverviewSection.allCases.count)
        #expect(Array(preferences.order.prefix(3)) == [.recommendations, .attention, .quickActions])
        #expect(preferences.hidden == [.onAir])
        #expect(preferences.chartWindow == .month)
        #expect(preferences.favorites.screens == ["s-1"])
    }

    @Test func storesEachAccountApart() {
        let suite = "overview-tests-\(UUID().uuidString)"
        let storage = OverviewPreferencesStorage(defaults: { UserDefaults(suiteName: suite)! })
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        var first = storage.load(installationID: installation, accountID: "account-a")
        first.setVisible(.activity, false)
        first.favorites.toggle(screen: "s-1")
        storage.save(first, accountID: "account-a")
        #expect(storage.load(installationID: installation, accountID: "account-a") == first)
        #expect(storage.load(installationID: installation, accountID: "account-b").favorites.screens.isEmpty)
        #expect(storage.load(installationID: UUID(), accountID: "account-a").hidden.isEmpty)
        storage.remove(installationID: installation)
        #expect(storage.load(installationID: installation, accountID: "account-a").favorites.screens.isEmpty)
    }
}
