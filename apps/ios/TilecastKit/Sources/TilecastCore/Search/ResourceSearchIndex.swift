import Foundation
import Observation

/// One Studio resource in the device's search index. It holds what search
/// needs to find and name the resource, and nothing of its contents.
public struct SearchEntry: Hashable, Sendable {
    /// `<domain>|<path>`. Opening it needs nothing else.
    public let identifier: String
    /// `<installation>.<partition>`: one sign-in on one installation.
    public let domain: String
    /// Studio's resource type, for the localized kind the result shows.
    public let resourceType: String
    public let title: String
    /// The server's display name, so results from two installations can be
    /// told apart.
    public let serverName: String
    public let expiresAt: Date
}

/// Writes to the system search index. The app's adapter uses Core
/// Spotlight; tests use a fake.
public protocol SearchIndexWriting: Sendable {
    func index(_ entries: [SearchEntry]) async throws
    func delete(identifiers: [String]) async throws
    func delete(domains: [String]) async throws
    func deleteAll() async throws
}

/// The preference and the domains the app has written to. The domains are
/// the only record kept: the index itself holds the entries.
public protocol SearchIndexSettings: AnyObject, Sendable {
    var isIndexingEnabled: Bool { get set }
    var publishedDomains: Set<String> { get set }
}

/// Makes Studio resources the person opened findable in system search, and
/// removes them again when they no longer belong to this device's sign-in.
///
/// - Only resources that Studio named after its own authorized read are
///   indexed, at the path Studio reported. The app fetches nothing for the
///   index, keeps no catalog of its own, and makes no Studio path.
/// - Each entry belongs to a domain for one installation and one sign-in.
///   A sign-out, a removed server, a changed installation, and a new
///   sign-in, which may be another account, remove the earlier domain.
/// - When Studio reports that the page shows no resource to this account,
///   for example after it was deleted or access changed, its entry goes.
///   Entries the person does not revisit expire after `lifetime`, because
///   the app cannot learn of a remote change while it is not looking.
/// - Opening a result goes through the deep-link resolver, which verifies
///   the installation; Studio and the Server decide what the account sees.
@MainActor
@Observable
public final class ResourceSearchIndex {
    /// Studio resource types that search includes. Studio may name others,
    /// such as campaigns or plugin resources, which stay out.
    public static let indexedTypes: Set<String> = [
        "screen", "screen-group", "playlist", "layout", "schedule", "data-source", "widget",
    ]
    /// How long an entry lives without a visit.
    public static let lifetime: TimeInterval = 14 * 24 * 60 * 60
    /// A revisit refreshes an unchanged entry at most this often.
    static let refreshInterval: TimeInterval = 24 * 60 * 60

    public private(set) var isEnabled: Bool

    @ObservationIgnored private let directory: ServerDirectory
    @ObservationIgnored private let writer: any SearchIndexWriting
    @ObservationIgnored private let settings: any SearchIndexSettings
    @ObservationIgnored private let now: () -> Date
    /// What this launch last wrote for each identifier, to skip repeats.
    @ObservationIgnored private var written: [String: (title: String, serverName: String, at: Date)] = [:]
    @ObservationIgnored private var clearedWhileDisabled = false
    /// Index writes run in order, so a deletion never overtakes the write
    /// it undoes.
    @ObservationIgnored private var queue: Task<Void, Never>?

    public init(directory: ServerDirectory, writer: any SearchIndexWriting, settings: any SearchIndexSettings, now: @escaping () -> Date = Date.init) {
        self.directory = directory
        self.writer = writer
        self.settings = settings
        self.now = now
        isEnabled = settings.isIndexingEnabled
    }

    /// Turning indexing off removes every entry the app wrote.
    public func setEnabled(_ enabled: Bool) {
        guard enabled != isEnabled else { return }
        isEnabled = enabled
        settings.isIndexingEnabled = enabled
        clearedWhileDisabled = false
        guard !enabled else { return }
        clearIndex()
    }

    /// Studio reported a navigation state for a server's main page.
    public func pageReported(serverID: UUID, state: NavigationState) {
        guard isEnabled, let path = state.path,
              let profile = directory.server(withID: serverID),
              let partition = directory.searchPartition(for: serverID) else { return }
        let domain = Self.domain(installationID: profile.installationID, partition: partition)
        let identifier = Self.identifier(domain: domain, path: path)
        if state.reportsNoResource {
            guard settings.publishedDomains.contains(domain) else { return }
            enqueue { [weak self] writer in
                self?.written[identifier] = nil
                try await writer.delete(identifiers: [identifier])
            }
            return
        }
        guard let resource = state.resource, Self.indexedTypes.contains(resource.type),
              Self.isCanonical(path: path, for: resource), DeepLinkPaths.isValid(path) else { return }
        let time = now()
        let entry = SearchEntry(
            identifier: identifier, domain: domain, resourceType: resource.type, title: resource.title,
            serverName: profile.displayName, expiresAt: time.addingTimeInterval(Self.lifetime)
        )
        settings.publishedDomains.insert(domain)
        enqueue { [weak self] writer in
            guard let self else { return }
            if let last = self.written[identifier], last.title == entry.title,
               last.serverName == entry.serverName,
               time.timeIntervalSince(last.at) < Self.refreshInterval { return }
            // A preceding clear may have removed the domain after this visit
            // was queued. Record it again before attempting the write.
            self.settings.publishedDomains.insert(domain)
            try await writer.index([entry])
            self.written[identifier] = (entry.title, entry.serverName, time)
        }
    }

    /// Removes every domain that no longer belongs to a signed-in profile:
    /// after a sign-out, a new sign-in, a removed server, or a changed
    /// installation. Run it at launch and whenever the directory changes.
    /// With indexing off, it removes everything again, in case an earlier
    /// removal did not finish. A domain stays recorded until Core Spotlight
    /// confirms its deletion, so a failed deletion is tried again.
    public func reconcile() {
        guard isEnabled else {
            if !clearedWhileDisabled { clearIndex() }
            return
        }
        let current = Set(directory.servers.compactMap { profile in
            profile.searchPartition.map { Self.domain(installationID: profile.installationID, partition: $0) }
        })
        let stale = settings.publishedDomains.subtracting(current)
        guard !stale.isEmpty else { return }
        let domains = stale.sorted()
        enqueue { [weak self] writer in
            guard let self else { return }
            self.written = self.written.filter { key, _ in !stale.contains { key.hasPrefix($0 + "|") } }
            try await writer.delete(domains: domains)
            self.settings.publishedDomains.subtract(stale)
        }
    }

    private func clearIndex() {
        enqueue { [weak self] writer in
            guard let self else { return }
            self.written = [:]
            try await writer.deleteAll()
            self.settings.publishedDomains = []
            self.clearedWhileDisabled = !self.isEnabled
        }
    }

    /// The link a search result opens, or nil when the entry belongs to a
    /// sign-in that ended. The caller removes such an entry.
    public func deepLink(forIdentifier identifier: String) -> DeepLink? {
        guard let separator = identifier.firstIndex(of: "|") else { return nil }
        let domain = String(identifier[..<separator])
        let path = String(identifier[identifier.index(after: separator)...])
        let parts = domain.split(separator: ".")
        guard parts.count == 2, let installation = UUID(uuidString: String(parts[0])),
              let partition = UUID(uuidString: String(parts[1])),
              directory.servers.contains(where: { $0.installationID == installation && $0.searchPartition == partition })
        else { return nil }
        return DeepLink(installationID: installation, path: path)
    }

    /// Removes one entry, for example a result whose sign-in ended.
    public func remove(identifier: String) {
        enqueue { [weak self] writer in
            self?.written[identifier] = nil
            try await writer.delete(identifiers: [identifier])
        }
    }

    /// Waits for the writes queued so far. For tests.
    func settle() async {
        await queue?.value
    }

    // MARK: Identifiers

    /// Core Spotlight deletes a domain with its subdomains, and a domain's
    /// components must not contain periods. UUIDs have none.
    static func domain(installationID: UUID, partition: UUID) -> String {
        "\(installationID.uuidString.lowercased()).\(partition.uuidString.lowercased())"
    }

    static func identifier(domain: String, path: String) -> String {
        "\(domain)|\(path)"
    }

    /// A resource's own page, where its identifier is the last path
    /// segment. An editor or a tab below it is the same resource, and is
    /// not indexed a second time.
    static func isCanonical(path: String, for resource: StudioResource) -> Bool {
        let last = path.prefix { $0 != "?" && $0 != "#" }.split(separator: "/").last
        return last.flatMap { String($0).removingPercentEncoding } == resource.id
    }

    private func enqueue(_ work: @escaping @MainActor @Sendable (any SearchIndexWriting) async throws -> Void) {
        let previous = queue
        let writer = writer
        queue = Task {
            await previous?.value
            // Index errors are not shown: search is a convenience, and the
            // next visit, reconciliation, or expiry corrects the index.
            try? await work(writer)
        }
    }
}
