import Foundation
import Network
import Testing
@testable import TilecastClient
@testable import TilecastCore

@MainActor
@Suite struct NearbyServerTests {
    let fields = [
        "installation-id": "7d1c2f0e-5b1a-4f4e-9a55-0c8c1c9a3a10",
        "base-url": "http://192.168.1.10:8080",
        "api-version": "v1",
        "path": "/api/v1/system/identity",
    ]
    let studio = "https://studio.example.org"
    let directory = ServerDirectory(storage: InMemoryServerDirectoryStorage())
    let client = FakeIdentityClient()

    @Test func snapshotsReplacePreviousResults() throws {
        let local = NWTXTRecord(fields)
        var managed = local
        managed["studio-url"] = studio
        var container = local
        container["installation-id"] = UUID().uuidString
        container["base-url"] = "https://container.example.org"
        let results = NearbyServer.snapshot([local, managed, container, local])
        #expect(results.count == 2)
        #expect(results == NearbyServer.snapshot([managed, local, container]))
        #expect(results.map(\.address.description) == ["https://container.example.org", studio])
        #expect(NearbyServer.snapshot([local]).first?.address.isLocalCleartext == true)
        #expect(NearbyServer.snapshot([]).isEmpty)
        #expect(NearbyBrowser.failure(NWError.dns(-65570)) == .denied)
        #expect(NearbyBrowser.failure(NWError.posix(.ENETDOWN)) == .unavailable)
    }

    @Test func rejectsIncompleteOrUnsafeRecords() {
        for key in fields.keys {
            var missing = fields
            missing[key] = nil
            #expect(NearbyServer(NWTXTRecord(missing)) == nil)
        }
        for (key, value) in [
            ("installation-id", "bad"), ("api-version", "v2"), ("path", "//evil.org"),
            ("base-url", "http://public.example.org"), ("base-url", "https://host:65536"),
            ("studio-url", "http://host.local"), ("studio-url", "https://user@host"),
            ("studio-url", "https://host/?token=test"), ("studio-url", ""),
        ] {
            var bad = fields
            bad[key] = value
            #expect(NearbyServer(NWTXTRecord(bad)) == nil)
        }
        var large = fields
        for i in 0...7 { large["extra\(i)"] = String(repeating: "x", count: 200) }
        #expect(NearbyServer(NWTXTRecord(large)) == nil)
    }

    @Test func checksIdentityOnEveryRetryWithoutFallingBack() async throws {
        var record = NWTXTRecord(fields)
        record["studio-url"] = studio
        let hint = try #require(NearbyServer(record))
        let setup = ServerSetup(directory: directory, identityClient: client)
        client.answers[studio] = .failure(.unreachable)
        await setup.check(hint.address, installationID: hint.id)
        #expect(setup.problem == .identity(.unreachable, hint.address))
        client.answers[studio] = .success(identity("Wrong"))
        await setup.check()
        #expect(setup.problem == .identityMismatch)
        #expect(setup.add() == nil)
        let valid = identity("Library", id: hint.id)
        client.answers[studio] = .success(valid)
        await setup.check(hint.address, installationID: hint.id)
        #expect(setup.step == .confirm(hint.address, valid))
        #expect(directory.servers.isEmpty)
        let saved = try #require(setup.add())
        let second = ServerSetup(directory: directory, identityClient: client)
        let local = try #require(NearbyServer(NWTXTRecord(fields)))
        client.answers[local.address.description] = .success(valid)
        await second.check(local.address, installationID: local.id)
        #expect(second.problem == .alreadyAdded(saved))
        #expect(directory.servers == [saved])
    }

    @Test func scansOnlyOriginsAndWaitsForConfirmation() async {
        let setup = ServerSetup(directory: directory, identityClient: client)
        for code in ["ABC123", studio + "/pair?code=123456", "https://user:pass@host", "http://public.org"] {
            await setup.checkCode(code)
            #expect(setup.problem == .invalidCode)
            #expect(setup.addressText.isEmpty)
        }
        let valid = identity("Library")
        client.answers[studio] = .success(valid)
        await setup.checkCode(studio)
        #expect(setup.step == .confirm(address(studio), valid))
        #expect(directory.servers.isEmpty)
    }
}
