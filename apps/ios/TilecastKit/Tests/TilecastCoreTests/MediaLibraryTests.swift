import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

private let assetID = "8f1c7f5e-3a3b-4a53-9a57-9b1c1f0a7f3e"

private let assetJSON = #"""
{"id":"8f1c7f5e-3a3b-4a53-9a57-9b1c1f0a7f3e","name":"Lobby loop","description":"","type":"video",
"originalFilename":"lobby.mp4","declaredMimeType":"video/mp4","detectedMimeType":"video/mp4",
"sha256":"0000000000000000000000000000000000000000000000000000000000000000","originalSize":1048576,
"metadata":{},"processingStatus":"processing","processingProgress":0.5,
"createdAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-01T10:05:00Z","variants":[],
"playlistUsage":0,"layoutUsage":[],"tags":[],"collectionIds":[]}
"""#

extension StubbedHTTPTests {
    @Suite struct MediaLibraryTests {
        let server = FakeSessionServer()
        let store = InMemoryCredentialStore()

        init() { StubProtocol.reset() }

        func library() async throws -> MediaLibrary {
            let session = NativeAuthSession(
                key: NativeCredentialKey(serverID: UUID(), installationID: UUID()),
                address: address("signage.example.org"), exchanger: server, store: store
            )
            _ = try await session.completeSignIn(code: "c", verifier: "v")
            return MediaLibrary(client: session.makeClient(transport: stubTransport()))
        }

        @Test func listsWithStudiosFiltersAndTheBearerToken() async throws {
            StubProtocol.answer("/api/v1/assets", .init(status: 200, body: #"{"data":{"items":["# + assetJSON + #"],"total":49,"page":1,"pageSize":48}}"#))
            let library = try await library()
            let page = try await library.list(MediaQuery(search: " lobby ", kind: .media, sort: .name, folderID: "f1"))
            #expect(page.items.map(\.name) == ["Lobby loop"])
            #expect(page.hasMore)
            #expect(page.items[0].isProcessing)

            let request = try #require(StubProtocol.requests.last)
            #expect(request.headers["Authorization"]?.hasPrefix("Bearer ") == true)
            let items = URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let query = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
            #expect(query["type"] == "media")
            #expect(query["search"] == "lobby")
            #expect(query["sort"] == "name")
            #expect(query["folderId"] == "f1")
            #expect(query["pageSize"] == "48")
            // Active items are the default; only the archive asks for archived ones.
            #expect(query["archived"] == nil)
        }

        @Test func archiveRefusedForAnItemInUseIsReported() async throws {
            StubProtocol.answer("POST /api/v1/assets/archive", .init(status: 409, body: #"{"error":{"code":"asset_in_use","message":"in use"}}"#))
            let library = try await library()
            await #expect(throws: MediaLibraryError.inUse) {
                _ = try await library.archive(ids: [assetID])
            }
            let request = try #require(StubProtocol.requests.last)
            let body = try #require(request.body)
            let decoded = try JSONSerialization.jsonObject(with: body) as? [String: [String]]
            #expect(decoded == ["assetIds": [assetID]])
        }

        @Test func mapsRefusals() async throws {
            StubProtocol.answer("/api/v1/assets/\(assetID)", .init(status: 404, body: #"{"error":{"code":"asset_not_found","message":"no"}}"#))
            StubProtocol.answer("/api/v1/assets", .init(status: 403, body: #"{"error":{"code":"forbidden","message":"no"}}"#))
            let library = try await library()
            await #expect(throws: MediaLibraryError.notFound) { _ = try await library.asset(id: assetID) }
            await #expect(throws: MediaLibraryError.forbidden) { _ = try await library.list(MediaQuery()) }
        }

        @Test func readsAThumbnailUpToTheLimit() async throws {
            StubProtocol.answer("/api/v1/assets/\(assetID)/thumbnail",
                                .init(status: 200, headers: ["Content-Type": "application/octet-stream"], body: "thumb"))
            let library = try await library()
            #expect(try await library.thumbnail(id: assetID) == Data("thumb".utf8))
        }
    }
}

