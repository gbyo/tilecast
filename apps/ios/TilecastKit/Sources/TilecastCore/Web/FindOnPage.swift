import Foundation
import Observation

/// Which Studio web view shows WebKit's find navigator. Only the surface on
/// screen searches: the main page, or the presentation in front of it. The
/// navigator, its matches, and its highlighting are WebKit's own; this model
/// only decides where it shows and when it ends.
@MainActor
@Observable
public final class FindOnPage {
    public enum Surface: Hashable, Sendable {
        case main
        /// The presentation with this id.
        case presentation(String)
    }

    public private(set) var surface: Surface?
    @ObservationIgnored private var mainPath: String?

    public init() {}

    public func isPresented(on surface: Surface) -> Bool {
        self.surface == surface
    }

    public func present(on surface: Surface) {
        self.surface = surface
    }

    /// The navigator was closed, by the person or by WebKit.
    public func dismiss(on surface: Surface) {
        if self.surface == surface { self.surface = nil }
    }

    public func dismiss() {
        surface = nil
    }

    /// The main page reported a path. A different page ends its search,
    /// because the matches belonged to the page before.
    func mainPageNavigated(to path: String?) {
        defer { mainPath = path }
        guard path != mainPath, surface == .main else { return }
        surface = nil
    }

    /// The presentation on screen changed or ended. A search of another
    /// presentation ends.
    func presentationChanged(to id: String?) {
        guard case .presentation(let searched) = surface, searched != id else { return }
        surface = nil
    }
}

extension StudioHost {
    /// The surface Find on Page would search now, or nil when no ready,
    /// signed-in Studio content is on screen.
    public var findSurface: FindOnPage.Surface? {
        guard let page, page.phase == .ready, !page.signInRequired, !page.isClosed else { return nil }
        if let presentation = page.presentations.presentation {
            guard page.presentations.contentState == .ready else { return nil }
            return .presentation(presentation.id)
        }
        return .main
    }

    /// Shows the find navigator on the surface on screen. Returns whether
    /// there was one.
    @discardableResult
    public func presentFind() -> Bool {
        guard let page, let surface = findSurface else { return false }
        page.find.present(on: surface)
        return true
    }
}
