import Foundation

/// A Handoff activity that continues viewing a Tilecast page on another
/// device: in the iPhone or iPad app, which registers the activity types, or
/// on a Mac in the browser, through the activity's web page URL.
///
/// It carries the installation, a Studio path that the Server named, and a
/// title. It never carries a credential, a cookie, a screenshot, or other
/// operational data, and continuing it only opens a page: it never acts.
public struct StudioActivity: Equatable, Sendable {
    public enum Kind: String, CaseIterable, Sendable {
        case fleet, screen, group, incidents, deployment
        /// A Studio page that the iPhone or iPad app shows.
        case studio

        /// The `NSUserActivity` type. Each one is listed in the
        /// `NSUserActivityTypes` of the apps that continue it.
        public var activityType: String { "org.tilecast.activity.\(rawValue)" }
    }

    /// Every activity type, for registration checks.
    public static let activityTypes = Kind.allCases.map(\.activityType)

    static let installationKey = "installation"
    static let pathKey = "path"

    public let kind: Kind
    public let installationID: UUID
    /// A same-origin Studio path. It passed `DeepLinkPaths.isValid`.
    public let path: String
    public let title: String

    /// Nil when the path is not one a deep link may open.
    public init?(kind: Kind, installationID: UUID, path: String, title: String) {
        guard DeepLinkPaths.isValid(path) else { return nil }
        self.kind = kind
        self.installationID = installationID
        self.path = path
        self.title = title
    }

    /// Reads an activity that another device sent. Anything unexpected
    /// gives nil, and the receiver opens nothing.
    public init?(activityType: String, userInfo: [AnyHashable: Any]?) {
        guard let kind = Kind.allCases.first(where: { $0.activityType == activityType }),
              let installation = (userInfo?[Self.installationKey] as? String).flatMap(UUID.init(uuidString:)),
              let path = userInfo?[Self.pathKey] as? String else { return nil }
        self.init(kind: kind, installationID: installation, path: path, title: "")
    }

    public var userInfo: [String: String] {
        [Self.installationKey: installationID.uuidString.lowercased(), Self.pathKey: path]
    }

    /// The browser address for the Mac: the verified server origin and the
    /// path. Nil when the two do not form a URL on that origin.
    public func webpageURL(on address: ServerAddress) -> URL? {
        address.url(forPath: path)
    }
}
