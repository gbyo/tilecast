import SwiftUI
import TilecastClient
import TilecastOperations

extension OperationsError {
    /// What the person can do about the failure.
    var message: LocalizedStringResource {
        switch self {
        case .unauthenticated: "Sign in again in Tilecast on iPhone."
        case .forbidden: "Your account can't do this."
        case .notFound: "This is no longer available."
        case .conflict: "The Server refused this because the target changed. Check it and try again."
        case .invalid: "The Server refused this request."
        case .rateLimited: "Too many requests. Try again shortly."
        case .unavailable: "The Server can't be reached."
        case .relayUnreachable: "Your iPhone isn't reachable, and this Watch has no direct connection."
        case .unexpectedResponse: "The Server sent an answer this app doesn't understand."
        }
    }
}

/// "Updated 3 min ago", with a stale marker past the screen status limit.
struct AgeLabel: View {
    let date: Date
    var prefix: LocalizedStringResource = "Updated"

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let freshness = Freshness(age: context.date.timeIntervalSince(date))
            HStack(spacing: 4) {
                if freshness == .stale {
                    Image(systemName: "exclamationmark.arrow.circlepath").accessibilityHidden(true)
                }
                Text("\(Text(prefix)) \(Text(date, format: .relative(presentation: .named)))")
            }
            .font(.footnote)
            .foregroundStyle(freshness == .stale ? AnyShapeStyle(Tone.degraded.color) : AnyShapeStyle(.secondary))
            .accessibilityElement(children: .combine)
        }
    }
}

/// A label above its value. Content names are often long, and on a small
/// watch a side-by-side row breaks them across three lines.
struct StackedValue: View {
    let label: LocalizedStringKey
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.footnote).foregroundStyle(.secondary)
            Text(value)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A failure shown in place, with the action that can fix it.
struct ErrorRow: View {
    let error: OperationsError
    var retry: (() async -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ToneLabel(text: error.message, symbol: "exclamationmark.triangle.fill", tone: .degraded)
                .font(.footnote)
            if let retry {
                Button("Try Again") { Task { await retry() } }
                    .font(.footnote)
            }
        }
    }
}

extension View {
    /// Offers the page to the person's other devices. A Mac continues it in
    /// the browser at the server's verified address; an iPhone or iPad
    /// opens the same page in Tilecast. The activity carries the
    /// installation and a Studio path only, never a credential, screenshot,
    /// or status, and is never indexed or predicted.
    func studioHandoff(_ kind: StudioActivity.Kind, path: String?, title: String) -> some View {
        modifier(StudioHandoffModifier(kind: kind, path: path, title: title))
    }
}

private struct StudioHandoffModifier: ViewModifier {
    let kind: StudioActivity.Kind
    let path: String?
    let title: String

    @Environment(WatchModel.self) private var model

    private var current: (activity: StudioActivity, url: URL?)? {
        guard let scope = model.scope, let server = model.selectedServer, let path,
              let activity = StudioActivity(kind: kind, installationID: scope.installationID, path: path, title: title) else { return nil }
        return (activity, WatchModel.address(server.url).flatMap { activity.webpageURL(on: $0) })
    }

    func body(content: Content) -> some View {
        let current = current
        content.userActivity(kind.activityType, isActive: current != nil) { activity in
            guard let current else { return }
            activity.title = current.activity.title
            activity.userInfo = current.activity.userInfo
            activity.webpageURL = current.url
            activity.isEligibleForHandoff = true
            activity.isEligibleForSearch = false
            activity.isEligibleForPublicIndexing = false
            activity.isEligibleForPrediction = false
        }
    }
}
