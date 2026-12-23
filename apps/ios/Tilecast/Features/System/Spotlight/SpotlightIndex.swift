import CoreSpotlight
import SwiftUI
import TilecastCore
import UniformTypeIdentifiers

/// Writes `ResourceSearchIndex` entries with Core Spotlight. Entries are
/// on-device only: they are never eligible for public indexing, and they
/// carry a name, a localized kind, and the server's name, nothing else.
struct SpotlightWriter: SearchIndexWriting {
    /// A named index, so this app's entries are kept apart from any other
    /// index the app might use later.
    private var index: CSSearchableIndex { CSSearchableIndex(name: "org.tilecast.resources") }

    func index(_ entries: [SearchEntry]) async throws {
        try await index.indexSearchableItems(entries.map(Self.item))
    }

    func delete(identifiers: [String]) async throws {
        try await index.deleteSearchableItems(withIdentifiers: identifiers)
    }

    func delete(domains: [String]) async throws {
        try await index.deleteSearchableItems(withDomainIdentifiers: domains)
    }

    func deleteAll() async throws {
        try await index.deleteAllSearchableItems()
    }

    static func item(_ entry: SearchEntry) -> CSSearchableItem {
        let attributes = CSSearchableItemAttributeSet(contentType: .content)
        attributes.title = entry.title
        attributes.displayName = entry.title
        attributes.contentDescription = String(localized: "\(kind(entry.resourceType)) · \(entry.serverName)")
        let item = CSSearchableItem(uniqueIdentifier: entry.identifier, domainIdentifier: entry.domain, attributeSet: attributes)
        item.expirationDate = entry.expiresAt
        return item
    }

    /// The kind of resource, as Studio names it.
    static func kind(_ type: String) -> String {
        switch type {
        case "screen": String(localized: "Screen")
        case "screen-group": String(localized: "Display Group")
        case "playlist": String(localized: "Playlist")
        case "layout": String(localized: "Layout")
        case "schedule": String(localized: "Schedule")
        case "data-source": String(localized: "Data Source")
        case "widget": String(localized: "Widget")
        default: String(localized: "Tilecast")
        }
    }
}

/// The preference and the record of written domains, in user defaults.
/// Neither is a secret: domains are random partitions and installation
/// identifiers.
final class DefaultsSearchSettings: SearchIndexSettings, @unchecked Sendable {
    static let enabledKey = "SearchIndexingEnabled"
    static let domainsKey = "SearchIndexDomains"
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var isIndexingEnabled: Bool {
        get { defaults.object(forKey: Self.enabledKey) as? Bool ?? true }
        set { defaults.set(newValue, forKey: Self.enabledKey) }
    }

    var publishedDomains: Set<String> {
        get { Set(defaults.stringArray(forKey: Self.domainsKey) ?? []) }
        set { defaults.set(newValue.sorted(), forKey: Self.domainsKey) }
    }
}

/// Keeps the search index in step with the servers, and opens a result
/// through the deep-link resolver.
struct StudioSearch: ViewModifier {
    @Environment(StudioHost.self) private var host

    func body(content: Content) -> some View {
        content
            .task { host.searchIndex?.reconcile() }
            .onChange(of: host.directory.servers) { host.searchIndex?.reconcile() }
            .onContinueUserActivity(CSSearchableItemActionType, perform: open)
    }

    private func open(_ activity: NSUserActivity) {
        guard let index = host.searchIndex,
              let identifier = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String else { return }
        guard let link = index.deepLink(forIdentifier: identifier) else {
            // From a sign-in that ended: it opens nothing, and goes.
            index.remove(identifier: identifier)
            return
        }
        Task { await host.open(link) }
    }
}
