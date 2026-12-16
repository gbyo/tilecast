import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

private let playlistID = "5b0b6c8e-1d2f-4a7c-9a10-3c2d4e5f6a7b"
private let scheduleID = "0c9d8e7f-6a5b-4c3d-8e1f-2a3b4c5d6e7f"

/// A list row as the Server sends it: no usage, and null dataSourceIds.
private let playlistRowJSON = #"""
{"id":"5b0b6c8e-1d2f-4a7c-9a10-3c2d4e5f6a7b","name":"Lobby","description":"","revision":3,
"draftRevision":4,"publishedRevision":3,"hasUnpublishedChanges":true,
"createdAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-01T10:05:00Z","items":[],"itemCount":2,
"warnings":[],"layoutUsage":[],"previewItems":[],"dataSourceIds":null,"sourceType":"static"}
"""#

private let playlistDetailJSON = #"""
{"id":"5b0b6c8e-1d2f-4a7c-9a10-3c2d4e5f6a7b","name":"Lobby","description":"","revision":3,
"draftRevision":4,"publishedRevision":3,"hasUnpublishedChanges":true,
"createdAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-01T10:05:00Z","items":[],"itemCount":0,
"warnings":[],"layoutUsage":[],
"usage":{"screens":[{"id":"6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d","name":"Front desk"}],"schedules":[],"campaigns":[]},
"dataSourceIds":[],"sourceType":"static"}
"""#

private let submissionJSON = #"""
{"id":"9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b","contentType":"playlist",
"contentId":"5b0b6c8e-1d2f-4a7c-9a10-3c2d4e5f6a7b","workingRevision":4,"snapshot":{},
"snapshotSha256":"0000000000000000000000000000000000000000000000000000000000000000",
"submittedAt":"2026-12-01T10:06:00Z","status":"in_review","reviewRequired":true,
"allowSelfApproval":false,"newerWorkingDraft":false,"affectedScreenCount":2,"affectedLocationCount":0}
"""#

private func scheduleJSON(enabled: Bool) -> String {
    #"""
    {"id":"0c9d8e7f-6a5b-4c3d-8e1f-2a3b4c5d6e7f","name":"Lunch","description":"",
    "playlistId":"5b0b6c8e-1d2f-4a7c-9a10-3c2d4e5f6a7b","playlistName":"Lobby","presentationType":"playlist",
    "type":"weekly","timezone":"America/New_York","priority":0,"specificity":1,"enabled":\#(enabled),
    "dailyStart":"11:00","dailyEnd":"13:00","daysOfWeek":[1,2,3,4,5],
    "targets":[{"type":"screen","id":"6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d","name":"Front desk"}],
    "createdAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-01T10:05:00Z"}
    """#
}

extension StubbedHTTPTests {
    @Suite struct ContentLibraryTests {
        let server = FakeSessionServer()
        let store = InMemoryCredentialStore()

        init() { StubProtocol.reset() }

        func library() async throws -> ContentLibrary {
            let session = NativeAuthSession(
                key: NativeCredentialKey(serverID: UUID(), installationID: UUID()),
                address: address("signage.example.org"), exchanger: server, store: store
            )
            _ = try await session.completeSignIn(code: "c", verifier: "v")
            return ContentLibrary(client: session.makeClient(transport: stubTransport()))
        }

        @Test func readsPlaylistListRowsAndDetails() async throws {
            StubProtocol.answer("/api/v1/playlists", .init(status: 200, body: #"{"data":{"items":["# + playlistRowJSON + #"],"total":51,"page":1,"pageSize":50}}"#))
            StubProtocol.answer("/api/v1/playlists/\(playlistID)", .init(status: 200, body: #"{"data":"# + playlistDetailJSON + "}"))
            let library = try await library()

            let page = try await library.playlists(search: " lob ")
            #expect(page.items.map(\.name) == ["Lobby"])
            #expect(page.items[0].usage == nil)
            #expect(page.hasMore)
            let list = try #require(StubProtocol.requests.first { $0.url.path == "/api/v1/playlists" })
            let items = URLComponents(url: list.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            #expect(items.contains(URLQueryItem(name: "search", value: "lob")))
            #expect(items.contains(URLQueryItem(name: "pageSize", value: "50")))

            let detail = try await library.playlist(id: playlistID)
            #expect(detail.usage?.screens.map(\.name) == ["Front desk"])
        }

        @Test func publishSendsTheDraftRevisionAndReportsReview() async throws {
            StubProtocol.answer("POST /api/v1/playlists/\(playlistID)/publish",
                                .init(status: 202, body: #"{"data":"# + submissionJSON + "}"))
            let library = try await library()
            #expect(try await library.publishPlaylist(id: playlistID, draftRevision: 4) == .submittedForReview)
            let request = try #require(StubProtocol.requests.last)
            let body = try JSONSerialization.jsonObject(with: try #require(request.body)) as? [String: Int]
            #expect(body == ["expectedDraftRevision": 4])
        }

        @Test func aMovedDraftIsAConflictAndIsNotSentAgain() async throws {
            StubProtocol.answer("POST /api/v1/playlists/\(playlistID)/publish",
                                .init(status: 409, body: #"{"error":{"code":"draft_revision_conflict","message":"moved"}}"#))
            let library = try await library()
            await #expect(throws: LibraryError.conflict) {
                _ = try await library.publishPlaylist(id: playlistID, draftRevision: 4)
            }
            #expect(StubProtocol.requests.filter { $0.url.path.hasSuffix("/publish") }.count == 1)
        }

        @Test func turnsAScheduleOffAndReadsItsState() async throws {
            StubProtocol.answer("/api/v1/schedules", .init(status: 200, body: #"{"data":{"items":["# + scheduleJSON(enabled: true) + #"],"total":1,"page":1,"pageSize":50,"defaultTimezone":"UTC"}}"#))
            StubProtocol.answer("POST /api/v1/schedules/\(scheduleID)/disable",
                                .init(status: 200, body: #"{"data":"# + scheduleJSON(enabled: false) + "}"))
            let library = try await library()
            let page = try await library.schedules(search: "")
            #expect(page.items.first?.enabled == true)
            #expect(page.items.first?.daysOfWeek == [1, 2, 3, 4, 5])
            #expect(!page.hasMore)

            let schedule = try await library.setSchedule(id: scheduleID, enabled: false)
            #expect(!schedule.enabled)
        }

        @Test func mapsRefusals() async throws {
            StubProtocol.answer("/api/v1/layouts/\(playlistID)", .init(status: 404, body: #"{"error":{"code":"not_found","message":"no"}}"#))
            StubProtocol.answer("/api/v1/layouts/\(playlistID)/preview-image", .init(status: 404, body: #"{"error":{"code":"not_found","message":"no"}}"#))
            StubProtocol.answer("POST /api/v1/playlists/\(playlistID)/duplicate", .init(status: 403, body: #"{"error":{"code":"forbidden","message":"no"}}"#))
            let library = try await library()
            await #expect(throws: LibraryError.notFound) { _ = try await library.layout(id: playlistID) }
            #expect(try await library.layoutPreview(id: playlistID) == nil)
            await #expect(throws: LibraryError.forbidden) { _ = try await library.duplicatePlaylist(id: playlistID) }
        }
    }
}
