import SwiftUI
import TilecastCore

/// Native navigation around the one Studio page, drawn from the navigation
/// catalog: Studio's live catalog, else the Server's. No view here knows a
/// Tilecast destination. `NativeDestinations` names the few the app shows
/// natively; every other destination, including one a newer Server or a
/// plugin adds, shows Studio.
struct NativeNavigationShell: View {
    let page: StudioPage
    let actions: ServerActions
    @Environment(StudioHost.self) private var host
    /// The operational reads of this connection. The shell is rebuilt for
    /// each page, so the store never outlives its installation or sign-in.
    @State private var store: OperationsStore?
    @State private var paths: [String: [NativeRoute]] = [:]

    var body: some View {
        NativeTabNavigation(page: page, actions: actions, store: store, paths: $paths)
            .onAppear {
                if store == nil { store = OperationsStore(host: host) }
            }
            .onChange(of: page.signInRequired) { _, required in
                if required {
                    store?.purge()
                    paths.removeAll()
                }
            }
            .onChange(of: page.bridge.navigation.serverNavigation == nil) { _, withdrawn in
                // Sign-out, a lost credential, or a changed installation.
                if withdrawn {
                    store?.purge()
                    paths.removeAll()
                }
            }
            .onChange(of: page.bridge.navigation.nativeDestinationIDs) { old, new in
                let removed = old.subtracting(new)
                if !removed.isEmpty {
                    store?.purge()
                    for id in removed { paths.removeValue(forKey: id) }
                }
            }
    }
}

extension NavigationCatalog.Destination {
    var imageName: String { NavigationIcon.imageName(for: icon) }
}

/// Adaptive native navigation. iPhone and horizontally compact iPad windows
/// keep a compact set of primary tabs plus More. Regular-width iPad uses
/// sidebarAdaptable as the full navigation model: primary destinations stay
/// in the top tab bar and every other Studio destination appears directly in
/// the system sidebar, grouped by Studio's catalog.
struct NativeTabNavigation: View {
    let page: StudioPage
    let actions: ServerActions
    let store: OperationsStore?
    @Binding var paths: [String: [NativeRoute]]
    @Environment(StudioHost.self) private var host
    @Environment(StudioSlot.self) private var slot
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    private var navigation: NativeNavigationModel { page.bridge.navigation }
    private var usesCompactMore: Bool {
        UIDevice.current.userInterfaceIdiom == .phone
            || horizontalSizeClass == .compact
    }

    private var selection: Binding<NavigationTab> {
        Binding(
            get: {
                usesCompactMore
                    ? navigation.compactSelectedTab
                    : navigation.adaptiveSelectedTab
            },
            set: { tab in
                if usesCompactMore {
                    navigation.selectCompactTab(tab)
                } else {
                    navigation.selectAdaptiveTab(tab)
                }
            }
        )
    }

    var body: some View {
        // Native selection responds optimistically to a tap. Studio's WebView
        // is exposed in the new tab only after the route acknowledgement
        // arrives after paint.
        TabView(selection: selection) {
            ForEach(navigation.primaryDestinations) { destination in
                Tab(
                    destination.title,
                    image: destination.imageName,
                    value: NavigationTab.destination(destination.id)
                ) {
                    destinationContent(destination.id, adaptive: !usesCompactMore)
                }
            }

            if usesCompactMore {
                Tab(value: NavigationTab.more) {
                    // The More list, a secondary native destination, and Studio
                    // take turns in one compact tab.
                    if let id = navigation.nativeSelection, !isPrimary(id), let store {
                        NativeDestinationRoot(destinationID: id, page: page, store: store, path: pathBinding(for: id)) {
                            navigation.deselectNative()
                        }
                    } else if navigation.compactFrontendTab == .more {
                        NavigationStack {
                            StudioSlotView()
                                .studioBackBar(navigation)
                        }
                    } else {
                        NavigationStack {
                            MoreView(page: page, actions: actions)
                        }
                    }
                } label: {
                    Label("More", image: AppIcon.more)
                }
            } else {
                if navigation.adaptiveFrontendTab == .more || navigation.adaptiveSelectedTab == .more {
                    Tab(value: NavigationTab.more) {
                        studio(in: .more, adaptive: true)
                    } label: {
                        Label("More", image: AppIcon.more)
                    }
                }
                // sidebarOnly keeps secondary destinations out of the compact
                // top tab bar while making them first-class selections in the
                // adaptable sidebar. The groups and labels come entirely from
                // Studio's catalog.
                ForEach(navigation.secondaryGroups) { group in
                    if let title = group.title {
                        TabSection {
                            ForEach(group.destinations) { destination in
                                Tab(
                                    destination.title,
                                    image: destination.imageName,
                                    value: NavigationTab.destination(destination.id)
                                ) {
                                    destinationContent(destination.id, adaptive: true)
                                }
                                .tabPlacement(.sidebarOnly)
                            }
                        } header: {
                            Text(verbatim: title)
                        }
                    } else {
                        TabSection {
                            ForEach(group.destinations) { destination in
                                Tab(
                                    destination.title,
                                    image: destination.imageName,
                                    value: NavigationTab.destination(destination.id)
                                ) {
                                    destinationContent(destination.id, adaptive: true)
                                }
                                .tabPlacement(.sidebarOnly)
                            }
                        }
                    }
                }
            }
        }
        // iPadOS owns the transition between its content-first top tab bar and
        // the richer sidebar. Tilecast describes hierarchy; it does not build a
        // parallel split-view navigation system.
        .tabViewStyle(.sidebarAdaptable)
        .defaultAdaptableTabBarPlacement(.tabBar)
        .tabViewSidebarHeader {
            Menu {
                ServerMenuItems(actions: actions)
                Divider()
                Button { page.reload() } label: {
                    Label("Reload", image: AppIcon.reload)
                }
                FindOnPageButton()
                ScreenPreviewButton()
                SignOutButton(page: page)
            } label: {
                IconLabel(
                    verbatim: host.directory.activeServer?.displayName
                        ?? String(localized: "Tilecast"),
                    image: AppIcon.server
                )
            }
            .accessibilityIdentifier("native.serverMenu")
        }
        .background {
            // iPad tiles its sidebar beside the content, so the Studio slot
            // never sits under it.
            if UIDevice.current.userInterfaceIdiom == .pad { TiledSidebarLayout() }
        }
    }

    private func isPrimary(_ id: String) -> Bool {
        navigation.primaryDestinations.contains { $0.id == id }
    }

    private func pathBinding(for id: String) -> Binding<[NativeRoute]> {
        Binding(get: { paths[id] ?? [] }, set: { paths[id] = $0 })
    }

    /// A tab's content: the native view of a destination the app shows
    /// natively, else Studio.
    @ViewBuilder
    private func destinationContent(_ id: String, adaptive: Bool) -> some View {
        if navigation.isNative(id), let store {
            NativeDestinationRoot(destinationID: id, page: page, store: store, path: pathBinding(for: id))
        } else {
            studio(in: .destination(id), adaptive: adaptive)
        }
    }

    /// Studio appears in exactly one tab at a time. Compact navigation maps
    /// secondary destinations into More; regular-width iPad maps every
    /// destination to its own sidebarAdaptable tab. In both cases the
    /// confirmed frame stays put until Studio acknowledges the route after
    /// paint.
    @ViewBuilder
    private func studio(in tab: NavigationTab, adaptive: Bool) -> some View {
        let frontendTab =
            adaptive ? navigation.adaptiveFrontendTab : navigation.compactFrontendTab
        let selectedTab =
            adaptive ? navigation.adaptiveSelectedTab : navigation.compactSelectedTab
        let selectionPending =
            adaptive
                ? navigation.isAdaptiveSelectionPending
                : navigation.isCompactSelectionPending

        NavigationStack {
            if frontendTab == tab {
                StudioSlotView()
                    .studioBackBar(navigation)
            } else if selectedTab == tab && selectionPending {
                Color(uiColor: .systemBackground)
                    .ignoresSafeArea()
                    .toolbar(.hidden, for: .navigationBar)
            } else {
                Color.clear
                    .toolbar(.hidden, for: .navigationBar)
            }
        }
    }
}

/// The More tab: Studio's other destinations, in Studio's groups, and the
/// app's own server controls.
struct MoreView: View {
    @Environment(StudioHost.self) private var host
    let page: StudioPage
    let actions: ServerActions

    private var navigation: NativeNavigationModel { page.bridge.navigation }

    var body: some View {
        List {
            ForEach(navigation.secondaryGroups) { group in
                Section {
                    ForEach(group.destinations) { destination in
                        Button {
                            navigation.open(destination.id)
                        } label: {
                            IconLabel(verbatim: destination.title, image: destination.imageName)
                        }
                        .tint(.primary)
                        .accessibilityAddTraits(destination.id == navigation.activeDestinationID ? .isSelected : [])
                        .accessibilityIdentifier("native.more.\(destination.id)")
                    }
                } header: {
                    if let title = group.title { Text(verbatim: title).font(.geist(.footnote)) }
                }
            }
            Section {
                ForEach(host.directory.servers) { server in
                    Button {
                        Task { await host.activate(server.id) }
                    } label: {
                        HStack {
                            IconLabel(verbatim: server.displayName, image: AppIcon.server)
                                .foregroundStyle(.primary)
                            Spacer()
                            if server.id == host.directory.activeServerID {
                                Image(AppIcon.current)
                                    .foregroundStyle(.tint)
                                    .accessibilityLabel("Current server")
                            }
                        }
                    }
                    .accessibilityAddTraits(server.id == host.directory.activeServerID ? .isSelected : [])
                }
                Button(action: actions.add) { IconLabel("Add Server…", image: AppIcon.add) }
                Button(action: actions.manage) { IconLabel("Manage Servers…", image: AppIcon.manage) }
                Button { page.reload() } label: { IconLabel("Reload", image: AppIcon.reload) }
                SignOutButton(page: page)
            } header: {
                Text("Servers").font(.geist(.footnote))
            }
        }
        .navigationTitle(host.directory.activeServer?.displayName ?? String(localized: "Tilecast"))
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("native.more")
    }
}
