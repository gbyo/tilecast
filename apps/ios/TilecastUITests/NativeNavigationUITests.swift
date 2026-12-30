import XCTest

/// Adaptive native navigation against `FixtureStudioServer`, a loopback
/// stand-in for a Tilecast server. The fixture's destinations are made up, so these
/// tests also show that the shell renders whatever catalog Studio sends.
final class NativeNavigationUITests: XCTestCase {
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

    /// Launches with no servers, then adds the fixture through the app's
    /// own add-server flow.
    private var variant = 0
    @MainActor
    func testDiagVariants() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad)
        for next in [100, 0, 10, 11, 12, 13, 14] {
            variant = next
            XCUIDevice.shared.orientation = next == 100 ? .portrait : .landscapeLeft
            launchWithFixtureServer()
            guard studioText("Overview page").waitForExistence(timeout: 40), app.tabBars.firstMatch.waitForExistence(timeout: 30) else {
                print("DIAGV \(next) did not load"); continue
            }
            Thread.sleep(forTimeInterval: 6)
            let metrics = app.webViews.staticTexts.matching(NSPredicate(format: "label MATCHES 'Viewport [0-9].*'"))
            print("DIAGV \(next) marker=\(app.webViews.staticTexts["Viewport bottom"].frame) bar=\(app.tabBars.firstMatch.frame) web=\(app.webViews.firstMatch.frame) metrics=\(metrics.firstMatch.exists ? metrics.firstMatch.label : "none") :: \(app.staticTexts["diag"].label)")
            app.tabBars.firstMatch.buttons["Fleet"].tap()
            _ = studioText("Fleet page").waitForExistence(timeout: 5)
            app.webViews.firstMatch.swipeUp()
            Thread.sleep(forTimeInterval: 1)
            for _ in 0..<8 { app.webViews.firstMatch.swipeUp() }
            let last = app.webViews.buttons["Bottom action"]
            print("DIAGV \(next) end button=\(last.exists ? "\(last.frame) \(last.isHittable)" : "none") :: \(app.staticTexts["diag"].label)")
            print("DIAGV \(next) scrolled marker=\(app.webViews.staticTexts["Viewport bottom"].frame)")
        }
    }

    @MainActor private func launchWithFixtureServer() {
        app = XCUIApplication()
        app.launchArguments = ["-TilecastEphemeralServers", "-AppleLanguages", "(en)", "-DiagVariant", "\(variant)"]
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
    }

    /// Text inside the Studio page.
    @MainActor private func studioText(_ label: String) -> XCUIElement {
        app.webViews.staticTexts[label]
    }

    @MainActor private var documentLabel: String {
        app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Document '")).firstMatch.label
    }

    @MainActor
    func testTabsDriveTheOneStudioPage() throws {
        try XCTSkipIf(
            UIDevice.current.userInterfaceIdiom == .pad,
            "iPad uses the full sidebarAdaptable destination hierarchy"
        )
        launchWithFixtureServer()
        let tabBar = app.tabBars.firstMatch
        XCTAssertTrue(tabBar.waitForExistence(timeout: 20), "native tabs replace the fallback chrome")
        for title in ["Overview", "Fleet", "Media", "More"] {
            XCTAssertTrue(tabBar.buttons[title].exists, title)
        }
        XCTAssertFalse(tabBar.buttons["Layouts"].exists, "non-primary destinations live in More")
        XCTAssertTrue(studioText("Overview page").waitForExistence(timeout: 10))
        XCTAssertFalse(app.webViews.links["Browser sidebar"].exists, "Studio hides its sidebar")
        XCTAssertFalse(app.buttons["studio.more"].exists, "no second bar above Studio")
        let document = documentLabel

        tabBar.buttons["Fleet"].tap()
        XCTAssertTrue(studioText("Fleet page").waitForExistence(timeout: 5))
        XCTAssertTrue(tabBar.buttons["Fleet"].isSelected)
        tabBar.buttons["Media"].tap()
        XCTAssertTrue(studioText("Media page").waitForExistence(timeout: 5))
        XCTAssertEqual(documentLabel, document, "native navigation must not reload Studio")

        tabBar.buttons["More"].tap()
        let roomBookings = app.buttons["Room Bookings"]
        XCTAssertTrue(roomBookings.waitForExistence(timeout: 5), "a destination the app has no code for")
        XCTAssertTrue(app.buttons["Manage Servers…"].exists)
        app.buttons["Layouts"].tap()
        XCTAssertTrue(studioText("Layouts page").waitForExistence(timeout: 5))
        XCTAssertTrue(tabBar.buttons["More"].isSelected, "More stays selected for a More destination")

        tabBar.buttons["More"].tap()
        XCTAssertTrue(roomBookings.waitForExistence(timeout: 5), "a second tap returns to the list")

        tabBar.buttons["Fleet"].tap()
        XCTAssertTrue(studioText("Fleet page").waitForExistence(timeout: 5))
        XCTAssertEqual(documentLabel, document, "the same page survives every destination change")
    }

    /// The iOS 26 tab bar floats over its content. Studio's web view must
    /// extend beneath it, so the glass samples the page, instead of ending
    /// above the bar and leaving an empty strip.
    @MainActor
    func testStudioReachesBeneathTheFloatingTabBar() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "iPadOS uses a top adaptable tab bar")
        XCUIDevice.shared.orientation = .portrait
        launchWithFixtureServer()
        assertStudioReachesBeneathTheTabBar()
    }

    /// The same composition with the phone on its side, where the safe
    /// areas differ.
    @MainActor
    func testStudioReachesBeneathTheTabBarInLandscape() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "iPadOS uses a top adaptable tab bar")
        XCUIDevice.shared.orientation = .landscapeLeft
        addTeardownBlock { XCUIDevice.shared.orientation = .portrait }
        launchWithFixtureServer()
        assertStudioReachesBeneathTheTabBar()
    }

    @MainActor private func assertStudioReachesBeneathTheTabBar() {
        let tabBar = app.tabBars.firstMatch
        // A cold WebKit document may negotiate the native catalog later
        // than the add-server sheet closes. Wait for both real readiness signals.
        XCTAssertTrue(studioText("Overview page").waitForExistence(timeout: 40))
        XCTAssertTrue(tabBar.waitForExistence(timeout: 30), "Studio negotiated native tabs")
        // A short page: the fixed marker sits at the bottom of the web view.
        let webView = app.webViews.firstMatch
        let marker = app.webViews.staticTexts["Viewport bottom"]
        XCTAssertTrue(marker.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(webView.frame.maxY, tabBar.frame.minY, "the web view continues beneath the tab bar")
        XCTAssertEqual(webView.frame.maxY, app.frame.maxY, accuracy: 1, "the web view reaches the screen bottom")
        print("DIAG marker=\(marker.frame) bar=\(tabBar.frame) web=\(webView.frame) :: \(app.staticTexts["diag"].label)")
        Thread.sleep(forTimeInterval: 3)
        print("DIAG2 marker=\(marker.frame) bar=\(tabBar.frame) web=\(webView.frame) :: \(app.staticTexts["diag"].label)")
        print("DIAGTREE \(app.debugDescription)")
        XCTAssertLessThanOrEqual(marker.frame.maxY, tabBar.frame.minY + 1, "fixed bottom content stays above the bar")

        // A long page: the last control scrolls into reach above the bar.
        tabBar.buttons["Fleet"].tap()
        XCTAssertTrue(studioText("Fleet page").waitForExistence(timeout: 5))
        let bottom = app.webViews.buttons["Bottom action"]
        for _ in 0..<15 where !(bottom.exists && bottom.isHittable && bottom.frame.maxY <= tabBar.frame.minY) {
            app.webViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(bottom.isHittable)
        XCTAssertLessThanOrEqual(bottom.frame.maxY, tabBar.frame.minY, "the last control is not left under the tab bar")
        bottom.tap()
        XCTAssertTrue(studioText("Bottom action pressed").waitForExistence(timeout: 5))
    }

    @MainActor
    func testIPadInitiallyUsesContentFirstTabNavigation() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "iPad-specific launch behavior")
        XCUIDevice.shared.orientation = .portrait
        addTeardownBlock { XCUIDevice.shared.orientation = .portrait }
        launchWithFixtureServer()

        // A cold WebKit document can take longer than ten seconds to load.
        XCTAssertTrue(studioText("Overview page").waitForExistence(timeout: 40))
        let sidebar = NativeSidebar(app: app)
        XCTAssertTrue(sidebar.toggle.wait(for: \.isHittable, toEqual: true, timeout: 20),
                      "iPadOS exposes its adaptable navigation")
        for title in ["Overview", "Fleet", "Media"] {
            XCTAssertTrue(sidebar.destination(title).wait(for: \.isHittable, toEqual: true, timeout: 10), title)
        }
        XCTAssertFalse(sidebar.header.exists && sidebar.header.isHittable, "Tilecast must not force a permanent sidebar on iPad")
        XCTAssertFalse(sidebar.destination("More").exists, "iPad does not need the app-owned compact More tab")
        let secondary = sidebar.destination("Layouts")
        XCTAssertFalse(secondary.exists && secondary.isHittable, "secondary destinations stay out of the top tab bar")

        let document = documentLabel
        let fullWidth = app.webViews.firstMatch.frame.width
        showSidebar()
        assertSidebarDoesNotCoverStudio()
        XCTAssertLessThan(app.webViews.firstMatch.frame.width, fullWidth, "opening the sidebar makes room for it in portrait")

        sidebar.destination("Layouts").tap()
        XCTAssertTrue(studioText("Layouts page").waitForExistence(timeout: 5))
        XCTAssertEqual(
            documentLabel,
            document,
            "sidebar selection keeps the same Studio page"
        )
    }

    @MainActor
    func testIPadSidebarRemainsInteractiveAfterRotation() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "iPad-specific layout")
        XCUIDevice.shared.orientation = .portrait
        addTeardownBlock { XCUIDevice.shared.orientation = .portrait }
        launchWithFixtureServer()
        XCTAssertTrue(studioText("Overview page").waitForExistence(timeout: 20))
        let document = documentLabel

        showSidebar()
        assertSidebarDoesNotCoverStudio()
        XCUIDevice.shared.orientation = .landscapeLeft
        showSidebar()
        assertSidebarDoesNotCoverStudio()
        XCUIDevice.shared.orientation = .portrait
        showSidebar()
        assertSidebarDoesNotCoverStudio()

        NativeSidebar(app: app).destination("Layouts").tap()
        XCTAssertTrue(studioText("Layouts page").waitForExistence(timeout: 5))
        XCTAssertEqual(documentLabel, document, "rotation and sidebar navigation preserve Studio")
    }

    @MainActor private func showSidebar() {
        let t = NativeSidebar(app: app).toggle
        if t.exists { t.tap() }
        Thread.sleep(forTimeInterval: 5)
        print("DIAG header hittable=\(NativeSidebar(app: app).header.isHittable) web=\(app.webViews.firstMatch.frame) \(app.staticTexts["diag"].label)")
        print("DIAG header=\(app.buttons["native.serverMenu"].exists ? "\(app.buttons["native.serverMenu"].frame)" : "none")")
        print("DIAGTREE \(app.debugDescription)")
        NativeSidebar(app: app).show()
    }

    @MainActor private func assertSidebarDoesNotCoverStudio() {
        let sidebar = NativeSidebar(app: app)
        let layouts = sidebar.destination("Layouts")
        let serverMenu = sidebar.header
        let webView = app.webViews.firstMatch
        // An accessibility row can exist even while the sibling WebView
        // covers it. Wait for the animated layout and check actual hit regions.
        XCTAssertTrue(
            layouts.wait(for: \.isHittable, toEqual: true, timeout: 10),
            "Studio's secondary destinations appear directly in the system sidebar"
        )
        XCTAssertTrue(
            serverMenu.wait(for: \.isHittable, toEqual: true, timeout: 5),
            "Server controls are interactive in the adaptable sidebar header"
        )
        XCTAssertTrue(webView.exists)
        XCTAssertFalse(webView.frame.intersects(layouts.frame), "Studio must not cover sidebar rows")
        XCTAssertFalse(webView.frame.intersects(serverMenu.frame), "Studio must not cover the sidebar header")
    }
}
