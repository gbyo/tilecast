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
    private var current: CurrentPage? {
        guard let page = host.page, let context = host.resourceContext,
              let activity = context.activity, let url = context.webpageURL(on: page.address) else { return nil }
        return CurrentPage(context: context, activity: activity, url: url)
    }

    private struct CurrentPage: Equatable {
        let context: StudioResourceContext
        let activity: StudioActivity
        let url: URL
    }

    func body(content: Content) -> some View {
        let current = current
        content
            // A new activity for each page, as Quick Note expects: the
            // element changes with the page, so SwiftUI does not reuse the
            // activity of the page before.
            .userActivity(StudioActivity.Kind.studio.activityType, element: current) { current, activity in
                activity.title = current.activity.title
                activity.webpageURL = current.url
                activity.userInfo = current.activity.userInfo
                activity.requiredUserInfoKeys = Set(current.activity.userInfo.keys)
                // Quick Note links to the page with these two, which are the
                // same, stable, and unique across installations. The web
                // page URL is the fallback on a device without the app.
                activity.persistentIdentifier = current.context.persistentIdentifier
                activity.targetContentIdentifier = current.context.persistentIdentifier
                activity.isEligibleForHandoff = true
                // Search has its own index of resources (StudioSearch), so
                // the activity is not indexed a second time. Operational
                // pages are private: no public indexing, no prediction.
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
