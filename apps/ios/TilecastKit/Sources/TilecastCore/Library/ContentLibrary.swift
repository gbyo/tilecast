import Foundation
import OpenAPIRuntime
import TilecastAPI
import TilecastClient

public typealias Playlist = Components.Schemas.Playlist
public typealias LayoutSummary = Components.Schemas.LayoutSummary
public typealias LayoutDetail = Components.Schemas.Layout
public typealias Schedule = Components.Schemas.Schedule
public typealias AccountAccessDocument = Components.Schemas.MyAccess

/// One page of a library list.
public struct LibraryPage<Item: Sendable>: Sendable {
    public var items: [Item]
    public var total: Int
    public var page: Int
    public var hasMore: Bool

    public init(items: [Item], total: Int, page: Int, pageSize: Int) {
        self.items = items
        self.total = total
        self.page = page
        hasMore = page * pageSize < total
    }
}

/// What a publish request did. The Server publishes, or, when the content
/// is under editorial review, submits it for review instead.
public enum PublishOutcome: Equatable, Sendable {
    case published
    case submittedForReview
}

/// Playlists, Layouts, and schedules through the generated client and the
/// native credential, for the native browsers. Authoring stays in Studio:
/// this reads summaries and details, and sends only the whole-item actions
/// that Studio's lists also offer. The Server authorizes every request.
///
/// Publish sends the draft revision the person saw. A `conflict` means the
/// draft changed since; the caller reads again and never publishes again by
/// itself.
public struct ContentLibrary: Sendable {
    public static let pageSize = 50

    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public init(session: NativeAuthSession) {
        client = session.makeClient()
    }

    /// The signed-in account's capabilities, to choose which actions to
    /// offer. The Server still decides every request.
    public func access() async throws(LibraryError) -> AccountAccessDocument {
        let output: Operations.GetMyAccess.Output
        do { output = try await client.getMyAccess() } catch { throw LibraryError(thrown: error) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    // MARK: Playlists

    public func playlists(search: String, page: Int = 1) async throws(LibraryError) -> LibraryPage<Playlist> {
        let output: Operations.ListPlaylists.Output
        do {
            output = try await client.listPlaylists(query: .init(search: trimmed(search), page: page, pageSize: Self.pageSize))
        } catch { throw LibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            let list = try json { try ok.body.json.data }
            return LibraryPage(items: list.items, total: list.total, page: list.page, pageSize: list.pageSize)
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    public func playlist(id: String) async throws(LibraryError) -> Playlist {
        let output: Operations.GetPlaylist.Output
        do { output = try await client.getPlaylist(path: .init(id: id)) } catch { throw LibraryError(thrown: error) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    public func publishPlaylist(id: String, draftRevision: Int64) async throws(LibraryError) -> PublishOutcome {
        let output: Operations.PublishPlaylist.Output
        do {
            output = try await client.publishPlaylist(path: .init(id: id), body: .json(.init(expectedDraftRevision: Int(draftRevision))))
        } catch {
            if let outcome = Self.publishOutcome(answeredBy: error) { return outcome }
            throw LibraryError(thrown: error)
        }
        switch output {
        case .created: return .published
        case .accepted: return .submittedForReview
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .conflict: throw .conflict
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    /// The Server answered the publish, and only its body could not be
    /// read. The status says what happened, and the app never reads the
    /// body, so the publish is not reported as a failure: sending it again
    /// would publish a newer draft.
    static func publishOutcome(answeredBy error: any Error) -> PublishOutcome? {
        switch (error as? ClientError)?.response?.status {
        case .created: .published
        case .accepted: .submittedForReview
        default: nil
        }
    }

    public func duplicatePlaylist(id: String) async throws(LibraryError) -> Playlist {
        let output: Operations.DuplicatePlaylist.Output
        do { output = try await client.duplicatePlaylist(path: .init(id: id)) } catch { throw LibraryError(thrown: error) }
        switch output {
        case .created(let created): return try json { try created.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .conflict: throw .conflict
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    // MARK: Layouts

    public func layouts(search: String, page: Int = 1) async throws(LibraryError) -> LibraryPage<LayoutSummary> {
        let output: Operations.ListLayouts.Output
        do {
            output = try await client.listLayouts(query: .init(search: trimmed(search), page: page, pageSize: Self.pageSize))
        } catch { throw LibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            let list = try json { try ok.body.json.data }
            return LibraryPage(items: list.items, total: list.total, page: list.page, pageSize: list.pageSize)
        case .unauthorized: throw .unauthenticated
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    public func layout(id: String) async throws(LibraryError) -> LayoutDetail {
        let output: Operations.GetLayout.Output
        do { output = try await client.getLayout(path: .init(id: id)) } catch { throw LibraryError(thrown: error) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    public func publishLayout(id: String, draftRevision: Int64) async throws(LibraryError) -> PublishOutcome {
        let output: Operations.PublishLayout.Output
        do {
            output = try await client.publishLayout(path: .init(id: id), body: .json(.init(expectedDraftRevision: Int(draftRevision))))
        } catch {
            if let outcome = Self.publishOutcome(answeredBy: error) { return outcome }
            throw LibraryError(thrown: error)
        }
        switch output {
        case .created: return .published
        case .accepted: return .submittedForReview
        case .conflict: throw .conflict
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    public func duplicateLayout(id: String) async throws(LibraryError) -> LayoutDetail {
        let output: Operations.DuplicateLayout.Output
        do { output = try await client.duplicateLayout(path: .init(id: id)) } catch { throw LibraryError(thrown: error) }
        switch output {
        case .created(let created): return try json { try created.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    /// The frozen preview image Studio captured from the Layout editor, at
    /// most `previewLimit` bytes. Nil when the Layout has none.
    public func layoutPreview(id: String) async throws(LibraryError) -> Data? {
        do {
            switch try await client.getLayoutPreviewImage(path: .init(id: id)) {
            case .ok(let ok):
                let body: HTTPBody = switch ok.body {
                case .jpeg(let body), .binary(let body): body
                }
                return try await Data(collecting: body, upTo: Self.previewLimit)
            case .notFound: return nil
            case .undocumented(let status, _): throw LibraryError(status: status)
            }
        } catch let error as LibraryError {
            throw error
        } catch {
            throw LibraryError(thrown: error)
        }
    }

    public static let previewLimit = 2 * 1024 * 1024

    // MARK: Schedules

    public func schedules(search: String, page: Int = 1) async throws(LibraryError) -> LibraryPage<Schedule> {
        let output: Operations.ListSchedules.Output
        do {
            output = try await client.listSchedules(query: .init(search: trimmed(search), page: page, pageSize: Self.pageSize))
        } catch { throw LibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            let list = try json { try ok.body.json.data }
            return LibraryPage(items: list.items, total: list.total, page: list.page, pageSize: list.pageSize)
        case .badRequest: throw .invalid
        case .unauthorized: throw .unauthenticated
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    public func schedule(id: String) async throws(LibraryError) -> Schedule {
        let output: Operations.GetSchedule.Output
        do { output = try await client.getSchedule(path: .init(id: id)) } catch { throw LibraryError(thrown: error) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .undocumented(let status, _): throw LibraryError(status: status)
        }
    }

    /// Turns a schedule on or off. Both requests set a state, so repeating
    /// one after an unclear failure is safe.
    public func setSchedule(id: String, enabled: Bool) async throws(LibraryError) -> Schedule {
        do {
            if enabled {
                switch try await client.enableSchedule(path: .init(id: id)) {
                case .ok(let ok): return try ok.body.json.data
                case .undocumented(let status, _): throw LibraryError(status: status)
                }
            } else {
                switch try await client.disableSchedule(path: .init(id: id)) {
                case .ok(let ok): return try ok.body.json.data
                case .undocumented(let status, _): throw LibraryError(status: status)
                }
            }
        } catch let error as LibraryError {
            throw error
        } catch {
            throw LibraryError(thrown: error)
        }
    }

    // MARK: Helpers

    private func trimmed(_ search: String) -> String? {
        let value = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }

    private func json<Value>(_ read: () throws -> Value) throws(LibraryError) -> Value {
        do { return try read() } catch { throw .unexpectedResponse }
    }
}
