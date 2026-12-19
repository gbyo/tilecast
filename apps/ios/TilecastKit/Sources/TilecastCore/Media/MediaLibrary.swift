import Foundation
import OpenAPIRuntime
import TilecastAPI
import TilecastClient

public typealias MediaAsset = Components.Schemas.Asset
public typealias MediaFolder = Components.Schemas.ContentFolder
public typealias MediaAccess = Components.Schemas.MyAccess

/// Why a media library request did not complete. The cases are what a
/// person can act on; the app maps each one to localized text.
public enum MediaLibraryError: Error, Equatable, Sendable {
    /// No credential, or the Server refused it. Sign in again.
    case unauthenticated
    /// The account cannot do this.
    case forbidden
    /// The item is gone or outside the account's content access.
    case notFound
    /// The Server refused the change because of the item's state, for
    /// example an item that a playlist or Layout still uses.
    case inUse
    /// The Server refused the input.
    case invalid
    /// The Server could not be reached or could not answer now.
    case unavailable
    /// The Server answered in a form this client does not understand.
    case unexpectedResponse

    init(status: Int) {
        switch status {
        case 401: self = .unauthenticated
        case 403: self = .forbidden
        case 404: self = .notFound
        case 409: self = .inUse
        case 400, 413, 422: self = .invalid
        default: self = status >= 500 || status == 429 ? .unavailable : .unexpectedResponse
        }
    }

    init(thrown error: any Error) {
        var underlying: any Error = error
        if let client = error as? ClientError { underlying = client.underlyingError }
        switch underlying {
        case let error as MediaLibraryError: self = error
        case NativeAuthError.unauthenticated: self = .unauthenticated
        case is DecodingError: self = .unexpectedResponse
        default: self = .unavailable
        }
    }
}

/// What the library shows: the same filters as Studio's Media page.
public struct MediaQuery: Equatable, Hashable, Sendable {
    public enum Kind: String, CaseIterable, Sendable {
        /// Images and videos, Studio's default.
        case media, image, video, widget
    }

    public enum Sort: String, CaseIterable, Sendable {
        case updated, newest, oldest, name
    }

    public var search = ""
    public var kind: Kind? = .media
    public var sort: Sort = .updated
    public var folderID: String?
    public var archived = false

    public init(search: String = "", kind: Kind? = .media, sort: Sort = .updated, folderID: String? = nil, archived: Bool = false) {
        self.search = search
        self.kind = kind
        self.sort = sort
        self.folderID = folderID
        self.archived = archived
    }
}

/// One page of the library.
public struct MediaPage: Sendable {
    public var items: [MediaAsset]
    public var total: Int
    public var page: Int
    public var hasMore: Bool
}

/// The media library through the generated client and the native
/// credential. The Server filters every list by the account's content
/// access and authorizes every change; the client only presents.
///
/// Archive and restore are atomic on the Server. Archive refuses an item
/// that is still in use, so a refusal leaves the whole selection active.
public struct MediaLibrary: Sendable {
    /// Larger thumbnails are not read: a thumbnail is a small generated image.
    public static let thumbnailLimit = 4 * 1024 * 1024
    public static let pageSize = 48

    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public init(session: NativeAuthSession) {
        client = session.makeClient()
    }

    public func list(_ query: MediaQuery, page: Int = 1) async throws(MediaLibraryError) -> MediaPage {
        let search = query.search.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = Operations.ListAssets.Input.Query(
            page: page,
            pageSize: Self.pageSize,
            search: search.isEmpty ? nil : search,
            _type: query.kind.flatMap { .init(rawValue: $0.rawValue) },
            sort: .init(rawValue: query.sort.rawValue),
            archived: query.archived ? true : nil,
            folderId: query.folderID
        )
        let output: Operations.ListAssets.Output
        do { output = try await client.listAssets(query: input) } catch { throw MediaLibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            let list = body.data
            return MediaPage(items: list.items, total: list.total, page: list.page,
                             hasMore: list.page * list.pageSize < list.total)
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }

    public func asset(id: String) async throws(MediaLibraryError) -> MediaAsset {
        let output: Operations.GetAsset.Output
        do { output = try await client.getAsset(path: .init(id: id)) } catch { throw MediaLibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            return body.data
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }

    public func folders() async throws(MediaLibraryError) -> [MediaFolder] {
        let output: Operations.ListContentFolders.Output
        do { output = try await client.listContentFolders() } catch { throw MediaLibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            return body.data
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }

    /// The signed-in account's capabilities, to choose which actions to
    /// offer. The Server still decides every request.
    public func access() async throws(MediaLibraryError) -> MediaAccess {
        let output: Operations.GetMyAccess.Output
        do { output = try await client.getMyAccess() } catch { throw MediaLibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            return body.data
        case .unauthorized: throw .unauthenticated
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }

    /// The thumbnail or video poster bytes, at most `thumbnailLimit`.
    public func thumbnail(id: String) async throws(MediaLibraryError) -> Data {
        do {
            let output = try await client.getAssetThumbnail(path: .init(id: id))
            switch output {
            case .ok(let ok):
                guard case .binary(let body) = ok.body else { throw MediaLibraryError.unexpectedResponse }
                return try await Data(collecting: body, upTo: Self.thumbnailLimit)
            case .undocumented(let status, _): throw MediaLibraryError(status: status)
            }
        } catch let error as MediaLibraryError {
            throw error
        } catch {
            throw MediaLibraryError(thrown: error)
        }
    }

    public func rename(id: String, name: String, description: String) async throws(MediaLibraryError) -> MediaAsset {
        let output: Operations.UpdateAsset.Output
        do {
            output = try await client.updateAsset(path: .init(id: id), body: .json(.init(name: name, description: description)))
        } catch {
            throw MediaLibraryError(thrown: error)
        }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            return body.data
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }

    /// Archives the items together, or none of them.
    public func archive(ids: [String]) async throws(MediaLibraryError) -> Int {
        let output: Operations.ArchiveAssets.Output
        do { output = try await client.archiveAssets(body: .json(.init(assetIds: ids))) } catch { throw MediaLibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            return body.data.updated
        case .conflict: throw .inUse
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }

    public func restore(ids: [String]) async throws(MediaLibraryError) -> Int {
        let output: Operations.RestoreAssets.Output
        do { output = try await client.restoreAssets(body: .json(.init(assetIds: ids))) } catch { throw MediaLibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            return body.data.updated
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }

    /// Returns a failed item to the processing queue.
    public func retry(id: String) async throws(MediaLibraryError) -> MediaAsset {
        let output: Operations.RetryAssetProcessing.Output
        do { output = try await client.retryAssetProcessing(path: .init(id: id)) } catch { throw MediaLibraryError(thrown: error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unexpectedResponse }
            return body.data
        case .undocumented(let status, _): throw MediaLibraryError(status: status)
        }
    }
}

extension MediaAsset {
    /// Still being uploaded or processed: the library reads again soon.
    public var isProcessing: Bool {
        switch processingStatus {
        case .uploading, .uploaded, .queued, .inspecting, .processing: true
        default: false
        }
    }
}
