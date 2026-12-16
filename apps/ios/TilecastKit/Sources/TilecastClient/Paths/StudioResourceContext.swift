import Foundation

/// The Studio resource that a page shows, as Studio named it in
/// `navigation/state`. Studio sends it only after its own authorized read,
/// so it is a name for the page, never an authorization: opening it again
/// asks the Server.
///
/// The values are untrusted page input. `init` applies the contract's rules,
/// and Studio applies the same rules before it sends.
public struct StudioResource: Hashable, Sendable {
    /// Studio's resource type, such as `screen` or `playlist`. The set is
    /// open: a system integration ignores a type it does not support.
    public let type: String
    /// Unique within one installation only.
    public let id: String
    public let title: String

    /// Nil unless the values are within the contract and `id` is one whole
    /// segment of `path`, which ties the resource to the page that shows it
    /// without the app knowing Studio's routes.
    public init?(type: String, id: String, title: String, path: String) {
        guard Self.isType(type), Self.isIdentifier(id), Self.isTitle(title),
              Self.isSegment(id, of: path) else { return nil }
        self.type = type
        self.id = id
        self.title = title
    }

    /// `^[a-z][a-z0-9-]*$`, at most 40 characters.
    static func isType(_ value: String) -> Bool {
        guard (1...40).contains(value.count), let first = value.unicodeScalars.first, ("a"..."z").contains(first) else { return false }
        return value.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
    }

    /// `^[A-Za-z0-9][A-Za-z0-9._:-]*$`, at most 128 characters.
    static func isIdentifier(_ value: String) -> Bool {
        guard (1...128).contains(value.count), let first = value.unicodeScalars.first, isAlphanumeric(first) else { return false }
        return value.unicodeScalars.allSatisfy { isAlphanumeric($0) || "._:-".unicodeScalars.contains($0) }
    }

    /// Display text of at most 200 characters that names no Tilecast
    /// credential.
    static func isTitle(_ value: String) -> Bool {
        guard !value.isEmpty, value.unicodeScalars.count <= 200 else { return false }
        let lowered = value.lowercased()
        return !credentialPrefixes.contains { lowered.contains($0) }
    }

    static let credentialPrefixes = ["tca_", "tcr_", "tc_device_", "tc_pair"]

    private static func isSegment(_ id: String, of path: String) -> Bool {
        path.prefix { $0 != "?" && $0 != "#" }
            .split(separator: "/", omittingEmptySubsequences: false)
            .contains { String($0).removingPercentEncoding == id }
    }

    private static func isAlphanumeric(_ scalar: Unicode.Scalar) -> Bool {
        ("a"..."z").contains(scalar) || ("A"..."Z").contains(scalar) || ("0"..."9").contains(scalar)
    }
}

/// What the system integrations of one Studio page share: Handoff, Quick
/// Notes, and on-device search. It holds the installation, a Studio path
/// that Studio reported and that a deep link may open, a title, and the
/// resource the page shows, if any. It holds no credential, cookie, page
/// content, or screenshot.
///
/// The app makes no Studio path. Continuing the context goes through
/// `StudioHost.open(_:)`, which verifies the installation and lets Studio
/// and the Server decide what the account may see.
public struct StudioResourceContext: Hashable, Sendable {
    public let installationID: UUID
    /// The canonical Studio destination. It passed `DeepLinkPaths.isValid`.
    public let path: String
    public let title: String
    public let resource: StudioResource?

    /// Nil when the path is not one a deep link may open. The resource must
    /// belong to the same path.
    public init?(installationID: UUID, path: String, title: String, resource: StudioResource?) {
        guard DeepLinkPaths.isValid(path), !title.isEmpty else { return nil }
        if let resource {
            guard StudioResource(type: resource.type, id: resource.id, title: resource.title, path: path) != nil else { return nil }
        }
        self.installationID = installationID
        self.path = path
        self.title = resource?.title ?? String(title.prefix(200))
        self.resource = resource
    }

    /// Stable for the same page across devices and launches, and unique
    /// across installations, because resource identifiers are unique within
    /// one installation only. The system uses it to recognize an activity it
    /// saw before, for example a Quick Note's link.
    public var persistentIdentifier: String {
        let installation = installationID.uuidString.lowercased()
        if let resource { return "\(installation)/\(resource.type)/\(resource.id)" }
        return "\(installation)/path\(path)"
    }

    /// The Handoff activity for this page.
    public var activity: StudioActivity? {
        StudioActivity(kind: .studio, installationID: installationID, path: path, title: title)
    }

    /// The browser address on the verified server origin, for a Mac or for
    /// a device without the app. Nil when the two do not form a URL on that
    /// origin.
    public func webpageURL(on address: ServerAddress) -> URL? {
        address.url(forPath: path)
    }
}
