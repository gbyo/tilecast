import Foundation
import Testing
@testable import TilecastAPI
@testable import TilecastClient
@testable import TilecastCore

/// The Server's navigation document is untrusted input, read with the same
/// lexical rules as Studio's live catalog. Destinations here are made up:
/// the model works for any catalog.
@Suite struct ServerNavigationTests {
    func document(_ json: String) throws -> Components.Schemas.StudioNavigationCatalog {
        try JSONDecoder().decode(Components.Schemas.StudioNavigationCatalog.self, from: Data(json.utf8))
    }

    @Test func readsGroupsPathsAndFeatures() throws {
        let navigation = ServerNavigation(document: try document(#"""
        {"schemaVersion":1,"language":"en","features":["operations","future-thing"],"groups":[
          {"id":"main","placement":"main","destinations":[
            {"id":"alpha","title":"Alpha","icon":"home","path":"/alpha","placement":"primary"},
            {"id":"bravo","title":"Bravo","icon":"door-calendar","path":"/bravo/list","placement":"more"}]},
          {"id":"other","title":"Other","placement":"secondary","destinations":[
            {"id":"plugin:rooms:book","title":"Book","icon":"plugin","path":"/rooms","placement":"more"}]}]}
        """#))
        #expect(navigation.catalog.destinations.map(\.id) == ["alpha", "bravo", "plugin:rooms:book"])
        #expect(navigation.catalog.destination(withID: "alpha")?.placement == .primary)
        #expect(navigation.catalog.groups.map(\.title) == [nil, "Other"])
        #expect(navigation.paths == ["alpha": "/alpha", "bravo": "/bravo/list", "plugin:rooms:book": "/rooms"])
        #expect(navigation.features == ["operations", "future-thing"])
    }

    @Test func unknownValuesFallBackAndUnsafeItemsAreLeftOut() throws {
        let navigation = ServerNavigation(document: try document(#"""
        {"schemaVersion":1,"language":"en","features":["bad feature"],"groups":[
          {"id":"main","placement":"main","destinations":[
            {"id":"alpha","title":"Alpha","icon":"Not An Icon!","path":"/alpha","placement":"floating"},
            {"id":"alpha","title":"Duplicate","icon":"home","path":"/again","placement":"primary"},
            {"id":"bad id","title":"Bad","icon":"home","path":"/bad","placement":"primary"},
            {"id":"offsite","title":"Offsite","icon":"home","path":"//evil.example/x","placement":"primary"},
            {"id":"native","title":"Native","icon":"home","path":"/__native/modal/x","placement":"primary"}]}]}
        """#))
        #expect(navigation.catalog.destinations.map(\.id) == ["alpha", "offsite", "native"])
        let alpha = try #require(navigation.catalog.destination(withID: "alpha"))
        #expect(alpha.icon == "plugin", "an unknown icon token shows the generic icon")
        #expect(alpha.placement == .more, "an unknown placement means More")
        #expect(navigation.paths == ["alpha": "/alpha"], "a path that is not an ordinary Studio path is dropped")
        #expect(navigation.features.isEmpty)
    }

    @Test func acceptLanguageIsBoundedAndWeighted() {
        #expect(ServerNavigation.acceptLanguage(["es-MX", "en", "ru"]) == "es-MX,en;q=0.8,ru;q=0.6")
        #expect(ServerNavigation.acceptLanguage(["", "x\u{0}y", "fr"]) == "fr")
        #expect(ServerNavigation.acceptLanguage([]) == nil)
        let many = ServerNavigation.acceptLanguage(Array(repeating: "en", count: 9)) ?? ""
        #expect(many.split(separator: ",").count == 5)
    }
}

/// Native destinations: what the app shows with native views, and how
/// Studio's navigation hands over to them.
@MainActor
@Suite struct NativeDestinationSelectionTests {
    final class Requests {
        var sent: [String] = []
        var started: [String] = []
    }

    func server(primary: [String], more: [String] = [], paths: [String: String] = [:]) -> ServerNavigation {
        ServerNavigation(catalog: catalog(primary: primary, more: more), paths: paths, features: ["operations"])
    }

    func makeModel(native: Set<String>, primary: [String] = ["alpha", "bravo"], more: [String] = ["charlie"],
                   paths: [String: String] = [:]) -> (NativeNavigationModel, Requests) {
        let model = NativeNavigationModel()
        let requests = Requests()
        model.requestNavigation = { requests.sent.append($0) }
        model.requestStudioStart = { requests.started.append($0) }
        model.applyServer(server(primary: primary, more: more, paths: paths), nativeDestinations: native)
        return (model, requests)
    }

    @Test func theServerCatalogShowsNavigationBeforeStudioLoads() {
        let (model, requests) = makeModel(native: ["alpha"])
        #expect(model.isAvailable)
        #expect(model.studioCatalog == nil)
        #expect(model.nativeSelection == "alpha", "the first destination is native, so it shows without Studio")
        #expect(requests.started.isEmpty, "a native first destination starts no Studio page")
    }

    @Test func nativeDestinationsMustBeInTheCatalog() {
        let (model, _) = makeModel(native: ["alpha", "missing"])
        #expect(model.nativeDestinationIDs == ["alpha"])
        #expect(!model.isNative("missing"))
    }

    @Test func choosingANativeDestinationNeverAsksStudio() {
        let (model, requests) = makeModel(native: ["bravo"])
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.selectCompactTab(.destination("bravo"))
        #expect(model.nativeSelection == "bravo")
        #expect(model.compactSelectedTab == .destination("bravo"))
        #expect(requests.sent.isEmpty)

        model.selectAdaptiveTab(.destination("alpha"))
        #expect(model.nativeSelection == nil)
        #expect(requests.sent == ["alpha"])
    }

    @Test func aStudioDestinationWithoutAPageStartsStudioThere() {
        let (model, requests) = makeModel(native: ["alpha"])
        model.open("charlie")
        #expect(model.nativeSelection == nil)
        #expect(requests.started == ["charlie"])
        #expect(requests.sent.isEmpty, "no page can take a navigation request yet")
        #expect(model.adaptiveFrontendTab == .destination("charlie"))
    }

    @Test func studioNavigatingToANativeDestinationHandsOver() throws {
        let (model, _) = makeModel(native: ["bravo"])
        model.selectCompactTab(.destination("alpha"))
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.apply(NavigationState(activeDestinationID: "alpha", path: "/a"))
        #expect(model.nativeSelection == nil)

        // A link inside a Studio page goes to a native destination.
        model.apply(NavigationState(activeDestinationID: "bravo", path: "/b/42"))
        let handoff = try #require(model.nativeHandoff)
        #expect(handoff.destinationID == "bravo")
        #expect(handoff.resource == nil)
        #expect(model.nativeSelection == "bravo")

        // Studio's authorized read arrives later and fills the handoff.
        model.apply(NavigationState(activeDestinationID: "bravo", path: "/b/42",
                                    resource: try #require(StudioResource(type: "screen", id: "42", title: "Lobby", path: "/b/42")),
                                    resourceOnly: true))
        #expect(model.nativeHandoff?.resource?.id == "42")
        model.consumeHandoff(try #require(model.nativeHandoff))
        #expect(model.nativeHandoff == nil)
    }

    @Test func aStudioWorkspaceKeepsTheNativeSelection() {
        let (model, _) = makeModel(native: ["bravo"])
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.selectNative("bravo")
        model.lockSelection()
        // The workspace sends Studio inside the native destination.
        model.apply(NavigationState(activeDestinationID: "bravo", path: "/b/42/edit"))
        #expect(model.nativeHandoff == nil, "a workspace never hands over to itself")
        // A link inside the workspace page moves Studio, not the selection.
        model.apply(NavigationState(activeDestinationID: "charlie", path: "/c"))
        #expect(model.nativeSelection == "bravo")
        #expect(model.compactSelectedTab == .destination("bravo"))
        model.unlockSelection()
        #expect(model.nativeSelection == "bravo")
    }

    @Test func resettingStudioKeepsTheServerCatalogAndSelection() {
        let (model, _) = makeModel(native: ["alpha"])
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.reset()
        #expect(model.studioCatalog == nil)
        #expect(model.isAvailable, "the Server's catalog remains")
        #expect(model.nativeSelection == "alpha")
    }

    @Test func withdrawingTheServerCatalogEndsNativeNavigation() {
        let (model, _) = makeModel(native: ["alpha"])
        model.applyServer(nil)
        #expect(!model.isAvailable)
        #expect(model.nativeDestinationIDs.isEmpty)
        #expect(model.nativeSelection == nil)
        #expect(model.path(for: "alpha") == nil)
    }

    @Test func latestStudioChoiceSurvivesColdStart() {
        let (model, requests) = makeModel(native: ["alpha"], more: ["charlie", "delta"])
        model.open("bravo")
        model.reset()
        model.open("charlie")
        model.open("delta")
        #expect(requests.started == ["bravo"])
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie", "delta"]))
        model.apply(NavigationState(activeDestinationID: "bravo", path: "/bravo"))
        #expect(requests.sent == ["delta"])
        #expect(model.adaptiveSelectedTab == .destination("delta"))
        #expect(model.adaptiveFrontendTab == .destination("bravo"))
        model.apply(NavigationState(activeDestinationID: "delta", path: "/delta"))
        #expect(model.adaptiveFrontendTab == .destination("delta"))
        #expect(model.compactFrontendTab == .more)
    }

    @Test func selectingNativeCancelsAQueuedStartupChoice() {
        let (model, requests) = makeModel(native: ["alpha"])
        model.open("bravo")
        model.open("charlie")
        model.selectNative("alpha")
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.apply(NavigationState(activeDestinationID: "bravo"))
        #expect(requests.sent.isEmpty)
        #expect(model.nativeSelection == "alpha")
    }

    @Test func uncataloguedColdStartDeepLinkHasAVisibleSlot() {
        let (model, _) = makeModel(native: ["alpha"])
        model.revealStudio()
        model.reset()
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.apply(NavigationState(activeDestinationID: nil, path: "/account/preferences"))
        #expect(model.nativeSelection == nil)
        #expect(model.compactSelectedTab == .more)
        #expect(model.compactFrontendTab == .more)
        #expect(model.adaptiveSelectedTab == .more)
        #expect(model.adaptiveFrontendTab == .more)
    }

    @Test func emptyServerCatalogWithdrawsEvenAnExistingLiveCatalog() {
        let (model, _) = makeModel(native: ["alpha"])
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.applyServer(server(primary: [], more: []), nativeDestinations: ["alpha"])
        #expect(!model.isAvailable)
        #expect(model.serverNavigation == nil)
        #expect(model.nativeDestinationIDs.isEmpty)
        #expect(model.nativeSelection == nil)
    }

    @Test func serverWithdrawalRemovesNativeDestinationFromStaleLiveCatalog() {
        let (model, _) = makeModel(native: ["alpha", "bravo"])
        model.apply(catalog(primary: ["alpha", "bravo"], more: ["charlie"]))
        model.applyServer(server(primary: ["bravo"]), nativeDestinations: ["alpha", "bravo"])
        #expect(!model.isNative("alpha"))
        #expect(model.isNative("bravo"))
    }

    @Test func pathsComeOnlyFromTheServer() {
        let (model, _) = makeModel(native: [], paths: ["alpha": "/alpha"])
        #expect(model.path(for: "alpha") == "/alpha")
        #expect(model.path(for: "bravo") == nil)
    }
}
