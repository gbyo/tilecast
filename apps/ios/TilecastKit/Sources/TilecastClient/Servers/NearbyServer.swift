import Foundation
import Network
import Observation

/// An unverified hint. Never use it to update a profile or open Studio.
public struct NearbyServer: Identifiable, Equatable, Sendable {
    public let id: UUID
    public let address: ServerAddress
    private let hasStudioOrigin: Bool

    init?(_ record: NWTXTRecord) {
        guard record.data.count <= 1300,
              record["api-version"] == "v1", record["path"] == "/api/v1/system/identity",
              let rawID = record["installation-id"], rawID.utf8.count == 36,
              let id = UUID(uuidString: rawID),
              let base = record["base-url"], base.utf8.count <= 246,
              let player = ServerAddressPolicy.explicitOrigin(base) else { return nil }
        self.id = id
        hasStudioOrigin = record.getEntry(for: "studio-url") != nil
        if hasStudioOrigin {
            guard let value = record["studio-url"], value.utf8.count <= 244,
                  let studio = ServerAddressPolicy.explicitOrigin(value), studio.scheme == "https" else { return nil }
            address = studio
        } else {
            address = player
        }
    }

    /// NetworkBrowser delivers complete snapshots, including removals.
    static func snapshot(_ records: some Sequence<NWTXTRecord>) -> [NearbyServer] {
        var servers: [UUID: NearbyServer] = [:]
        for record in records.prefix(256) {
            guard let server = NearbyServer(record) else { continue }
            if let current = servers[server.id], current.rank <= server.rank { continue }
            servers[server.id] = server
        }
        return servers.values.sorted { $0.address.description < $1.address.description }
    }

    private var rank: (Int, String) {
        (hasStudioOrigin ? 0 : address.isLocalCleartext ? 2 : 1, address.description)
    }
}

@MainActor
@Observable
public final class NearbyBrowser {
    public enum Status { case searching, denied, unavailable }
    public private(set) var status: Status = .searching
    public private(set) var servers: [NearbyServer] = []
    private var generation = 0

    public init() {}

    public func browse() async {
        generation += 1
        let current = generation
        status = .searching
        servers = []
        let browser = NetworkBrowser(for: .bonjour("_tilecast._tcp", domain: "local.", includeTxtRecord: true))
            .onStateUpdate { [weak self] _, state in
                guard let self, generation == current else { return }
                switch state {
                case .waiting(let error), .failed(let error):
                    servers = []
                    status = Self.failure(error)
                case .ready: status = .searching
                default: break
                }
            }
        defer {
            if current == generation {
                generation += 1
                servers = []
            }
        }
        do {
            try await browser.run { endpoints in
                guard current == self.generation, !Task.isCancelled else { return }
                self.servers = NearbyServer.snapshot(endpoints.lazy.map(\.txtRecord))
            }
        } catch {
            if current == generation, !Task.isCancelled, status != .denied {
                status = Self.failure(error)
            }
        }
    }

    static func failure(_ error: any Error) -> Status {
        if case .dns(-65570) = error as? NWError { return .denied } // kDNSServiceErr_PolicyDenied
        return .unavailable
    }
}
