import Foundation
import Observation

/// A native navigation selection token. Every Studio destination can be a
/// direct selection in sidebarAdaptable navigation; `.more` is the compact
/// container for secondary destinations and server controls.
public enum NavigationTab: Hashable, Sendable {
    case destination(String)
    case more
}

/// Native navigation for one Studio page: what to show, and what is
/// selected.
///
/// The catalog comes from Studio's live `navigation/catalog` when the page
/// sent one, and otherwise from the Server's navigation document, so native
/// navigation exists before the page loads. Some destinations are native:
/// the app target names them, and selecting one never sends a request to
/// Studio. Every other destination is a Studio destination.
///
/// Studio owns the confirmed content location, while the native tab bar may
/// optimistically reflect a tap before Studio finishes navigation. The one
/// WebView stays attached to the last confirmed tab until Studio reports its
/// new location in `navigation/state`; if an unsaved-changes prompt stops
/// navigation, that acknowledgement rolls the tab selection back. The model
/// never reads a path: Studio's `activeDestinationID` is the only input.
@MainActor
@Observable
public final class NativeNavigationModel {
    /// Compact tabs before More, in catalog order.
    public static let maximumPrimaryTabs = 4

    /// The effective catalog: Studio's live catalog, else the Server's.
    public var catalog: NavigationCatalog? { studioCatalog ?? serverNavigation?.catalog }
    /// The catalog Studio sent from its authenticated chrome.
    public private(set) var studioCatalog: NavigationCatalog?
    /// The Server's navigation document for this connection.
    public private(set) var serverNavigation: ServerNavigation?
    /// Destinations the app shows with native views for this Server.
    public private(set) var nativeDestinationIDs: Set<String> = []
    /// The native destination the person chose. Nil while Studio is in front.
    public private(set) var nativeSelection: String?
    /// Studio navigated, while it was in front, to a destination that the
    /// app shows natively. The native destination consumes it.
    public private(set) var nativeHandoff: NativeHandoff?
    public private(set) var activeDestinationID: String?
    /// Diagnostics only.
    public private(set) var path: String?
    /// The resource the current page shows, from the same state as `path`.
    public private(set) var resource: StudioResource?
    /// What compact navigation highlights: a primary destination or More.
    /// A tab tap updates this immediately so the control responds natively.
    public private(set) var compactSelectedTab: NavigationTab = .more
    /// The compact slot allowed to expose the confirmed Studio frame. It
    /// changes only after Studio acknowledges navigation, so a stale WebKit
    /// frame is never
    /// revealed under an optimistically selected tab.
    private var compactSettledTab: NavigationTab = .more
    /// The actual destination whose Studio frame is settled. Compact
    /// navigation may map this destination into More, while regular-width
    /// iPad sidebarAdaptable navigation selects it directly.
    private var settledDestinationID: String?
    /// In compact More: true shows the destination list, false shows Studio.
    public private(set) var compactMoreShowsList = true

    /// The chrome of the current page. Drives the native back bar.
    public private(set) var chrome = NavigationChrome()

    /// Sends `navigation/back`. Set by the bridge.
    @ObservationIgnored var requestBack: () -> Void = {}
    /// Sends `navigation/request`. Set by the bridge.
    @ObservationIgnored var requestNavigation: (String) -> Void = { _ in }
    /// Asks the host to start Studio for a destination, because Studio has
    /// sent no catalog yet. Set by the host.
    @ObservationIgnored public var requestStudioStart: (String) -> Void = { _ in }
    /// A request Studio has not acknowledged yet.
    @ObservationIgnored private var pendingRequest: String?
    /// Latest destination chosen before the first live Studio state arrives.
    private var startupRequest: String?
    /// Native views that host an embedded Studio workspace. While one shows,
    /// Studio's navigation never moves the native selection.
    @ObservationIgnored private var selectionLocks = 0
    @ObservationIgnored private var handoffCounter = 0

    public init() {}

    /// True when a non-empty catalog exists: the app shows native
    /// navigation instead of its fallback chrome.
    public var isAvailable: Bool { catalog != nil }

    /// Whether the app shows this destination with a native view.
    public func isNative(_ destinationID: String) -> Bool {
        nativeDestinationIDs.contains(destinationID)
    }

    /// The Studio path the Server named for a destination, if any.
    public func path(for destinationID: String) -> String? {
        serverNavigation?.paths[destinationID]
    }

    /// Whether Studio is what the person is looking at in the selected tab.
    private var studioInFront: Bool { nativeSelection == nil && selectionLocks == 0 }

    /// Primary destinations that fit in compact navigation before More.
    public var primaryDestinations: [NavigationCatalog.Destination] {
        Array((catalog?.destinations ?? []).filter { $0.placement == .primary }.prefix(Self.maximumPrimaryTabs))
    }

    /// Destinations that do not occupy one of the compact primary tab slots,
    /// kept in Studio's catalog groups. Compact navigation renders these in
    /// More; regular-width iPad renders them directly as sidebar TabSections.
    public var secondaryGroups: [NavigationCatalog.Group] {
        let primary = Set(primaryDestinations.map(\.id))
        return (catalog?.groups ?? []).compactMap { group in
            let destinations = group.destinations.filter { !primary.contains($0.id) }
            return destinations.isEmpty ? nil : .init(id: group.id, title: group.title, destinations: destinations)
        }
    }

    /// The compact slot that shows the one Studio page, or nil while the More
    /// list covers it. This follows Studio's confirmed location, not an
    /// optimistic tab selection.
    public var compactFrontendTab: NavigationTab? {
        compactSettledTab == .more && compactMoreShowsList ? nil : compactSettledTab
    }

    /// The selection for regular-width iPad's sidebarAdaptable TabView.
    /// Unlike compact navigation, every catalog destination has its own native
    /// tab in the sidebar, including destinations marked for More on compact
    /// layouts. A pending request is reflected optimistically.
    public var adaptiveSelectedTab: NavigationTab {
        if let nativeSelection, catalog?.destination(withID: nativeSelection) != nil {
            return .destination(nativeSelection)
        }
        if let requested = startupRequest ?? pendingRequest, catalog?.destination(withID: requested) != nil {
            return .destination(requested)
        }
        if let settledDestinationID, catalog?.destination(withID: settledDestinationID) != nil {
            return .destination(settledDestinationID)
        }
        if compactFrontendTab == .more, settledDestinationID == nil { return .more }
        if let id = primaryDestinations.first?.id ?? catalog?.destinations.first?.id {
            return .destination(id)
        }
        return .more
    }

    /// The regular-width iPad tab whose content slot may expose the confirmed
    /// Studio frame. It never follows an optimistic selection before Studio
    /// acknowledges it.
    public var adaptiveFrontendTab: NavigationTab? {
        guard let settledDestinationID, catalog?.destination(withID: settledDestinationID) != nil else {
            return compactFrontendTab == .more && nativeSelection == nil ? .more : nil
        }
        return .destination(settledDestinationID)
    }

    /// True while regular-width iPad selection has moved ahead of Studio's
    /// painted destination.
    public var isAdaptiveSelectionPending: Bool {
        guard case .destination(let selectedID) = adaptiveSelectedTab else { return false }
        return selectedID != settledDestinationID
    }

    /// True only during the short interval between an optimistic compact-tab
    /// tap and Studio's navigation acknowledgement.
    public var isCompactSelectionPending: Bool {
        compactSelectedTab != compactSettledTab
    }

    // MARK: From Studio

    /// Replaces Studio's catalog. An empty catalog withdraws Studio's
    /// navigation; the Server's catalog, when the host applied one, stays.
    public func apply(_ catalog: NavigationCatalog) {
        let first = self.catalog == nil
        studioCatalog = catalog.isEmpty ? nil : catalog
        reconcileNativeDestinations()
        guard self.catalog != nil else {
            // Native navigation is withdrawn, for example on sign-out.
            chrome = NavigationChrome()
            return
        }
        if first {
            showInitialSelection()
        } else if let settledDestinationID,
                  self.catalog?.destination(withID: settledDestinationID) == nil {
            showInitialSelection()
        } else if !compactMoreShowsList, startupRequest == nil {
            // Placement metadata can change between catalog snapshots. Keep
            // the settled destination, but remap the compact navigation slot.
            reconcile()
        }
    }

    /// Applies the Server's navigation document and the destinations the app
    /// shows natively for it. Nil withdraws both, for example on sign-out.
    public func applyServer(_ navigation: ServerNavigation?, nativeDestinations: Set<String> = []) {
        if navigation?.catalog.isEmpty == true {
            // An authenticated empty answer withdraws the old catalog.
            serverNavigation = nil
            requestedNativeDestinations = []
            reset()
            return
        }
        if navigation == nil {
            startupRequest = nil
            pendingRequest = nil
            nativeHandoff = nil
        }
        let first = catalog == nil
        serverNavigation = navigation
        requestedNativeDestinations = navigation == nil ? [] : nativeDestinations
        reconcileNativeDestinations()
        if catalog == nil {
            chrome = NavigationChrome()
        } else if first {
            showInitialSelection()
        }
    }

    @ObservationIgnored private var requestedNativeDestinations: Set<String> = []

    /// Native destinations exist only in the effective catalog. A native
    /// selection that left the catalog falls back to the first destination.
    private func reconcileNativeDestinations() {
        let ids = Set(catalog?.destinations.map(\.id) ?? [])
        let serverIDs = Set(serverNavigation?.catalog.destinations.map(\.id) ?? [])
        nativeDestinationIDs = requestedNativeDestinations.intersection(ids).intersection(serverIDs)
        if let nativeHandoff, !nativeDestinationIDs.contains(nativeHandoff.destinationID) {
            self.nativeHandoff = nil
        }
        if let nativeSelection, !nativeDestinationIDs.contains(nativeSelection) {
            self.nativeSelection = nil
            if catalog != nil { showInitialSelection() }
        }
    }

    public func apply(_ state: NavigationState) {
        let changed = state.activeDestinationID != activeDestinationID
        let metadataOnly = state.resourceOnly && !changed && state.path == path
        activeDestinationID = state.activeDestinationID
        path = state.path
        resource = state.resource
        // A handoff waits for Studio's authorized resource read.
        if var handoff = nativeHandoff, handoff.resource == nil, handoff.path == state.path, let resource = state.resource {
            handoff.resource = resource
            nativeHandoff = handoff
        }
        // Resource reads can complete while Studio is still handling a native
        // request. Refresh the metadata without settling its optimistic tab.
        if metadataOnly { return }
        if let requested = startupRequest, studioCatalog != nil {
            startupRequest = nil
            if studioInFront, catalog?.destination(withID: requested) != nil,
               requested != state.activeDestinationID {
                // The first state describes the URL that actually loaded,
                // not necessarily the last tab tapped during startup.
                if let id = state.activeDestinationID, !isNative(id), catalog?.destination(withID: id) != nil {
                    settledDestinationID = id
                    compactSettledTab = primaryDestinations.contains { $0.id == id } ? .destination(id) : .more
                }
                compactSelectedTab = primaryDestinations.contains { $0.id == requested } ? .destination(requested) : .more
                pendingRequest = requested
                requestNavigation(requested)
                return
            }
        }
        let acknowledged = pendingRequest != nil
        pendingRequest = nil
        // While the More list covers Studio, an unrelated update (a changed
        // query string, say) must not pull the user off the list.
        if changed || acknowledged || compactFrontendTab != nil { reconcile() }
    }

    public func apply(_ chrome: NavigationChrome) {
        self.chrome = chrome
    }

    func clearResourceContext() {
        path = nil
        resource = nil
    }

    /// Forgets what Studio reported. The Server's document and a native
    /// selection stay: they do not belong to the Studio document.
    public func reset() {
        chrome = NavigationChrome()
        studioCatalog = nil
        activeDestinationID = nil
        path = nil
        resource = nil
        pendingRequest = nil
        nativeHandoff = nil
        reconcileNativeDestinations()
        // With the Server's catalog, navigation stays where the person put
        // it while the Studio document starts again.
        guard catalog == nil else {
            if let startupRequest {
                compactSelectedTab = primaryDestinations.contains { $0.id == startupRequest } ? .destination(startupRequest) : .more
            } else if nativeSelection == nil {
                compactSelectedTab = compactSettledTab
            }
            return
        }
        startupRequest = nil
        nativeSelection = nil
        compactSelectedTab = .more
        compactSettledTab = .more
        settledDestinationID = nil
        compactMoreShowsList = true
    }

    // MARK: From the user

    /// A compact tab-bar tap, including a tap on the tab already selected.
    public func selectCompactTab(_ tab: NavigationTab) {
        switch tab {
        case .more:
            // A second tap on More returns to its list. This is app-owned
            // navigation, so it can settle immediately without Studio.
            startupRequest = nil
            nativeSelection = nil
            compactSelectedTab = .more
            compactSettledTab = .more
            compactMoreShowsList = true
        case .destination(let id):
            guard catalog?.destination(withID: id) != nil else { return }
            if isNative(id) {
                selectNative(id)
                return
            }
            nativeSelection = nil
            // Give the native control immediate feedback, but leave
            // compactSettledTab alone until Studio reports the route after paint.
            compactSelectedTab = .destination(id)
            open(id)
        }
    }

    /// A direct destination selection from regular-width iPad's
    /// sidebarAdaptable TabView. The system sidebar can select every
    /// destination, not only compact
    /// primary tabs.
    public func selectAdaptiveTab(_ tab: NavigationTab) {
        guard case .destination(let id) = tab,
              catalog?.destination(withID: id) != nil else { return }
        if isNative(id) {
            selectNative(id)
            return
        }
        nativeSelection = nil

        // Keep the compact projection in sync too. If the iPad window becomes
        // compact before Studio acknowledges the route, the system can switch
        // tab structures without briefly highlighting the previous page.
        compactSelectedTab = primaryDestinations.contains(where: { $0.id == id })
            ? .destination(id)
            : .more
        compactMoreShowsList = false
        open(id)
    }

    /// The bridge could not deliver a request to Studio. Ignore a failure
    /// from an older request, but roll back the optimistic selection when the
    /// current request never reached the frontend.
    func navigationRequestFailed(_ destinationID: String) {
        guard pendingRequest == destinationID else { return }
        pendingRequest = nil
        compactSelectedTab = compactSettledTab
    }

    /// The native back button. Studio's router decides where it goes.
    public func goBack() {
        guard chrome.showsBackBar else { return }
        requestBack()
    }

    /// A destination chosen in More or the sidebar.
    public func open(_ destinationID: String) {
        guard catalog?.destination(withID: destinationID) != nil else { return }
        if isNative(destinationID) {
            selectNative(destinationID)
            return
        }
        nativeSelection = nil
        if studioCatalog == nil || startupRequest != nil {
            // Starting an already-started page is a no-op. Keep the latest
            // choice until the live catalog and first route arrive.
            if startupRequest == nil {
                settle(destinationID)
                startupRequest = destinationID
                requestStudioStart(destinationID)
            } else {
                startupRequest = destinationID
                compactSelectedTab = primaryDestinations.contains { $0.id == destinationID } ? .destination(destinationID) : .more
            }
            return
        }
        pendingRequest = destinationID
        requestNavigation(destinationID)
    }

    /// Selects a native destination. Studio is not asked: its page keeps its
    /// own location, and any unsaved work in it, behind the native view.
    public func selectNative(_ destinationID: String) {
        guard isNative(destinationID) else { return }
        startupRequest = nil
        nativeSelection = destinationID
        let primary = primaryDestinations.contains { $0.id == destinationID }
        compactSelectedTab = primary ? .destination(destinationID) : .more
        if !primary { compactMoreShowsList = true }
    }

    /// Leaves a secondary native destination shown in compact More.
    public func deselectNative() {
        guard let nativeSelection, !primaryDestinations.contains(where: { $0.id == nativeSelection }) else { return }
        self.nativeSelection = nil
    }

    /// The host is about to send Studio a path the person must see, such as
    /// a deep link. Studio's next state then decides the selection.
    public func revealStudio() {
        startupRequest = nil
        pendingRequest = nil
        nativeSelection = nil
        if let id = settledDestinationID, !isNative(id), catalog?.destination(withID: id) != nil {
            settle(id)
        } else {
            // Account and other uncatalogued paths still need a visible slot.
            settledDestinationID = nil
            compactSelectedTab = .more
            compactSettledTab = .more
            compactMoreShowsList = false
        }
    }

    /// A native view that hosts a Studio workspace appeared or went away.
    public func lockSelection() { selectionLocks += 1 }
    public func unlockSelection() { selectionLocks = max(0, selectionLocks - 1) }

    /// The native destination handled the handoff.
    public func consumeHandoff(_ handoff: NativeHandoff) {
        if nativeHandoff?.id == handoff.id { nativeHandoff = nil }
    }

    /// Settles the frame on a destination whose Studio page starts fresh:
    /// there is no stale frame to hide while it loads.
    private func settle(_ destinationID: String) {
        let primary = primaryDestinations.contains { $0.id == destinationID }
        let tab: NavigationTab = primary ? .destination(destinationID) : .more
        compactSelectedTab = tab
        compactSettledTab = tab
        settledDestinationID = destinationID
        compactMoreShowsList = false
    }

    // MARK: Selection

    /// Shows Studio where its current destination lives.
    private func reconcile() {
        guard let catalog else { return }
        guard studioInFront else {
            // Studio moved behind a native view, for example while it loaded.
            // Record where its frame is, and leave the selection alone.
            if let id = activeDestinationID, catalog.destination(withID: id) != nil, !isNative(id) {
                let primary = primaryDestinations.contains { $0.id == id }
                compactSettledTab = primary ? .destination(id) : .more
                settledDestinationID = id
            }
            return
        }
        if let id = activeDestinationID, isNative(id) {
            // Studio, in front, went to a destination the app shows natively:
            // a link inside a Studio page, or a deep link. The native view
            // takes over, and the resource follows once Studio has read it.
            handoffCounter += 1
            nativeHandoff = NativeHandoff(id: handoffCounter, destinationID: id, path: path, resource: resource)
            selectNative(id)
            return
        }
        if let id = activeDestinationID, primaryDestinations.contains(where: { $0.id == id }) {
            let tab = NavigationTab.destination(id)
            compactSelectedTab = tab
            compactSettledTab = tab
            settledDestinationID = id
            compactMoreShowsList = false
        } else if let id = activeDestinationID, catalog.destination(withID: id) != nil {
            compactSelectedTab = .more
            compactSettledTab = .more
            settledDestinationID = id
            compactMoreShowsList = false
        } else {
            // A location with no destination, such as My Account, stays in
            // whichever tab last showed Studio. An acknowledgement also
            // rolls back any optimistic selection to that confirmed tab.
            compactSelectedTab = compactSettledTab
            if compactFrontendTab == nil { compactMoreShowsList = false }
        }
    }

    private func showInitialSelection() {
        if let id = activeDestinationID, catalog?.destination(withID: id) != nil {
            reconcile()
        } else if compactFrontendTab == .more, settledDestinationID == nil {
            // A deep link explicitly revealed Studio before its catalog.
            return
        } else if let destination = primaryDestinations.first ?? catalog?.destinations.first,
                  isNative(destination.id) {
            selectNative(destination.id)
        } else if let destination = primaryDestinations.first ?? catalog?.destinations.first {
            let tab = NavigationTab.destination(destination.id)
            compactSelectedTab = primaryDestinations.contains(where: { $0.id == destination.id })
                ? tab
                : .more
            compactSettledTab = compactSelectedTab
            settledDestinationID = destination.id
            compactMoreShowsList = false
        } else {
            compactSelectedTab = .more
            compactSettledTab = .more
            settledDestinationID = nil
            compactMoreShowsList = true
        }
    }
}

/// Studio, in front, navigated to a destination that the app shows with a
/// native view. `resource` is what Studio's authorized read named, and can
/// arrive after the handoff.
public struct NativeHandoff: Equatable, Sendable {
    public let id: Int
    public let destinationID: String
    public let path: String?
    public internal(set) var resource: StudioResource?
}
