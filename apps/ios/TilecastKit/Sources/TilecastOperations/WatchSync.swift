import Foundation
import TilecastClient

/// What the iPhone tells the Watch about its servers, in the
/// WatchConnectivity application context. It carries no credential: the
/// Watch gets its own grant through `WatchDelegation`.
public struct WatchContext: Codable, Equatable, Sendable {
    public struct Server: Codable, Hashable, Sendable, Identifiable {
        public var id: UUID
        public var installationID: UUID
        public var name: String
        /// The verified server address. The Watch applies the same address
        /// policy before it uses it.
        public var url: URL
        /// False after an explicit sign-out on the iPhone. The Watch then
        /// discards its own credential for this server.
        public var signedIn: Bool

        public init(id: UUID, installationID: UUID, name: String, url: URL, signedIn: Bool) {
            self.id = id
            self.installationID = installationID
            self.name = name
            self.url = url
            self.signedIn = signedIn
        }
    }

    public var servers: [Server]
    public var selectedServerID: UUID?
    /// Favorites that the Watch sent earlier, kept so a reinstalled Watch
    /// app gets them back. Keyed by server ID.
    public var favorites: [UUID: Favorites]
    /// The latest summaries that the iPhone read.
    public var snapshots: [FleetSnapshot]

    public init(servers: [Server], selectedServerID: UUID?, favorites: [UUID: Favorites], snapshots: [FleetSnapshot]) {
        self.servers = servers
        self.selectedServerID = selectedServerID
        self.favorites = favorites
        self.snapshots = snapshots
    }

    public static let key = "tilecast.watch.context"

    public func encoded() throws -> [String: Any] {
        [Self.key: try OperationsCoding.encoder().encode(self)]
    }

    public init?(applicationContext: [String: Any]) {
        guard let data = applicationContext[Self.key] as? Data,
              let value = try? OperationsCoding.decoder().decode(WatchContext.self, from: data) else { return nil }
        self = value
    }
}

/// The immediate messages between the Watch and the iPhone. Every one needs
/// a reachable counterpart; none is queued for later delivery.
public enum WatchMessage: Codable, Sendable {
    /// The Watch asks for a delegated grant. It carries the PKCE challenge
    /// only; the verifier stays on the Watch.
    case delegationRequest(serverID: UUID, installationID: UUID, codeChallenge: String)
    /// The iPhone's answer: a single-use code for the Watch to redeem.
    case delegationCode(code: String, expiresAt: Date)
    /// A relayed operational request, encoded as `RelayRequest`.
    case relay(Data)
    /// The answer to a relayed request, encoded as `RelayResponse`.
    case relayResponse(Data)
    case replyChunk(WatchReplyChunk)
    case replyChunkRequest(id: UUID, offset: Int)
    case failed(OperationsError)

    public func encoded() throws -> Data {
        let encoder = OperationsCoding.encoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return try encoder.encode(self)
    }

    public init(data: Data) throws {
        self = try OperationsCoding.decoder().decode(WatchMessage.self, from: data)
    }
}

/// The favorites that the Watch sends to the iPhone with `transferUserInfo`.
/// They are a preference, not a command, so a deferred transfer is right.
public struct FavoritesUpdate: Codable, Equatable, Sendable {
    public var serverID: UUID
    public var favorites: Favorites

    public init(serverID: UUID, favorites: Favorites) {
        self.serverID = serverID
        self.favorites = favorites
    }

    public static let key = "tilecast.watch.favorites"

    public func userInfo() throws -> [String: Any] {
        [Self.key: try OperationsCoding.encoder().encode(self)]
    }

    public init?(userInfo: [String: Any]) {
        guard let data = userInfo[Self.key] as? Data,
              let value = try? OperationsCoding.decoder().decode(FavoritesUpdate.self, from: data) else { return nil }
        self = value
    }
}

/// The iPhone's request for a Watch grant.
public struct WatchDelegationClient: Sendable {
    private let client: Client

    public init(session: NativeAuthSession) {
        client = session.makeClient()
    }

    public init(client: Client) {
        self.client = client
    }

    /// Asks the Server for a single-use delegation code bound to the Watch's
    /// PKCE challenge. Only the iPhone's own native credential can do this.
    public func delegate(codeChallenge: String) async throws(OperationsError) -> (code: String, expiresAt: Date) {
        let output: Operations.CreateWatchDelegation.Output
        do {
            output = try await client.createWatchDelegation(body: .json(.init(codeChallenge: codeChallenge, codeChallengeMethod: .s256)))
        } catch {
            throw OperationsError(thrown: error)
        }
        switch output {
        case .created(let created):
            guard let data = try? created.body.json.data else { throw .unexpectedResponse }
            return (data.code, data.expiresAt)
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .unprocessableContent: throw .invalid
        case .tooManyRequests: throw .rateLimited
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }
}

/// A bounded immediate-message reply. Each chunk stays below the WCSession
/// message ceiling even after JSON/base64 encoding.
public struct WatchReplyChunk: Codable, Sendable {
    public static let chunkBytes = 32 * 1024
    public static let maximumBytes = 2 * 1024 * 1024
    public let id: UUID
    public let offset: Int
    public let total: Int
    public let bytes: Data

    public init?(id: UUID, data: Data, offset: Int) {
        guard !data.isEmpty, data.count <= Self.maximumBytes,
              offset >= 0, offset < data.count, offset % Self.chunkBytes == 0 else { return nil }
        self.id = id
        self.offset = offset
        total = data.count
        bytes = data.subdata(in: offset..<min(offset + Self.chunkBytes, data.count))
    }

    public func isValid(id: UUID, offset: Int, total: Int) -> Bool {
        self.id == id && self.offset == offset && self.total == total
            && total > 0 && total <= Self.maximumBytes && offset >= 0 && offset < total
            && bytes.count == min(Self.chunkBytes, total - offset)
    }
}
