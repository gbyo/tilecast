import SwiftUI
import TilecastOperations

@main
struct TilecastWatchApp: App {
    @State private var model = WatchModel.live()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.refresh() } }
        }
    }
}

/// A destination inside the Watch app.
enum WatchRoute: Hashable {
    case screens(ScreenBrowser.Filter)
    case screen(String)
    case groups
    case group(String)
    case activity
    case deployment(String)
    case operations
    case servers

    init(_ destination: WatchLink.Destination) {
        switch destination {
        case .fleet, .screens: self = .screens(.all)
        case .screen(let id): self = .screen(id)
        case .group(let id): self = .group(id)
        case .activity: self = .activity
        case .deployment(let id): self = .deployment(id)
        }
    }
}

struct RootView: View {
    @Environment(WatchModel.self) private var model
    @State private var path: [WatchRoute] = []
    /// The page a link opens once its installation is selected.
    @State private var pending: [WatchRoute]?

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if model.servers.isEmpty {
                    NoServerView()
                } else {
                    FleetView()
                }
            }
            .navigationDestination(for: WatchRoute.self) { route in
                switch route {
                case .screens(let filter): ScreenBrowser(filter: filter)
                case .screen(let id): ScreenDetailView(screenID: id)
                case .groups: GroupListView()
                case .group(let id): GroupDetailView(groupID: id)
                case .activity: ActivityView()
                case .deployment(let id): DeploymentDetailView(deploymentID: id)
                case .operations: OperationsView()
                case .servers: ServersView()
                }
            }
        }
        // Navigation belongs to one server and installation. A switch or a
        // sign-out returns to the fleet of the new scope.
        .onChange(of: model.scope) { _, _ in
            path = pending ?? []
            pending = nil
        }
        .onOpenURL { url in open(url) }
    }

    /// A link from a complication opens its page only on the installation
    /// it was configured for. A link for an installation this Watch no
    /// longer has, or without one, opens the fleet.
    private func open(_ url: URL) {
        guard let link = WatchLink(url: url) else {
            path = []
            return
        }
        let route: [WatchRoute] = link.destination == .fleet ? [] : [WatchRoute(link.destination)]
        let before = model.scope
        if let installationID = link.installationID, !model.select(installationID: installationID) {
            path = []
            return
        }
        if model.scope != before {
            pending = route
        } else {
            path = route
        }
    }
}

struct NoServerView: View {
    var body: some View {
        ContentUnavailableView {
            Label("Add a server in Tilecast on iPhone", systemImage: "iphone.and.arrow.forward")
        } description: {
            Text("The Watch uses the servers your iPhone has signed in to.")
        }
        .navigationTitle("Tilecast")
    }
}
