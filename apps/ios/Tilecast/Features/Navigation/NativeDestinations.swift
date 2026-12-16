import SwiftUI
import TilecastCore

/// The native surfaces of the app.
enum NativeSurface: Hashable, Sendable {
    case overview
    case fleet
    case displayGroups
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
    ]

    /// The destinations this Server's features let the app show natively.
    static func available(features: Set<String>) -> Set<String> {
        Set(surfaces.filter { features.contains($0.value.feature) }.keys)
    }

    static func surface(for destinationID: String) -> NativeSurface? {
        surfaces[destinationID]?.surface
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
    /// A Studio page inside a native stack, for a workflow the app does not
    /// have natively. The path came from the Server or from Studio.
    case studio(path: String, title: String)
}
