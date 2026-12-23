import XCTest

/// Native presentations against `FixtureStudioServer`. The fixture's
/// presentation route, title, and toolbar are made up, so these tests also
/// show that the sheet renders whatever descriptor Studio sends.
final class NativePresentationUITests: XCTestCase {
    private var server: FixtureStudioServer!
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        server = try FixtureStudioServer()
    }

    override func tearDown() {
        server?.stop()
        super.tearDown()
    }

    @MainActor private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    /// Launches with no servers, then adds the fixture through the app's
    /// own add-server flow.
    @MainActor private func launchWithFixtureServer(extraArguments: [String] = []) {
        XCUIDevice.shared.orientation = isPad ? .landscapeLeft : .portrait
        app = XCUIApplication()
        app.launchArguments = ["-TilecastEphemeralServers", "-AppleLanguages", "(en)"] + extraArguments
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
        XCTAssertTrue(webText("Overview page").waitForExistence(timeout: 20))
    }

    @MainActor private func webText(_ label: String) -> XCUIElement {
        app.webViews.staticTexts[label]
    }

    @MainActor private func webTextStarting(_ prefix: String) -> XCUIElement {
        app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    /// The native title of the sheet, in its navigation bar.
    @MainActor private var sheetTitle: XCUIElement {
        app.navigationBars.staticTexts["Fixture Sheet"]
    }

    @MainActor private func openSheet() {
        let open = app.webViews.buttons["Open fixture sheet"]
        XCTAssertTrue(open.waitForExistence(timeout: 10))
        open.tap()
        XCTAssertTrue(sheetTitle.waitForExistence(timeout: 20), "SwiftUI shows Studio's title")
        XCTAssertTrue(webText("Opened natively").exists, "Studio did not also open its own dialog")
    }

    @MainActor
    func testPresentationOpensNativelyAndIsReused() throws {
        launchWithFixtureServer()
        openSheet()
        XCTAssertTrue(webText("Showing fixture/sheet, time 1").waitForExistence(timeout: 20), "React content inside the sheet")
        let document = webTextStarting("Presentation document ").label

        // Toolbar items come from the header snapshot. The icon token is
        // unknown to the app, so it shows the generic icon.
        let ping = app.buttons["presentation.action.ping"]
        XCTAssertTrue(ping.waitForExistence(timeout: 10))
        XCTAssertEqual(ping.label, "Ping", "VoiceOver reads Studio's label")
        ping.tap()
        XCTAssertTrue(webText("Action ping").waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["presentation.menu"].label, "Fixture menu")

        let close = app.buttons["presentation.close"]
        XCTAssertTrue(close.exists)
        close.tap()
        XCTAssertTrue(sheetTitle.waitForNonExistence(timeout: 10))
        XCTAssertTrue(webText("Overview page").exists, "the main Studio page is intact")
        XCTAssertTrue(webText("Ended 1").waitForExistence(timeout: 10), "the main page is told the presentation ended")

        openSheet()
        XCTAssertTrue(webText("Showing fixture/sheet, time 2").waitForExistence(timeout: 20))
        XCTAssertEqual(webTextStarting("Presentation document ").label, document, "the booted presentation page is reused")
        XCTAssertFalse(webText("Action ping").exists, "nothing from the last presentation")

        app.webViews.buttons["Close from page"].tap()
        XCTAssertTrue(sheetTitle.waitForNonExistence(timeout: 10), "a presentation can dismiss itself")
        XCTAssertTrue(webText("Ended 2").waitForExistence(timeout: 10), "every ending is reported, however it happens")
    }

    @MainActor
    func testNavigatingOutDismissesAndMovesTheMainStudio() throws {
        launchWithFixtureServer()
        let mainDocument = webTextStarting("Document ").label
        openSheet()
        let leave = app.webViews.buttons["Go to Layouts"]
        XCTAssertTrue(leave.waitForExistence(timeout: 20))
        leave.tap()
        XCTAssertTrue(sheetTitle.waitForNonExistence(timeout: 10))
        XCTAssertTrue(webText("Layouts page").waitForExistence(timeout: 10), "Studio's router navigated")
        XCTAssertEqual(webTextStarting("Document ").label, mainDocument, "the main page was not reloaded")
        if isPad {
            // iPad starts with a content-first tab bar. Reveal the system
            // sidebar when needed; a permanent sidebar is not required.
            let sidebar = NativeSidebar(app: app)
            sidebar.show()
            let layouts = sidebar.destination("Layouts")
            XCTAssertTrue(layouts.wait(for: \.isHittable, toEqual: true, timeout: 10))
            XCTAssertTrue(layouts.isSelected, "native selection follows navigation/state")
        } else {
            XCTAssertTrue(app.tabBars.buttons["More"].isSelected, "native selection follows navigation/state")
        }
    }

    @MainActor
    func testADrillInPageGetsANativeBackBar() throws {
        launchWithFixtureServer()
        let document = webTextStarting("Document ").label
        XCTAssertFalse(app.buttons["native.back"].exists, "a top-level page has no bar")
        app.webViews.buttons["Open screen detail"].tap()
        XCTAssertTrue(webText("Screen detail page").waitForExistence(timeout: 10))
        let back = app.buttons["native.back"]
        XCTAssertTrue(back.waitForExistence(timeout: 10), "SwiftUI shows Studio's back button")
        XCTAssertEqual(back.label, "Fleet", "named for the page it leads to")
        // UIKit may expose the title as the navigation bar's label rather
        // than a separate static text in the adaptive iPad navigation bar.
        let title = app.navigationBars.matching(identifier: "Lobby north").firstMatch
        let titleText = app.navigationBars.staticTexts["Lobby north"]
        XCTAssertTrue(title.exists || titleText.waitForExistence(timeout: 5)
                      || title.waitForExistence(timeout: 5), "Studio's title")
        XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 10), "the back button receives touches above Studio")
        back.tap()
        XCTAssertTrue(webText("Fleet page").waitForExistence(timeout: 10), "Studio's router went back")
        XCTAssertEqual(webTextStarting("Document ").label, document, "back navigation preserves the Studio document")
        XCTAssertTrue(back.waitForNonExistence(timeout: 10), "the bar goes away with the drill-in")
    }

    /// Opens the fixture's result picker and waits for its native header.
    @MainActor private func openChooser() {
        let choose = app.webViews.buttons["Choose a fixture"]
        XCTAssertTrue(choose.waitForExistence(timeout: 10))
        choose.tap()
        XCTAssertTrue(app.navigationBars.staticTexts["Choose Fixture"].waitForExistence(timeout: 20))
        XCTAssertTrue(webText("Choosing").waitForExistence(timeout: 10), "Studio did not also open its own picker")
        XCTAssertTrue(webText("Options Alpha, Beta").waitForExistence(timeout: 20), "the input reaches the sheet's page")
    }

    @MainActor
    func testAResultPickerReturnsItsChoiceToTheMainPage() throws {
        launchWithFixtureServer()
        openChooser()
        let primary = app.buttons["presentation.action.choose"]
        XCTAssertTrue(primary.waitForExistence(timeout: 10))
        XCTAssertEqual(primary.label, "Choose", "the primary action is a text button")
        primary.tap()
        XCTAssertTrue(app.navigationBars.staticTexts["Choose Fixture"].waitForNonExistence(timeout: 10), "completing ends the sheet")
        XCTAssertTrue(webText("Result completed Beta").waitForExistence(timeout: 10), "the opener gets the typed result once")
        XCTAssertTrue(webText("Ended 1").exists, "and exactly one ending")
    }

    @MainActor
    func testCancelOnANonDismissibleResultPickerAsksThePage() throws {
        launchWithFixtureServer()
        openChooser()
        let cancel = app.buttons["presentation.cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        XCTAssertTrue(webText("Action cancel").waitForExistence(timeout: 10), "Studio decides, so it can confirm discarding")
        XCTAssertTrue(app.navigationBars.staticTexts["Choose Fixture"].exists, "the sheet stays until Studio closes it")
        XCTAssertFalse(webText("Result cancelled").exists)

        app.webViews.buttons["Close from page"].tap()
        XCTAssertTrue(app.navigationBars.staticTexts["Choose Fixture"].waitForNonExistence(timeout: 10))
        XCTAssertTrue(webText("Result cancelled").waitForExistence(timeout: 10), "a cancelled picker returns no value")
    }

    @MainActor
    func testStudioConfirmationsAreNativeAlerts() throws {
        launchWithFixtureServer()
        app.webViews.buttons["Delete fixture"].tap()
        let alert = app.alerts["Delete this fixture?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "SwiftUI shows Studio's alert, not a web dialog")
        XCTAssertTrue(alert.staticTexts["This cannot be undone."].exists)
        XCTAssertTrue(alert.buttons["Cancel"].exists)
        alert.buttons["Delete"].tap()
        XCTAssertTrue(alert.waitForNonExistence(timeout: 10))
        XCTAssertTrue(webText("Chose confirm").waitForExistence(timeout: 10), "Studio hears which button")
    }

    @MainActor
    func testACompactSheetGrowsWhenItsPageAsksForFullHeight() throws {
        launchWithFixtureServer()
        openSheet()
        let grow = app.webViews.buttons["Grow sheet"]
        XCTAssertTrue(grow.waitForExistence(timeout: 20))
        grow.tap()
        XCTAssertTrue(webText("Grew").waitForExistence(timeout: 10), "the app survived the resize")
        XCTAssertTrue(sheetTitle.exists, "the sheet is still up")
        app.buttons["presentation.close"].tap()
        XCTAssertTrue(sheetTitle.waitForNonExistence(timeout: 10))
    }

    @MainActor
    func testDraggingACompactSheetToFullHeightKeepsTheApp() throws {
        launchWithFixtureServer()
        openSheet()
        XCTAssertTrue(webText("Showing fixture/sheet, time 1").waitForExistence(timeout: 20))
        let grabber = app.otherElements["Sheet Grabber"].firstMatch
        let handle = grabber.exists ? grabber : sheetTitle
        handle.swipeUp(velocity: .fast)
        XCTAssertTrue(sheetTitle.waitForExistence(timeout: 10), "the app survived the drag")
        XCTAssertTrue(webText("Showing fixture/sheet, time 1").exists)
    }

    @MainActor
    func testAnAlertFromASheetShowsOverTheSheet() throws {
        launchWithFixtureServer()
        openSheet()
        let ask = app.webViews.buttons["Ask from sheet"]
        XCTAssertTrue(ask.waitForExistence(timeout: 20))
        ask.tap()
        let alert = app.alerts["Discard this fixture?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 10))
        alert.buttons["Keep"].tap()
        XCTAssertTrue(webText("Sheet chose keep").waitForExistence(timeout: 10), "the sheet's page hears it, not the main page")
        XCTAssertTrue(sheetTitle.exists, "the sheet stays open")
    }

    @MainActor
    func testPresentationWithLargeTextAndRightToLeftLayout() throws {
        launchWithFixtureServer(extraArguments: [
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL",
            "-AppleTextDirection", "YES", "-NSForceRightToLeftWritingDirection", "YES",
        ])
        openSheet()
        XCTAssertTrue(webText("Showing fixture/sheet, time 1").waitForExistence(timeout: 20))
        let close = app.buttons["presentation.close"]
        XCTAssertTrue(close.isHittable)
        XCTAssertFalse(close.label.isEmpty)
        XCTAssertTrue(app.buttons["presentation.action.ping"].isHittable)
        close.tap()
        XCTAssertTrue(sheetTitle.waitForNonExistence(timeout: 10))
    }
}
