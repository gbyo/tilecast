import XCTest

/// The native Overview against `FixtureOperationsAPI`: the Server's summary
/// and sections, permission-aware actions, section failures that stay
/// apart, favorites, customization, and dismissed recommendations.
///
/// With `TEST_RUNNER_OVERVIEW_SCREENSHOT_DIR` set, `testCaptureScenarios`
/// writes a screenshot of each scenario there for visual qualification.
final class NativeOverviewUITests: XCTestCase {
    private var operations: FixtureOperationsAPI!
    private var server: FixtureStudioServer!
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        operations = FixtureOperationsAPI()
        server = try FixtureStudioServer(operations: operations)
    }

    override func tearDown() {
        server?.stop()
        super.tearDown()
    }

    @MainActor private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    @MainActor private func launch(_ scenario: FixtureOperationsAPI.Scenario, extraArguments: [String] = []) {
        operations.scenario = scenario
        XCUIDevice.shared.orientation = isPad ? .landscapeLeft : .portrait
        app = XCUIApplication()
        app.launchArguments = ["-TilecastEphemeralServers", "-AppleLanguages", "(en)", "-TilecastFixtureNativeCredential"] + extraArguments
        app.launch()
        let addServer = app.buttons["welcome.addServer"]
        XCTAssertTrue(addServer.waitForExistence(timeout: 10))
        addServer.tap()
        let address = app.textFields["addServer.address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap()
        address.typeText("\(server.address)\n")
        let add = app.buttons["addServer.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        XCTAssertTrue(recap.waitForExistence(timeout: 30), "the native Overview shows the fleet summary")
    }

    @MainActor private var recap: XCUIElement { app.staticTexts["overview.recap"] }

    @MainActor private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// Scrolls the Overview until the element is on screen.
    @MainActor @discardableResult
    private func reveal(_ id: String, timeout: TimeInterval = 10) -> XCUIElement {
        let target = element(id)
        let deadline = Date.now.addingTimeInterval(timeout)
        while Date.now < deadline {
            if target.exists && target.isHittable { return target }
            app.swipeUp(velocity: .slow)
        }
        print("reveal(\(id)) failed:\n\(app.debugDescription)")
        return target
    }

    @MainActor private func pullToRefresh() {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)))
    }

    // MARK: Behavior

    @MainActor
    func testOverviewSummarizesTheFleetWithTheServersWords() throws {
        launch(.healthy)
        XCTAssertEqual(recap.label, "All 10 screens are online and reporting healthy playback.")
        XCTAssertTrue(element("overview.metric.online").exists)
        XCTAssertTrue(element("overview.metric.attention").label.contains("0"))
        for action in ["showNow", "upload", "pair", "openFleet"] {
            XCTAssertTrue(element("overview.quick.\(action)").waitForExistence(timeout: 10), "\(action) is offered")
        }
        XCTAssertTrue(reveal("overview.availability.chart").exists, "the chart draws the Server's buckets")
        XCTAssertTrue(reveal("overview.section.recommendations").exists)
        XCTAssertFalse(operations.seen.contains { $0.hasPrefix("/api/v1/operations/screens/") },
                       "the Overview reads no screen detail until a person acts")
    }

    @MainActor
    func testAttentionCountOpensTheFleetFiltered() throws {
        launch(.attention)
        XCTAssertTrue(recap.label.contains("4 screens need attention"), recap.label)
        element("overview.metric.attention").tap()
        let fleetRow = app.staticTexts["Gym Scoreboard"]
        XCTAssertTrue(fleetRow.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Main Lobby"].exists, "the fleet shows only screens that need attention")
    }

    @MainActor
    func testRestrictedAccountSeesOnlyWhatItMayUse() throws {
        launch(.restricted)
        XCTAssertFalse(element("overview.quick.pair").exists, "a Viewer cannot pair")
        XCTAssertFalse(element("overview.quick.showNow").exists, "a Viewer cannot assign")
        XCTAssertFalse(element("overview.quick.upload").exists, "a Viewer cannot upload")
        XCTAssertFalse(element("overview.section.activity").exists)
        XCTAssertFalse(element("overview.section.contentHealth").exists)
        reveal("overview.section.availability")
        XCTAssertTrue(app.staticTexts["Your account can’t view Activity, which measures availability."].exists)
        XCTAssertFalse(operations.seen.contains("/api/v1/activity/uptime"), "nothing is requested without activity.read")
    }

    @MainActor
    func testFailedSectionsFailAlone() throws {
        launch(.failures)
        XCTAssertTrue(recap.label.contains("need attention"), "the fleet summary still shows")
        XCTAssertTrue(element("overview.section.attention").exists)
        reveal("overview.section.activity")
        XCTAssertTrue(app.buttons["Try Again"].firstMatch.exists, "a failed section offers to read again")
    }

    @MainActor
    func testFirstRunShowsTheChecklist() throws {
        launch(.firstRun)
        XCTAssertEqual(recap.label, "No screens are paired yet.")
        XCTAssertTrue(element("overview.setup").waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Pair"].exists, "the first open step offers its action")
        XCTAssertFalse(element("overview.section.attention").exists, "no fleet sections without screens")
    }

    @MainActor
    func testFavoritesAndCustomization() throws {
        launch(.healthy)
        let customize = app.buttons["overview.customize"]
        XCTAssertTrue(customize.waitForExistence(timeout: 10))
        XCTAssertTrue(customize.isEnabled)
        customize.tap()
        app.buttons["customize.addScreens"].tap()
        app.buttons["favoritePicker.a1000000-0000-4000-8000-000000000001"].tap()
        app.buttons["favoritePicker.a1000000-0000-4000-8000-000000000004"].tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let onAir = app.switches["customize.section.onAir"]
        XCTAssertTrue(onAir.waitForExistence(timeout: 5))
        onAir.switches.firstMatch.exists ? onAir.switches.firstMatch.tap() : onAir.tap()
        app.buttons["customize.done"].tap()

        XCTAssertTrue(reveal("overview.favorite.a1000000-0000-4000-8000-000000000001").exists, "the favorite card appears")
        XCTAssertFalse(element("overview.section.onAir").exists, "a hidden section stays hidden")

        // Removing a favorite from its menu can be undone.
        let card = element("overview.favorite.a1000000-0000-4000-8000-000000000004")
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        card.press(forDuration: 1.2)
        let remove = app.buttons["Remove from Favorites"]
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        remove.tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
    }

    @MainActor
    func testDismissedRecommendationStaysDismissedForTheAccount() throws {
        launch(.healthy)
        let dismiss = reveal("overview.recommendation.groups.dismiss")
        XCTAssertTrue(dismiss.exists)
        dismiss.tap()
        XCTAssertTrue(element("overview.recommendation.groups").waitForNonExistence(timeout: 5))
        pullToRefresh()
        XCTAssertFalse(element("overview.recommendation.groups").exists, "the same subject stays dismissed")
        XCTAssertTrue(element("overview.recommendation.updates").exists, "other recommendations stay")
    }

    // MARK: Visual qualification

    /// Writes one screenshot per scenario. Skipped unless the runner sets
    /// `OVERVIEW_SCREENSHOT_DIR`.
    @MainActor
    func testCaptureScenarios() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let directory = environment["OVERVIEW_SCREENSHOT_DIR"] else {
            throw XCTSkip("Set TEST_RUNNER_OVERVIEW_SCREENSHOT_DIR to capture screenshots.")
        }
        let prefix = environment["OVERVIEW_SCREENSHOT_PREFIX"] ?? (isPad ? "ipad" : "iphone")
        let large = environment["OVERVIEW_SCREENSHOT_LARGE_TEXT"] == "1"
        launch(.healthy, extraArguments: large ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"] : [])
        let url = URL(fileURLWithPath: directory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)

        func capture(_ name: String) {
            sleep(2)
            let data = XCUIScreen.main.screenshot().pngRepresentation
            try? data.write(to: url.appending(path: "\(prefix)-\(name).png"))
        }

        // Favorites first, so the healthy pass shows previews.
        app.buttons["overview.customize"].tap()
        app.buttons["customize.addScreens"].tap()
        for id in ["a1000000-0000-4000-8000-000000000001", "a1000000-0000-4000-8000-000000000002", "a1000000-0000-4000-8000-000000000004"] {
            app.buttons["favoritePicker.\(id)"].tap()
        }
        app.navigationBars.buttons.element(boundBy: 0).tap()
        if !large { capture("customize") }
        app.buttons["customize.done"].tap()
        capture("healthy")
        if large { return }
        app.swipeUp()
        capture("healthy-scrolled")
        app.swipeUp()
        app.swipeUp()
        capture("healthy-end")

        for scenario in [FixtureOperationsAPI.Scenario.attention, .takeover, .failures, .restricted, .firstRun] {
            operations.scenario = scenario
            app.swipeDown(); app.swipeDown(); app.swipeDown()
            pullToRefresh()
            capture(scenario.rawValue)
            app.swipeUp()
            capture("\(scenario.rawValue)-scrolled")
        }
    }
}
