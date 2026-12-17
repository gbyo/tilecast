import XCTest

/// Screen management against `FixtureOperationsAPI`: commands from the
/// Server's catalog with their parameter forms, the Player settings
/// projection, and default content that asks before it changes a whole
/// Display Group.
///
/// With `TEST_RUNNER_MANAGEMENT_SCREENSHOT_DIR` set, `testCaptureScreens`
/// writes a screenshot of each screen there for visual qualification.
final class NativeScreenManagementUITests: XCTestCase {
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

    @MainActor private func launch(_ scenario: FixtureOperationsAPI.Scenario = .healthy, extraArguments: [String] = []) {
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
        XCTAssertTrue(app.staticTexts["overview.recap"].waitForExistence(timeout: 30))
    }

    @MainActor private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// Opens a screen from the fleet: Cafeteria North is in the Cafeteria
    /// Display Group, which owns its default content.
    @MainActor private func openScreen(_ name: String = "Cafeteria North") {
        element("overview.metric.online").tap()
        let row = app.staticTexts[name]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(element("screen.defaultContent").waitForExistence(timeout: 15), "the screen detail shows its default content")
    }

    @MainActor private func scrollTo(_ id: String) -> XCUIElement {
        let target = element(id)
        for _ in 0..<6 where !(target.exists && target.isHittable) { app.swipeUp(velocity: .slow) }
        return target
    }

    // MARK: Behavior

    /// The Server's catalog decides the menus, and a command with a
    /// parameter sends its bounded value once.
    @MainActor
    func testCatalogCommandWithParameterSendsItsValue() throws {
        launch()
        openScreen()
        let display = element("menu.commands/Display")
        XCTAssertTrue(display.waitForExistence(timeout: 10), "the Server's Display group is a menu")
        display.tap()
        app.buttons["Set Volume"].tap()
        let send = app.buttons["command.send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5), "a command with a parameter opens its form")
        app.sliders.firstMatch.adjust(toNormalizedSliderPosition: 0.8)
        send.tap()
        let deadline = Date.now.addingTimeInterval(10)
        while Date.now < deadline, !operations.writes.contains(where: { $0.path.hasSuffix("/commands") }) { usleep(200_000) }
        let command = try XCTUnwrap(operations.writes.first { $0.path.hasSuffix("/commands") })
        XCTAssertTrue(command.body.contains(#""type":"display_set_volume""#), command.body)
        XCTAssertTrue(command.body.contains(#""volume":"#), command.body)
        XCTAssertEqual(operations.writes.filter { $0.path.hasSuffix("/commands") }.count, 1, "the command is sent once")
    }

    /// A screen whose Display Group owns its content names the group and
    /// its member count, and sends the scope it confirmed.
    @MainActor
    func testDefaultContentConfirmsTheGroupScope() throws {
        launch()
        openScreen()
        scrollTo("screen.defaultContent").tap()
        let lunch = app.buttons["Lunch Menu"].firstMatch
        XCTAssertTrue(lunch.waitForExistence(timeout: 10), "the picker lists the Server's playlists")
        lunch.tap()
        let confirm = app.buttons["Change Default Content"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Cafeteria")).firstMatch.exists,
                      "the confirmation names the Display Group")
        confirm.tap()
        let deadline = Date.now.addingTimeInterval(10)
        while Date.now < deadline, !operations.writes.contains(where: { $0.path.hasSuffix("/playlist-assignment") }) { usleep(200_000) }
        let write = try XCTUnwrap(operations.writes.first { $0.path.hasSuffix("/playlist-assignment") })
        XCTAssertEqual(write.method, "PUT")
        XCTAssertEqual(write.query["expectedScope"], "5f2c1a9be0d34477")
    }

    /// A refused scope asks again instead of applying again.
    @MainActor
    func testChangedScopeAsksAgain() throws {
        launch()
        openScreen()
        operations.refuseScopeOnce = true
        scrollTo("screen.defaultContent").tap()
        let lunch = app.buttons["Lunch Menu"].firstMatch
        XCTAssertTrue(lunch.waitForExistence(timeout: 10))
        lunch.tap()
        app.buttons["Change Default Content"].firstMatch.tap()
        let again = app.buttons["Change Default Content"].firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 10), "the person confirms again after the scope changed")
        XCTAssertEqual(operations.writes.filter { $0.path.hasSuffix("/playlist-assignment") }.count, 1,
                       "the refused change is not sent again on its own")
    }

    /// The settings projection renders controls by kind, says where each
    /// value comes from, and saves the whole document.
    @MainActor
    func testPlayerSettingsRenderTheProjection() throws {
        launch()
        openScreen()
        scrollTo("screen.playerSettings").tap()
        XCTAssertTrue(element("playerSetting.player.website.clear_on_restart").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["From Cafeteria"].exists, "an inherited value names its Display Group")
        XCTAssertTrue(app.staticTexts["This screen's Player doesn't use this setting."].exists)
        XCTAssertTrue(app.switches.firstMatch.exists, "a Boolean setting is a toggle")
        let toggle = app.switches.firstMatch
        let control = toggle.switches.firstMatch
        (control.exists ? control : toggle).tap()
        let save = app.buttons["playerSettings.save"]
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5), "a change enables Save")
        save.tap()
        let deadline = Date.now.addingTimeInterval(10)
        while Date.now < deadline, !operations.writes.contains(where: { $0.path.hasSuffix("/policy") }) { usleep(200_000) }
        let write = try XCTUnwrap(operations.writes.first { $0.path.hasSuffix("/policy") })
        XCTAssertTrue(write.body.contains(#""revision":4"#), write.body)
        XCTAssertTrue(write.body.contains("reliability.playback_stall_seconds"), "the save keeps the other overrides")
    }

    // MARK: Capture

    @MainActor
    func testCaptureScreens() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let directory = environment["MANAGEMENT_SCREENSHOT_DIR"] else {
            throw XCTSkip("Set TEST_RUNNER_MANAGEMENT_SCREENSHOT_DIR to capture screenshots.")
        }
        let prefix = environment["MANAGEMENT_SCREENSHOT_PREFIX"] ?? (isPad ? "ipad" : "iphone")
        var arguments: [String] = []
        if environment["MANAGEMENT_SCREENSHOT_LARGE_TEXT"] == "1" {
            arguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        }
        launch(.healthy, extraArguments: arguments)
        let url = URL(fileURLWithPath: directory)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        func capture(_ name: String) {
            sleep(2)
            try? XCUIScreen.main.screenshot().pngRepresentation.write(to: url.appending(path: "\(prefix)-\(name).png"))
        }

        openScreen()
        capture("detail")
        element("menu.commands/Display").tap()
        capture("display-menu")
        app.buttons["Set Volume"].tap()
        capture("set-volume")
        app.buttons["Cancel"].tap()
        app.swipeUp()
        capture("detail-scrolled")
        scrollTo("screen.defaultContent").tap()
        _ = app.buttons["Lunch Menu"].firstMatch.waitForExistence(timeout: 10)
        capture("default-content")
        app.buttons["Lunch Menu"].firstMatch.tap()
        capture("group-confirmation")
        app.buttons["Cancel"].firstMatch.tap()
        if app.buttons["Cancel"].firstMatch.exists { app.buttons["Cancel"].firstMatch.tap() }
        scrollTo("screen.playerSettings").tap()
        _ = element("playerSetting.player.website.clear_on_restart").waitForExistence(timeout: 10)
        capture("player-settings")
        app.swipeUp()
        capture("player-settings-scrolled")
    }
}
