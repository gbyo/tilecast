import SwiftUI
import TilecastCore

/// Chooses between first-run setup and the Studio shell.
struct RootView: View {
    @Environment(StudioHost.self) private var host

    var body: some View {
        Group {
            if host.directory.servers.isEmpty {
                WelcomeView()
            } else {
                StudioShell()
            }
        }
        .deepLinkNotice()
        .modifier(ServerUpdateNotice())
        .modifier(StudioHandoff())
        .modifier(StudioSearch())
        .modifier(FullPageScreenshots())
        .modifier(ScreenPreviewSheet())
    }
}

/// First run: no servers are configured yet.
struct WelcomeView: View {
    @Environment(StudioHost.self) private var host
    @State private var addingServer = false

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("Welcome to Tilecast", systemImage: "rectangle.3.group")
                    .font(.geist(.title2).weight(.bold))
            } description: {
                Text("Connect to your organization’s Tilecast server to manage screens, content, and schedules.")
                    .font(.geist(.body))
            } actions: {
                Button("Add Server") { addingServer = true }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .accessibilityIdentifier("welcome.addServer")
            }
        }
        .sheet(isPresented: $addingServer) {
            AddServerView(directory: host.directory)
        }
    }
}

/// Advisory only: never hold the Studio launch or sign-in behind an update.
private struct ServerUpdateNotice: ViewModifier {
    @Environment(StudioHost.self) private var host
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var notice: ServerUpdateRecommendation?

    private var checkPage: ObjectIdentifier? {
        // Native navigation can show before Studio loads, or without it.
        guard scenePhase == .active, let page = host.page,
              page.phase == .ready || page.bridge.navigation.serverNavigation != nil,
              !page.signInRequired else { return nil }
        return ObjectIdentifier(page)
    }

    private var showing: Binding<Bool> {
        Binding(get: { notice != nil }, set: { if !$0, let notice { dismiss(notice) } })
    }

    func body(content: Content) -> some View {
        content
            .task(id: checkPage) {
                notice = nil
                guard let current = checkPage,
                      let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                      let candidate = await host.serverUpdateRecommendation(appVersion: version),
                      !Task.isCancelled, checkPage == current,
                      UserDefaults.standard.string(forKey: candidate.dismissalKey) != candidate.dismissalValue else { return }
                notice = candidate
            }
            .alert("Server Update Recommended", isPresented: showing, presenting: notice) { update in
                Button(update.updatesPath != nil ? "View Update" : "Upgrade Guide") {
                    dismiss(update)
                    guard host.page?.serverID == update.serverID,
                          host.directory.server(withID: update.serverID)?.installationID == update.installationID else { return }
                    if let path = update.updatesPath,
                       let link = DeepLink(installationID: update.installationID, path: path) {
                        Task { await host.open(link) }
                    } else if let url = URL(string: "https://tilecast.org/administration/server-updates/") {
                        openURL(url)
                    }
                }
                Button("Not Now", role: .cancel) { dismiss(update) }
            } message: { update in
                Text("Your server is running Tilecast \(update.serverVersion). Update to Tilecast \(update.appVersion) to use the latest features and improvements. You can continue using this server.")
            }
    }

    private func dismiss(_ update: ServerUpdateRecommendation) {
        UserDefaults.standard.set(update.dismissalValue, forKey: update.dismissalKey)
        notice = nil
    }
}
