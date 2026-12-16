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

/// A destination inside the Watch app. Complications open the app with
/// `tilecast-watch://screen/<id>` or `tilecast-watch://fleet`.
enum WatchRoute: Hashable {
    case screens
    case screen(String)
    case activity
    case servers

    init?(url: URL) {
        guard url.scheme == "tilecast-watch" else { return nil }
        switch url.host {
        case "screen":
            let id = url.lastPathComponent
            guard !id.isEmpty, id != "/" else { return nil }
            self = .screen(id)
        case "screens": self = .screens
        case "activity": self = .activity
        default: return nil
        }
    }
}

struct RootView: View {
    @Environment(WatchModel.self) private var model
    @State private var path: [WatchRoute] = []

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
                case .screens: ScreenListView()
                case .screen(let id): ScreenDetailView(screenID: id)
                case .activity: ActivityView()
                case .servers: ServersView()
                }
            }
        }
        .onOpenURL { url in
            guard let route = WatchRoute(url: url) else {
                path = []
                return
            }
            path = [route]
        }
    }
}

struct NoServerView: View {
    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                Image(systemName: "iphone.and.arrow.forward")
                    .font(.title2)
                    .foregroundStyle(.tint)
                    .accessibilityHidden(true)
                Text("Add a server in Tilecast on iPhone")
                    .font(.headline)
                    .multilineTextAlignment(.center)
                Text("The Watch uses the servers your iPhone has signed in to.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
        }
        .navigationTitle("Tilecast")
    }
}
