import Foundation
import OpenAPIRuntime
import TilecastAPI

/// Studio's navigation catalog as the Server serves it to a client that has
/// not loaded Studio (`GET /api/v1/navigation`).
///
/// The Server builds it from the same route metadata, plugin contributions,
/// and translations that Studio uses, so its identifiers match Studio's live
/// catalog. It adds what the live catalog does not carry: each destination's
/// Studio path, and the native contracts the Server offers.
public struct ServerNavigation: Equatable, Sendable {
    public let catalog: NavigationCatalog
    /// Validated Studio paths by destination identifier. A destination whose
    /// path did not validate has none: it opens through Studio's own catalog.
    public let paths: [String: String]
    /// Native contracts this Server offers, for example `operations`.
    public let features: Set<String>

    public init(catalog: NavigationCatalog, paths: [String: String], features: Set<String>) {
        self.catalog = catalog
        self.paths = paths
        self.features = features
    }

    /// Reads the Server document as untrusted input. The schema is open, so
    /// an unknown placement means More and an unknown feature is ignored by
    /// the caller. A destination that breaks the bridge's lexical rules is
    /// left out rather than shown.
    init(document: Components.Schemas.StudioNavigationCatalog) {
        var seen = Set<String>()
        var paths: [String: String] = [:]
        var groups: [NavigationCatalog.Group] = []
        for group in document.groups.prefix(32) {
            guard NativeBridgeProtocol.isIdentifier(group.id, maximumLength: 64) else { continue }
            let title = group.title.flatMap { NativeBridgeProtocol.isBounded($0, 200) ? $0 : nil }
            var destinations: [NavigationCatalog.Destination] = []
            for item in group.destinations.prefix(64) {
                guard seen.count < NativeBridgeProtocol.maximumDestinations,
                      NativeBridgeProtocol.isIdentifier(item.id, maximumLength: 128),
                      NativeBridgeProtocol.isBounded(item.title, 200),
                      !seen.contains(item.id) else { continue }
                seen.insert(item.id)
                let icon = NativeBridgeProtocol.isIconToken(item.icon) ? item.icon : "plugin"
                destinations.append(.init(id: item.id, title: item.title, icon: icon,
                                          placement: NavigationCatalog.Placement(rawValue: item.placement) ?? .more))
                if DeepLinkPaths.isValid(item.path) { paths[item.id] = item.path }
            }
            if !destinations.isEmpty { groups.append(.init(id: group.id, title: title, destinations: destinations)) }
        }
        self.init(catalog: NavigationCatalog(groups: groups),
                  paths: paths,
                  features: Set(document.features.filter { NativeBridgeProtocol.isIdentifier($0, maximumLength: 64) }))
    }
}

/// What reading the Server catalog produced.
public enum ServerNavigationResult: Equatable, Sendable {
    case available(ServerNavigation)
    /// The Server predates the document. The app uses Studio's live catalog.
    case unsupported
    /// The native credential was refused.
    case unauthenticated
    /// A network failure or a Server error. The app uses Studio's live catalog.
    case unavailable
}

extension ServerNavigation {
    /// Reads the catalog with the native credential. Device languages go in
    /// `Accept-Language`; the account's stored language preference wins on
    /// the Server.
    public static func fetch(with session: NativeAuthSession, languages: [String] = Locale.preferredLanguages) async -> ServerNavigationResult {
        let header = acceptLanguage(languages)
        let output: Operations.GetStudioNavigation.Output
        do {
            output = try await session.makeClient().getStudioNavigation(headers: .init(acceptLanguage: header))
        } catch {
            return .unavailable
        }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { return .unavailable }
            return .available(ServerNavigation(document: body.data))
        case .unauthorized:
            return .unauthenticated
        case .undocumented(let status, _):
            // An older Server has no route; a newer one could answer 405.
            return status == 404 || status == 405 ? .unsupported : .unavailable
        }
    }

    /// At most five tags with descending quality values.
    static func acceptLanguage(_ languages: [String]) -> String? {
        let tags = languages.prefix(5).filter { tag in
            !tag.isEmpty && tag.count <= 35 && tag.unicodeScalars.allSatisfy {
                $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-")
            }
        }
        guard !tags.isEmpty else { return nil }
        return tags.enumerated().map { index, tag in
            index == 0 ? tag : "\(tag);q=\(String(format: "%.1f", max(0.1, 1.0 - Double(index) * 0.2)))"
        }.joined(separator: ",")
    }
}
