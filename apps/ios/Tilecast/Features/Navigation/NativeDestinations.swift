import SwiftUI
import TilecastCore

/// The native surfaces of the app.
enum NativeSurface: Hashable, Sendable {
    case overview
    case fleet
    case displayGroups
    case media
    case playlists
    case layouts
    case schedules
}

/// The one place where Swift names a Studio destination identifier.
///
/// Each entry maps a destination of the navigation catalog to a native
/// surface, and names the Server feature the surface reads. A destination
/// that is not here, or whose feature the Server does not report, opens in
/// embedded Studio. So does every destination of an older Server, which
/// reports no features. `scripts/check-architecture.sh` fails when another
/// app source names a destination identifier.
enum NativeDestinations {
    private static let surfaces: [String: (surface: NativeSurface, feature: String)] = [
        "overview": (.overview, "operations"),
        "screens": (.fleet, "operations"),
        "groups": (.displayGroups, "operations"),
        "media": (.media, "media"),
        "playlists": (.playlists, "content"),
        "layouts": (.layouts, "content"),
        "schedules": (.schedules, "content"),
    ]

    /// The destinations this Server's features let the app show natively.
    static func available(features: Set<String>) -> Set<String> {
        Set(surfaces.filter { features.contains($0.value.feature) }.keys)
    }

    static func surface(for destinationID: String) -> NativeSurface? {
        surfaces[destinationID]?.surface
    }

    /// A Studio page that belongs to a destination: a resource below the
    /// destination's catalog path, or the destination with a search.
    enum StudioPage {
        case playlist(id: String)
        case layout(id: String)
        case schedule(id: String)
        case mediaSearch(String)
        /// Studio's Activity page, which the native Overview links to.
        case activity
    }

    /// The path of a Studio page from the Server's catalog. Nil when the
    /// catalog has no such destination for this account.
    static func path(_ page: StudioPage, in navigation: NativeNavigationModel) -> String? {
        func below(_ destinationID: String, _ id: String) -> String? {
            var allowed = CharacterSet.urlPathAllowed
            allowed.remove("/")
            guard let base = navigation.path(for: destinationID),
                  let segment = id.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
            return base + "/" + segment
        }
        switch page {
        case .playlist(let id): return below("playlists", id)
        case .layout(let id): return below("layouts", id)
        case .schedule(let id): return below("schedules", id)
        case .activity: return navigation.path(for: "activity")
        case .mediaSearch(let text):
            guard let base = navigation.path(for: "media") else { return nil }
            var components = URLComponents()
            components.path = base
            components.queryItems = [URLQueryItem(name: "search", value: text)]
            return components.string ?? base
        }
    }

    /// The native route of a library resource, when the catalog shows its
    /// destination natively; otherwise its Studio page.
    static func route(_ page: StudioPage, name: String, in navigation: NativeNavigationModel) -> NativeRoute? {
        func native(_ surface: NativeSurface) -> Bool { destinationID(for: surface, in: navigation) != nil }
        switch page {
        case .playlist(let id) where native(.playlists): return .playlist(id: id, name: name)
        case .layout(let id) where native(.layouts): return .layout(id: id, name: name)
        case .schedule(let id) where native(.schedules): return .schedule(id: id, name: name)
        default: return path(page, in: navigation).map { .studio(path: $0, title: name) }
        }
    }

    /// The destination of a surface, when the catalog offers it natively.
    static func destinationID(for surface: NativeSurface, in navigation: NativeNavigationModel) -> String? {
        surfaces.first { $0.value.surface == surface && navigation.isNative($0.key) }?.key
    }
}

/// A place inside a native destination's navigation stack. Resources are
/// identified within the verified installation of the connection; a stack
/// never outlives its connection, because the shell is rebuilt for each page.
enum NativeRoute: Hashable, Sendable {
    case screen(id: String, name: String)
    case group(id: String, name: String)
    case media(id: String, name: String)
    case playlist(id: String, name: String)
    case layout(id: String, name: String)
    case schedule(id: String, name: String)
    /// The Player settings of a screen or a Display Group. The Studio path
    /// is the Server's, for a setting this app can't edit.
    case screenSettings(id: String, name: String, studioPath: String?)
    case groupSettings(id: String, name: String, studioPath: String?)
    /// A Studio page inside a native stack, for a workflow the app does not
    /// have natively. The path came from the Server or from Studio.
    case studio(path: String, title: String)
}
