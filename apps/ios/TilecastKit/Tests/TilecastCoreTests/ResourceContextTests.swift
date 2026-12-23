import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

/// The shared context of Handoff, Quick Notes, and on-device search. The
/// bridge rules for the resource are in the shared corpus; these tests cover
/// what the app builds from a decoded state.
@Suite struct ResourceContextTests {
    let installation = UUID(uuidString: "7C1E2A94-3B6D-4C1E-8F7A-2D3E4B5C6D7E")!
    let other = UUID(uuidString: "1B2C3D4E-0000-4000-8000-000000000001")!

    @Test func namesAResourceThatBelongsToThePath() throws {
        let resource = try #require(StudioResource(type: "playlist", id: "pl-9", title: "Morning", path: "/playlists/pl-9"))
        let context = try #require(StudioResourceContext(installationID: installation, path: "/playlists/pl-9", title: "Playlists", resource: resource))
        #expect(context.title == "Morning")
        #expect(context.persistentIdentifier == "7c1e2a94-3b6d-4c1e-8f7a-2d3e4b5c6d7e/playlist/pl-9")
    }

    @Test func identifiesAPageWithoutAResourceByItsPath() throws {
        let context = try #require(StudioResourceContext(installationID: installation, path: "/activity", title: "Activity", resource: nil))
        #expect(context.persistentIdentifier == "7c1e2a94-3b6d-4c1e-8f7a-2d3e4b5c6d7e/path/activity")
    }

    /// Self-hosted installations each number their own resources, so the
    /// same identifier in two installations is two resources.
    @Test func keepsTheSameIdentifierApartAcrossInstallations() throws {
        let resource = try #require(StudioResource(type: "screen", id: "1", title: "Lobby", path: "/screens/1"))
        let first = try #require(StudioResourceContext(installationID: installation, path: "/screens/1", title: "x", resource: resource))
        let second = try #require(StudioResourceContext(installationID: other, path: "/screens/1", title: "x", resource: resource))
        #expect(first.persistentIdentifier != second.persistentIdentifier)
    }

    @Test(arguments: [
        "/login", "/setup/owner", "/oauth/approve", "/__native/modal/x", "//evil.example/screens/1",
        "/screens/../settings", "screens/1", "/screens/1 2", "",
    ])
    func refusesAPathADeepLinkCannotOpen(_ path: String) {
        #expect(StudioResourceContext(installationID: installation, path: path, title: "x", resource: nil) == nil)
    }

    @Test func refusesAResourceFromAnotherPage() throws {
        let resource = try #require(StudioResource(type: "screen", id: "s1", title: "Lobby", path: "/screens/s1"))
        #expect(StudioResourceContext(installationID: installation, path: "/screens/s2", title: "x", resource: resource) == nil)
    }

    @Test func boundsItsValues() {
        let long = String(repeating: "é", count: 201)
        #expect(StudioResource(type: "screen", id: "s1", title: long, path: "/screens/s1") == nil)
        #expect(StudioResource(type: "screen", id: "s1", title: String(long.dropLast()), path: "/screens/s1") != nil)
        #expect(StudioResource(type: "screen", id: String(repeating: "a", count: 129), title: "x", path: "/screens/" + String(repeating: "a", count: 129)) == nil)
        #expect(StudioResource(type: "screen", id: "-s1", title: "x", path: "/screens/-s1") == nil)
        #expect(StudioResource(type: "screen", id: "s1", title: "TC_DEVICE_x", path: "/screens/s1") == nil)
        #expect(StudioResource(type: "screen-group", id: "g%201", title: "x", path: "/groups/g%201") == nil)
    }

    @Test func matchesAPercentEncodedSegment() {
        #expect(StudioResource(type: "layout", id: "a:b", title: "x", path: "/layouts/a%3Ab?tab=1") != nil)
    }

    @Test func continuesInTheBrowserOnTheVerifiedOrigin() throws {
        let address = try ServerAddressPolicy.normalize("signage.example.org").get()
        let context = try #require(StudioResourceContext(installationID: installation, path: "/screens/s1", title: "Lobby", resource: nil))
        #expect(context.webpageURL(on: address)?.absoluteString == "https://signage.example.org/screens/s1")
        #expect(context.activity?.userInfo == ["installation": "7c1e2a94-3b6d-4c1e-8f7a-2d3e4b5c6d7e", "path": "/screens/s1"])
    }

    @MainActor @Test func theNavigationModelForgetsTheResourceWithItsPage() throws {
        let model = NativeNavigationModel()
        let resource = try #require(StudioResource(type: "screen", id: "s1", title: "Lobby", path: "/screens/s1"))
        model.apply(NavigationState(activeDestinationID: nil, path: "/screens/s1", resource: resource))
        #expect(model.resource == resource)
        model.apply(NavigationState(activeDestinationID: nil, path: "/screens"))
        #expect(model.resource == nil)
        model.apply(NavigationState(activeDestinationID: nil, path: "/screens/s1", resource: resource))
        model.reset()
        #expect(model.resource == nil)
    }
}
