import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

/// Records what the index would ask Core Spotlight to do.
final class FakeSearchWriter: SearchIndexWriting, @unchecked Sendable {
    enum Call: Equatable {
        case index([String])
        case deleteIdentifiers([String])
        case deleteDomains([String])
        case deleteAll
    }

    private let lock = NSLock()
    private var recorded: [Call] = []
    private var entries: [SearchEntry] = []
    var failDomainDeletes = false
    var failAllDeletes = false
    var failIndex = false

    var calls: [Call] { lock.withLock { recorded } }
    var indexed: [SearchEntry] { lock.withLock { entries } }

    func index(_ entries: [SearchEntry]) async throws {
        let fail = lock.withLock {
            recorded.append(.index(entries.map(\.identifier)))
            if !failIndex { self.entries += entries }
            return failIndex
        }
        if fail { throw CocoaError(.fileWriteUnknown) }
    }

    func delete(identifiers: [String]) async throws {
        lock.withLock { recorded.append(.deleteIdentifiers(identifiers)) }
    }

    func delete(domains: [String]) async throws {
        let fail = lock.withLock {
            recorded.append(.deleteDomains(domains))
            return failDomainDeletes
        }
        if fail { throw CocoaError(.fileWriteUnknown) }
    }

    func deleteAll() async throws {
        let fail = lock.withLock {
            recorded.append(.deleteAll)
            return failAllDeletes
        }
        if fail { throw CocoaError(.fileWriteUnknown) }
    }
}

final class MemorySearchSettings: SearchIndexSettings, @unchecked Sendable {
    var isIndexingEnabled = true
    var publishedDomains: Set<String> = []
}

@MainActor
@Suite struct ResourceSearchIndexTests {
    let directory = ServerDirectory(storage: InMemoryServerDirectoryStorage())
    let writer = FakeSearchWriter()
    let settings = MemorySearchSettings()
    let address = try! ServerAddressPolicy.normalize("signage.example.org").get()
    let otherAddress = try! ServerAddressPolicy.normalize("district.example.net").get()

    func makeIndex(now: @escaping () -> Date = { Date(timeIntervalSince1970: 1_800_000_000) }) -> ResourceSearchIndex {
        ResourceSearchIndex(directory: directory, writer: writer, settings: settings, now: now)
    }

    func signedIn(_ name: String, address: ServerAddress, installation: UUID = UUID()) throws -> ServerProfile {
        let profile = try directory.add(address: address, identity: identity(name, id: installation), displayName: name)
        directory.recordSignIn(profile.id)
        return try #require(directory.server(withID: profile.id))
    }

    func state(_ path: String, _ type: String, _ id: String, _ title: String) -> NavigationState {
        NavigationState(activeDestinationID: nil, path: path, resource: StudioResource(type: type, id: id, title: title, path: path))
    }

    @Test func indexesAResourceStudioNamedAtItsOwnPath() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/playlists/pl-1", "playlist", "pl-1", "Morning loop"))
        await index.settle()

        let entry = try #require(writer.indexed.first)
        let partition = try #require(directory.server(withID: profile.id)?.searchPartition)
        #expect(entry.domain == "\(profile.installationID.uuidString.lowercased()).\(partition.uuidString.lowercased())")
        #expect(entry.identifier == entry.domain + "|/playlists/pl-1")
        #expect(entry.title == "Morning loop")
        #expect(entry.resourceType == "playlist")
        #expect(entry.serverName == "Lincoln High", "results from two installations are told apart")
        #expect(entry.expiresAt == Date(timeIntervalSince1970: 1_800_000_000 + ResourceSearchIndex.lifetime))
        #expect(settings.publishedDomains == [entry.domain])
    }

    @Test func leavesOutPagesWithoutAnIndexedResource() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: NavigationState(activeDestinationID: "fleet", path: "/screens"))
        // An editor below the resource's own page is the same resource.
        index.pageReported(serverID: profile.id, state: state("/layouts/l1/edit", "layout", "l1", "Lobby"))
        // Campaigns and plugin resources stay out of search.
        index.pageReported(serverID: profile.id, state: state("/campaigns/c1", "campaign", "c1", "Spring"))
        index.pageReported(serverID: profile.id, state: state("/plugins/boards/b1", "plugin-board", "b1", "Board"))
        await index.settle()
        #expect(writer.calls.isEmpty)
    }

    @Test func doesNotIndexForASignedOutProfile() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        directory.recordSignOut(profile.id)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        await index.settle()
        #expect(writer.calls.isEmpty)
    }

    @Test func writesARevisitOnlyWhenTheNameChangesOrTheEntryAges() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        var time = Date(timeIntervalSince1970: 1_800_000_000)
        let index = makeIndex { time }
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby north"))
        time.addTimeInterval(ResourceSearchIndex.refreshInterval + 1)
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby north"))
        await index.settle()
        #expect(writer.indexed.map(\.title) == ["Lobby", "Lobby north", "Lobby north"])
    }

    /// Studio reports null after a refused read: deleted, or access changed.
    @Test func removesAnEntryWhenStudioReportsNoResourceAtItsPath() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        // A pending read says nothing.
        index.pageReported(serverID: profile.id, state: NavigationState(activeDestinationID: "fleet", path: "/screens/s1"))
        index.pageReported(serverID: profile.id, state: NavigationState(activeDestinationID: "fleet", path: "/screens/s1", reportsNoResource: true))
        await index.settle()
        let identifier = try #require(writer.indexed.first?.identifier)
        #expect(writer.calls == [.index([identifier]), .deleteIdentifiers([identifier])])
    }

    @Test func removesAnEarlierSignInsEntriesAfterANewSignIn() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        await index.settle()
        let first = try #require(writer.indexed.first?.domain)

        // Another account may sign in on the same installation.
        directory.recordSignIn(profile.id)
        index.reconcile()
        await index.settle()
        #expect(writer.calls.last == .deleteDomains([first]))
        #expect(settings.publishedDomains.isEmpty)
    }

    @Test(arguments: ["signOut", "remove", "rebind"])
    func removesEntriesWhenTheSignInEnds(_ change: String) async throws {
        let lincoln = try signedIn("Lincoln High", address: address)
        let district = try signedIn("District office", address: otherAddress)
        let index = makeIndex()
        index.pageReported(serverID: lincoln.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        index.pageReported(serverID: district.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        await index.settle()
        let domains = writer.indexed.map(\.domain)
        #expect(Set(domains).count == 2, "the same resource id on two installations is two entries")

        switch change {
        case "signOut": directory.recordSignOut(lincoln.id)
        case "remove": _ = directory.remove(lincoln.id)
        default: _ = try directory.rebind(lincoln.id, to: identity("Replacement"))
        }
        index.reconcile()
        await index.settle()
        #expect(writer.calls.last == .deleteDomains([domains[0]]))
        #expect(settings.publishedDomains == [domains[1]], "the other installation keeps its entries")
    }

    @Test func triesAFailedDomainDeletionAgain() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        directory.recordSignOut(profile.id)
        writer.failDomainDeletes = true
        index.reconcile()
        await index.settle()
        #expect(!settings.publishedDomains.isEmpty)

        writer.failDomainDeletes = false
        index.reconcile()
        await index.settle()
        #expect(settings.publishedDomains.isEmpty)
    }

    @Test func turningIndexingOffRemovesEverything() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        index.setEnabled(false)
        index.pageReported(serverID: profile.id, state: state("/screens/s2", "screen", "s2", "Gym"))
        await index.settle()
        #expect(writer.calls.last == .deleteAll)
        #expect(writer.indexed.count == 1)
        #expect(!settings.isIndexingEnabled)
        #expect(settings.publishedDomains.isEmpty)

        // At the next launch it clears again, in case the removal failed.
        let relaunched = makeIndex()
        relaunched.reconcile()
        await relaunched.settle()
        #expect(writer.calls.filter { $0 == .deleteAll }.count == 2)
    }

    @Test func failedClearRetainsDomainsForSignOutAfterReenabling() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        await index.settle()
        let domain = try #require(writer.indexed.first?.domain)
        writer.failAllDeletes = true
        index.setEnabled(false)
        await index.settle()
        #expect(settings.publishedDomains == [domain])
        index.setEnabled(true)
        directory.recordSignOut(profile.id)
        index.reconcile()
        await index.settle()
        #expect(writer.calls.last == .deleteDomains([domain]))
        #expect(settings.publishedDomains.isEmpty)
    }

    @Test func failedIndexRetriesAndServerRenameRefreshesEntry() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        let page = state("/screens/s1", "screen", "s1", "Lobby")
        writer.failIndex = true
        index.pageReported(serverID: profile.id, state: page)
        await index.settle()
        writer.failIndex = false
        index.pageReported(serverID: profile.id, state: page)
        await index.settle()
        directory.rename(profile.id, to: "New name")
        index.pageReported(serverID: profile.id, state: page)
        await index.settle()
        #expect(writer.indexed.map(\.serverName) == ["Lincoln High", "New name"])
    }

    @Test func opensAResultOnlyForTheCurrentSignIn() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        await index.settle()
        let identifier = try #require(writer.indexed.first?.identifier)

        let link = try #require(index.deepLink(forIdentifier: identifier))
        #expect(link.installationID == profile.installationID)
        #expect(link.path == "/screens/s1")

        directory.recordSignIn(profile.id)
        #expect(index.deepLink(forIdentifier: identifier) == nil, "an entry from an earlier sign-in opens nothing")
    }

    @Test(arguments: [
        "", "no-separator", "|/screens/s1", "not-a-uuid.not-a-uuid|/screens/s1",
        "7c1e2a94-3b6d-4c1e-8f7a-2d3e4b5c6d7e|/screens/s1",
    ])
    func opensNothingForAnIdentifierItDidNotMake(_ identifier: String) throws {
        _ = try signedIn("Lincoln High", address: address)
        #expect(makeIndex().deepLink(forIdentifier: identifier) == nil)
    }

    @Test func opensNoPathADeepLinkRefuses() async throws {
        let profile = try signedIn("Lincoln High", address: address)
        let partition = try #require(directory.server(withID: profile.id)?.searchPartition)
        let domain = ResourceSearchIndex.domain(installationID: profile.installationID, partition: partition)
        #expect(makeIndex().deepLink(forIdentifier: domain + "|/login") == nil)
        #expect(makeIndex().deepLink(forIdentifier: domain + "|//evil.example") == nil)
    }

    @Test func keepsAProfileFromBeforePartitionsSearchable() async throws {
        let profile = try directory.add(address: address, identity: identity("Lincoln High"), displayName: "Lincoln High")
        #expect(profile.searchPartition == nil)
        let index = makeIndex()
        index.pageReported(serverID: profile.id, state: state("/screens/s1", "screen", "s1", "Lobby"))
        await index.settle()
        #expect(writer.indexed.count == 1)
        #expect(directory.server(withID: profile.id)?.searchPartition != nil)
    }
}
