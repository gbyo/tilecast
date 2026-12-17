import Foundation

/// A section of the native Overview that a person can move or hide. The
/// fleet summary and the first-run checklist are not in this list: the
/// summary heads the Overview, and the checklist shows only until the fleet
/// is set up.
public enum OverviewSection: String, Codable, CaseIterable, Sendable, Identifiable {
    case attention
    case quickActions
    case favorites
    case onAir
    case comingUp
    case availability
    case updates
    case activity
    case contentHealth
    case recommendations

    public var id: String { rawValue }

    public static let defaultOrder: [OverviewSection] = [
        .attention, .quickActions, .favorites, .onAir, .comingUp,
        .availability, .updates, .activity, .contentHealth, .recommendations,
    ]

    /// Where the section goes when the Overview has two columns. The
    /// person's order applies inside each column.
    public enum Column: Sendable {
        case primary, secondary
    }

    public var column: Column {
        switch self {
        case .attention, .favorites, .onAir, .availability, .activity: .primary
        case .quickActions, .comingUp, .updates, .contentHealth, .recommendations: .secondary
        }
    }
}

/// One person's Overview on one installation: section order and
/// visibility, favorite screens and Display Groups, dismissed
/// recommendations, and the chart window. It holds stable identifiers only,
/// never names, statuses or other Server data.
public struct OverviewPreferences: Codable, Hashable, Sendable {
    public private(set) var order: [OverviewSection]
    public private(set) var hidden: Set<OverviewSection>
    public var favorites: Favorites
    /// Recommendation ID to the subject it was dismissed for. The
    /// recommendation shows again when the Server reports another subject.
    public private(set) var dismissed: [String: String]
    public var chartWindow: UptimeWindow

    public init(installationID: UUID) {
        order = OverviewSection.defaultOrder
        hidden = []
        favorites = Favorites(installationID: installationID)
        dismissed = [:]
        chartWindow = .week
    }

    /// The sections to show, in order.
    public var visibleSections: [OverviewSection] {
        order.filter { !hidden.contains($0) }
    }

    public func isVisible(_ section: OverviewSection) -> Bool { !hidden.contains(section) }

    public mutating func setVisible(_ section: OverviewSection, _ visible: Bool) {
        if visible { hidden.remove(section) } else { hidden.insert(section) }
    }

    /// Moves sections before another section, or to the end.
    public mutating func move(_ sections: [OverviewSection], before target: OverviewSection?) {
        let ids = Favorites.move(sections.map(\.rawValue), in: order.map(\.rawValue), before: target?.rawValue)
        order = ids.compactMap(OverviewSection.init(rawValue:))
    }

    /// Moves sections by list offsets, as `onMove` reports them.
    public mutating func move(fromOffsets source: IndexSet, toOffset destination: Int) {
        let moving = source.sorted().map { order[$0] }
        let target = order[destination...].first { !moving.contains($0) }
        move(moving, before: target)
    }

    /// Restores the default order and shows every section. Favorites and
    /// dismissed recommendations stay: they are choices about content, not
    /// about the layout.
    public mutating func restoreLayout() {
        order = OverviewSection.defaultOrder
        hidden = []
    }

    public var hasDefaultLayout: Bool {
        order == OverviewSection.defaultOrder && hidden.isEmpty
    }

    // MARK: Recommendations

    public func isDismissed(_ recommendation: OverviewRecommendation) -> Bool {
        dismissed[recommendation.id] == recommendation.subject
    }

    public mutating func dismiss(_ recommendation: OverviewRecommendation) {
        dismissed[recommendation.id] = recommendation.subject
    }

    public mutating func undismiss(id: String) {
        dismissed[id] = nil
    }

    // MARK: Codable

    private enum CodingKeys: String, CodingKey {
        case order, hidden, favorites, dismissed, chartWindow
    }

    /// Reads what an older or newer app wrote. A section this app does not
    /// know is dropped, and a section the saved order does not name is
    /// inserted after the section before it in the default order, so a new
    /// section appears.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        favorites = try container.decode(Favorites.self, forKey: .favorites)
        let saved = (try? container.decode([String].self, forKey: .order)) ?? []
        var order = saved.compactMap(OverviewSection.init(rawValue:))
        order = order.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
        for (index, section) in OverviewSection.defaultOrder.enumerated() where !order.contains(section) {
            // After the section that precedes it in the default order, so
            // the person's own order is kept around it.
            let after = OverviewSection.defaultOrder[..<index].last { order.contains($0) }
            order.insert(section, at: after.flatMap { order.firstIndex(of: $0) }.map { $0 + 1 } ?? 0)
        }
        self.order = order
        hidden = Set(((try? container.decode([String].self, forKey: .hidden)) ?? []).compactMap(OverviewSection.init(rawValue:)))
        dismissed = (try? container.decode([String: String].self, forKey: .dismissed)) ?? [:]
        chartWindow = (try? container.decode(UptimeWindow.self, forKey: .chartWindow)) ?? .week
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(order.map(\.rawValue), forKey: .order)
        try container.encode(hidden.map(\.rawValue).sorted(), forKey: .hidden)
        try container.encode(favorites, forKey: .favorites)
        try container.encode(dismissed, forKey: .dismissed)
        try container.encode(chartWindow, forKey: .chartWindow)
    }
}

/// Keeps Overview preferences on the device, one value for each
/// installation and account. Nothing here reaches the Server, iCloud, or
/// another account on the same installation.
public struct OverviewPreferencesStorage: Sendable {
    private let defaults: @Sendable () -> UserDefaults

    public init(defaults: @escaping @Sendable () -> UserDefaults = { .standard }) {
        self.defaults = defaults
    }

    static func key(installationID: UUID, accountID: String) -> String {
        "tilecast.overview.v1.\(installationID.uuidString.lowercased()).\(accountID.lowercased())"
    }

    public func load(installationID: UUID, accountID: String) -> OverviewPreferences {
        let key = Self.key(installationID: installationID, accountID: accountID)
        guard let data = defaults().data(forKey: key),
              let saved = try? JSONDecoder().decode(OverviewPreferences.self, from: data),
              saved.favorites.installationID == installationID else {
            return OverviewPreferences(installationID: installationID)
        }
        return saved
    }

    public func save(_ preferences: OverviewPreferences, accountID: String) {
        let key = Self.key(installationID: preferences.favorites.installationID, accountID: accountID)
        guard let data = try? JSONEncoder().encode(preferences) else { return }
        defaults().set(data, forKey: key)
    }

    /// Forgets every account's preferences for an installation, for a
    /// removed server.
    public func remove(installationID: UUID) {
        let prefix = "tilecast.overview.v1.\(installationID.uuidString.lowercased())."
        let store = defaults()
        for key in store.dictionaryRepresentation().keys where key.hasPrefix(prefix) {
            store.removeObject(forKey: key)
        }
    }
}
