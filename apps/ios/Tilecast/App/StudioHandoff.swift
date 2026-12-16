import SwiftUI
import TilecastCore

/// Handoff for the Studio shell. The current Studio page is offered to the
/// person's other devices: a Mac continues it in the browser at the same
/// address. Activities from Tilecast for Apple Watch, or from another iPhone
/// or iPad, open their page through the deep-link resolver, which checks the
/// installation like any other link. Continuing an activity only opens a
/// page.
struct StudioHandoff: ViewModifier {
    @Environment(StudioHost.self) private var host

    /// The page Studio reports for a signed-in, ready page. Nil hides the
    /// activity, for example after a sign-out.
    private var current: (activity: StudioActivity, url: URL)? {
        guard let page = host.page, page.phase == .ready, !page.signInRequired, !page.isClosed,
              let profile = host.directory.server(withID: page.serverID),
              let path = page.bridge.navigation.path else { return nil }
        let title = page.bridge.navigation.activeDestinationID
            .flatMap { page.bridge.navigation.catalog?.destination(withID: $0)?.title } ?? profile.displayName
        guard let activity = StudioActivity(kind: .studio, installationID: profile.installationID, path: path, title: title),
              let url = activity.webpageURL(on: page.address) else { return nil }
        return (activity, url)
    }

    func body(content: Content) -> some View {
        let current = current
        content
            .userActivity(StudioActivity.Kind.studio.activityType, isActive: current != nil) { activity in
                guard let current else { return }
                activity.title = current.activity.title
                activity.webpageURL = current.url
                activity.userInfo = current.activity.userInfo
                activity.isEligibleForHandoff = true
                // Operational pages are private: no Spotlight, no prediction.
                activity.isEligibleForSearch = false
                activity.isEligibleForPublicIndexing = false
                activity.isEligibleForPrediction = false
            }
            .onContinueUserActivity(StudioActivity.Kind.fleet.activityType, perform: open)
            .onContinueUserActivity(StudioActivity.Kind.screen.activityType, perform: open)
            .onContinueUserActivity(StudioActivity.Kind.group.activityType, perform: open)
            .onContinueUserActivity(StudioActivity.Kind.incidents.activityType, perform: open)
            .onContinueUserActivity(StudioActivity.Kind.deployment.activityType, perform: open)
            .onContinueUserActivity(StudioActivity.Kind.studio.activityType, perform: open)
    }

    private func open(_ activity: NSUserActivity) {
        guard let continued = StudioActivity(activityType: activity.activityType, userInfo: activity.userInfo),
              let link = DeepLink(installationID: continued.installationID, path: continued.path) else { return }
        Task { await host.open(link) }
    }
}
