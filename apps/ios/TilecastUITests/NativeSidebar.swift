import XCTest

/// iPadOS exposes adaptable navigation through different accessibility
/// containers for its top tab strip and sidebar. Test the actual controls,
/// not the UIKit implementation's element types.
@MainActor
struct NativeSidebar {
    let app: XCUIApplication

    var header: XCUIElement { app.buttons["native.serverMenu"] }

    var toggle: XCUIElement {
        app.buttons.matching(NSPredicate(
            format: "identifier == 'ToggleSideBar' OR label CONTAINS[c] 'sidebar'"
        )).firstMatch
    }

    func destination(_ title: String) -> XCUIElement {
        let button = app.buttons.matching(identifier: title).firstMatch
        let candidates = [
            app.cells.matching(identifier: title).firstMatch,
            app.cells.containing(.staticText, identifier: title).firstMatch,
            button,
        ]
        return candidates.first { $0.exists && $0.isHittable }
            ?? candidates.first { $0.exists }
            ?? button
    }

    func show() {
        if !header.exists || !header.isHittable {
            XCTAssertTrue(toggle.wait(for: \.isHittable, toEqual: true, timeout: 10),
                          "The system sidebar control is available")
            toggle.tap()
        }
        XCTAssertTrue(header.wait(for: \.isHittable, toEqual: true, timeout: 10),
                      "The system sidebar header is interactive")
    }
}
