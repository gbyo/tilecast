import Foundation

/// A link into the Watch app, such as `tilecast-watch://screen/<id>?installation=<uuid>`.
/// The hosts name Watch pages, not Studio routes: `home`, `screen-list`,
/// `recent-activity`, `screen`, `group`, and `deployment`.
/// Complications and widgets name the installation they were configured
/// for, so a link never opens a screen on another server. A link without
/// an installation opens the selected server's fleet only.
public struct WatchLink: Hashable, Sendable {
    public enum Destination: Hashable, Sendable {
        case fleet
        case screens
        case screen(String)
        case group(String)
        case activity
        case deployment(String)
    }

    public static let scheme = "tilecast-watch"

    public var destination: Destination
    public var installationID: UUID?

    public init(_ destination: Destination, installationID: UUID?) {
        self.destination = destination
        self.installationID = installationID
    }

    public var url: URL {
        var components = URLComponents()
        components.scheme = Self.scheme
        switch destination {
        case .fleet: components.host = "home"
        case .screens: components.host = "screen-list"
        case .activity: components.host = "recent-activity"
        case .screen(let id): components.host = "screen"; components.path = "/" + id
        case .group(let id): components.host = "group"; components.path = "/" + id
        case .deployment(let id): components.host = "deployment"; components.path = "/" + id
        }
        if let installationID {
            components.queryItems = [URLQueryItem(name: "installation", value: installationID.uuidString.lowercased())]
        }
        return components.url ?? URL(string: "\(Self.scheme)://home")!
    }

    public init?(url: URL) {
        guard url.scheme == Self.scheme, let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let installation = components.queryItems?.first { $0.name == "installation" }?.value.flatMap(UUID.init(uuidString:))
        let parts = components.path.split(separator: "/").map(String.init)
        let id = parts.count == 1 ? parts[0] : nil
        if let id, id.count > 128 || !id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) { return nil }
        switch (components.host, id) {
        case ("home", nil): destination = .fleet
        case ("screen-list", nil): destination = .screens
        case ("recent-activity", nil): destination = .activity
        case ("screen", let id?): destination = .screen(id)
        case ("group", let id?): destination = .group(id)
        case ("deployment", let id?): destination = .deployment(id)
        default: return nil
        }
        // A link to one object needs its installation.
        if id != nil, installation == nil { return nil }
        installationID = installation
    }
}
