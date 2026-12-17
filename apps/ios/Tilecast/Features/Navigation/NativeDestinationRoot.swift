import SwiftUI
import TilecastCore

/// A native destination with its own navigation stack. Each destination
/// keeps its stack while the person switches tabs. A stack belongs to the
/// connection: the shell is rebuilt for each Studio page, so no route
/// survives a change of server or sign-in.
struct NativeDestinationRoot: View {
    let destinationID: String
    let page: StudioPage
    let store: OperationsStore
    @Binding var path: [NativeRoute]
    /// Returns to the compact More list, for a destination shown inside it.
    var leave: (() -> Void)?

    private var navigation: NativeNavigationModel { page.bridge.navigation }
    /// Screens opened from Overview favorites zoom out of their card.
    @Namespace private var zoom

    var body: some View {
        NavigationStack(path: $path) {
            root
                .toolbar {
                    if let leave {
                        ToolbarItem(placement: .topBarLeading) {
                            Button(action: leave) {
                                Label { Text("More") } icon: { Image(systemName: "chevron.backward") }
                            }
                            .accessibilityIdentifier("native.backToMore")
                        }
                    }
                }
                .navigationDestination(for: NativeRoute.self) { route in
                    switch route {
                    case .screen(let id, let name):
                        if NativeDestinations.surface(for: destinationID) == .overview {
                            ScreenDetailView(screenID: id, name: name, store: store, path: $path)
                                .navigationTransition(.zoom(sourceID: id, in: zoom))
                        } else {
                            ScreenDetailView(screenID: id, name: name, store: store, path: $path)
                        }
                    case .group(let id, let name):
                        GroupDetailView(groupID: id, name: name, store: store, path: $path)
                    case .media(let id, let name):
                        MediaDetailView(assetID: id, name: name, store: store.media, path: $path)
                    case .playlist(let id, let name):
                        PlaylistDetailView(playlistID: id, name: name, stores: store.library, path: $path)
                    case .layout(let id, let name):
                        LayoutDetailView(layoutID: id, name: name, stores: store.library, path: $path)
                    case .schedule(let id, let name):
                        ScheduleDetailView(scheduleID: id, name: name, stores: store.library, path: $path)
                    case .screenSettings(let id, let name, let studioPath):
                        PlayerSettingsView(target: .screen(id), name: name, studioPath: studioPath, store: store, path: $path)
                    case .groupSettings(let id, let name, let studioPath):
                        PlayerSettingsView(target: .group(id), name: name, studioPath: studioPath, store: store, path: $path)
                    case .studio(let studioPath, let title):
                        StudioWorkspaceView(page: page, path: studioPath, title: title)
                    }
                }
        }
        .onChange(of: navigation.nativeHandoff, initial: true) { _, handoff in
            accept(handoff)
        }
    }

    @ViewBuilder private var root: some View {
        switch NativeDestinations.surface(for: destinationID) {
        case .overview: OverviewView(store: store, path: $path).environment(\.overviewZoom, zoom)
        case .fleet: FleetView(store: store, path: $path)
        case .displayGroups: DisplayGroupsView(store: store, path: $path)
        case .media: MediaLibraryView(store: store.media, path: $path)
        case .playlists: PlaylistsView(stores: store.library, path: $path)
        case .layouts: LayoutsView(stores: store.library, path: $path)
        case .schedules: SchedulesView(stores: store.library, path: $path)
        case nil: EmptyView()
        }
    }

    /// Studio, in front, went to this destination: a link inside a Studio
    /// page, or a deep link. The resource Studio read opens natively; a
    /// destination's own page opens the native root.
    private func accept(_ handoff: NativeHandoff?) {
        guard let handoff, handoff.destinationID == destinationID else { return }
        if let resource = handoff.resource {
            switch (NativeDestinations.surface(for: destinationID), resource.type) {
            case (.fleet, "screen"), (.overview, "screen"):
                path = [.screen(id: resource.id, name: resource.title)]
            case (.displayGroups, "screen-group"):
                path = [.group(id: resource.id, name: resource.title)]
            case (.playlists, "playlist"):
                path = [.playlist(id: resource.id, name: resource.title)]
            case (.layouts, "layout"):
                path = [.layout(id: resource.id, name: resource.title)]
            case (.schedules, "schedule"):
                path = [.schedule(id: resource.id, name: resource.title)]
            default:
                // A resource the app has no native view for stays in Studio.
                if let studioPath = handoff.path { path = [.studio(path: studioPath, title: resource.title)] }
            }
            navigation.consumeHandoff(handoff)
        } else if handoff.path == navigation.path(for: destinationID) {
            path = []
            navigation.consumeHandoff(handoff)
        } else {
            // Studio reads the resource after it navigates. Until then, the
            // native root shows; give the read a moment before giving up.
            Task {
                try? await Task.sleep(for: .seconds(2))
                if navigation.nativeHandoff == handoff, navigation.isNative(destinationID) {
                    if let studioPath = handoff.path, studioPath != navigation.path(for: destinationID) {
                        path = [.studio(path: studioPath, title: "")]
                    }
                    navigation.consumeHandoff(handoff)
                }
            }
        }
    }
}

/// A Studio page inside a native stack, for a workflow the app does not
/// have natively. The one Studio page moves to the path and shows in a
/// bounded slot; the native stack owns going back. Studio keeps the page,
/// and any unsaved work in it, when the person goes back: nothing is
/// discarded.
struct StudioWorkspaceView: View {
    let page: StudioPage
    let path: String
    let title: String

    @State private var delivered = false

    private var navigation: NativeNavigationModel { page.bridge.navigation }

    var body: some View {
        StudioSlotView()
            .navigationTitle(Text(verbatim: navigation.chrome.title ?? title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    HStack {
                        ScreenPreviewButton()
                        FindOnPageButton()
                    }
                    .labelStyle(.iconOnly)
                }
            }
            .overlay {
                if !delivered { ProgressView() }
            }
            .onAppear {
                navigation.lockSelection()
                deliver()
            }
            .onDisappear {
                navigation.unlockSelection()
            }
            .onChange(of: page.bridge.canReceiveDeepLink) { _, ready in
                if ready { deliver() }
            }
            .accessibilityIdentifier("native.studioWorkspace")
    }

    /// Sends Studio to the path once. A page that has not started starts
    /// there. Studio's router still decides, so an unsaved-changes prompt
    /// can keep it where it is.
    private func deliver() {
        guard !delivered else { return }
        if !page.hasStarted {
            page.start(at: path)
            delivered = true
            return
        }
        guard page.bridge.canReceiveDeepLink else { return }
        delivered = true
        Task { if !(await page.bridge.openDeepLinkPath(path)) { delivered = false } }
    }
}
