import Foundation

/// The screens and Display Groups a person marked as favorites on one
/// installation, in the person's order. Favorites belong to the
/// installation they were made for: a server profile that now names
/// another installation starts with none.
public struct Favorites: Codable, Hashable, Sendable {
    public var installationID: UUID
    public var screens: [String]
    public var groups: [String]

    public init(installationID: UUID, screens: [String] = [], groups: [String] = []) {
        self.installationID = installationID
        self.screens = screens
        self.groups = groups
    }

    public func contains(screen id: String) -> Bool { screens.contains(id) }
    public func contains(group id: String) -> Bool { groups.contains(id) }

    /// Adds the screen at the end, or removes it.
    public mutating func toggle(screen id: String) {
        if let index = screens.firstIndex(of: id) { screens.remove(at: index) } else { screens.append(id) }
    }

    public mutating func toggle(group id: String) {
        if let index = groups.firstIndex(of: id) { groups.remove(at: index) } else { groups.append(id) }
    }

    /// Moves screens before another screen, or to the end.
    public mutating func move(screens moved: [String], before target: String?) {
        screens = Self.move(moved, in: screens, before: target)
    }

    public mutating func move(groups moved: [String], before target: String?) {
        groups = Self.move(moved, in: groups, before: target)
    }

    static func move(_ moved: [String], in list: [String], before target: String?) -> [String] {
        let moving = list.filter { moved.contains($0) }
        var rest = list.filter { !moved.contains($0) }
        let index = target.flatMap { rest.firstIndex(of: $0) } ?? rest.endIndex
        rest.insert(contentsOf: moving, at: index)
        return rest
    }
}
