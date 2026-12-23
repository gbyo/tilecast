import Foundation

/// A recommendation, not a compatibility gate. Bridge capability negotiation
/// and the installation API version still determine whether features work.
public struct ServerUpdateRecommendation: Equatable, Sendable {
    public let serverID: UUID
    public let installationID: UUID
    public let serverVersion: String
    public let appVersion: String
    public let hasSystemUpdates: Bool
    /// The Studio page for updates, as the Server named it. Nil when the
    /// Server did not name one: the app then offers the upgrade guide.
    public var updatesPath: String?

    public init?(serverID: UUID, installationID: UUID, serverVersion: String, appVersion: String) {
        guard let server = Self.releaseLine(serverVersion),
              let app = Self.releaseLine(appVersion),
              server.lexicographicallyPrecedes(app) else { return nil }
        self.serverID = serverID
        self.installationID = installationID
        self.serverVersion = serverVersion
        self.appVersion = appVersion
        // Managed and Container have a shared System > Updates page from 1.6.
        self.hasSystemUpdates = !server.lexicographicallyPrecedes([1, 6, 0])
    }

    /// Unknown/development versions are not evidence that an upgrade is needed.
    /// Compare the numeric release line, not build metadata or beta ordering.
    static func releaseLine(_ value: String) -> [Int]? {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 1 || (parts.count == 2 && parts[1].hasPrefix("beta.") &&
              Int(parts[1].dropFirst(5)).map({ $0 > 0 }) == true) else { return nil }
        let components = parts[0].split(separator: ".", omittingEmptySubsequences: false)
        guard (2...3).contains(components.count) else { return nil }
        var result: [Int] = []
        for component in components {
            guard !component.isEmpty, component.utf8.allSatisfy({ (48...57).contains($0) }),
                  let number = Int(component) else { return nil }
            result.append(number)
        }
        if result.count == 2 { result.append(0) }
        return result
    }

    /// A changed installation or release pair is eligible for a new notice.
    public var dismissalKey: String {
        "server-update-dismissed.\(serverID.uuidString).\(installationID.uuidString)"
    }

    public var dismissalValue: String { "\(serverVersion)|\(appVersion)" }
}
