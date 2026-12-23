import SwiftUI
import TilecastClient
import TilecastOperations

/// What a color means on the Watch. Every tone comes with a symbol and
/// text, so color is never the only signal.
enum Tone {
    case healthy, degraded, critical, active, neutral

    var color: Color {
        switch self {
        case .healthy: .green
        case .degraded: .orange
        case .critical: .red
        case .active: .accentColor
        case .neutral: .secondary
        }
    }
}

/// How a computed screen status reads on the Watch. The Server computes
/// the status; this maps names only.
struct ScreenStatusStyle {
    let label: LocalizedStringResource
    let symbol: String
    let tone: Tone
    var color: Color { tone.color }

    init(_ status: String) {
        switch status {
        case "online": (label, symbol, tone) = ("Online", "checkmark.circle.fill", .healthy)
        case "recent": (label, symbol, tone) = ("Recently seen", "clock.fill", .healthy)
        case "stale": (label, symbol, tone) = ("Stale", "exclamationmark.circle.fill", .degraded)
        case "offline": (label, symbol, tone) = ("Offline", "xmark.circle.fill", .critical)
        case "disabled": (label, symbol, tone) = ("Disabled", "pause.circle.fill", .neutral)
        case "revoked": (label, symbol, tone) = ("Revoked", "minus.circle.fill", .neutral)
        case "awaiting_player": (label, symbol, tone) = ("Awaiting Player", "hourglass.circle.fill", .active)
        default: (label, symbol, tone) = ("Unknown", "questionmark.circle.fill", .neutral)
        }
    }

    /// Whether the Player is connected or was seen within two minutes.
    static func isConnected(_ status: String) -> Bool { status == "online" || status == "recent" }
}

/// How the Server's playback health reads.
struct PlaybackStyle {
    let label: LocalizedStringResource
    let symbol: String
    let tone: Tone
    var color: Color { tone.color }

    init(_ state: String) {
        switch state {
        case "healthy": (label, symbol, tone) = ("Playing normally", "play.circle.fill", .healthy)
        case "impaired": (label, symbol, tone) = ("Playback impaired", "exclamationmark.triangle.fill", .degraded)
        case "offline": (label, symbol, tone) = ("Not playing", "stop.circle.fill", .critical)
        case "unmeasured": (label, symbol, tone) = ("Playback not reported", "questionmark.circle", .neutral)
        default: (label, symbol, tone) = ("Playback unknown", "questionmark.circle", .neutral)
        }
    }
}

/// How an incident severity reads.
struct SeverityStyle {
    let label: LocalizedStringResource
    let symbol: String
    let tone: Tone
    var color: Color { tone.color }

    init(_ severity: String) {
        switch severity {
        case "critical": (label, symbol, tone) = ("Critical", "exclamationmark.octagon.fill", .critical)
        case "warning": (label, symbol, tone) = ("Warning", "exclamationmark.triangle.fill", .degraded)
        default: (label, symbol, tone) = ("Information", "info.circle.fill", .active)
        }
    }
}

/// Text for an attention reason. The reasons come from the Server.
func attentionText(_ reason: AttentionReason) -> LocalizedStringResource {
    switch reason.kind {
    case "status": ScreenStatusStyle(reason.status ?? "").label
    case "incident": reason.severity == "critical" ? "Critical incident" : "Open incident"
    case "playback": "Playback problem"
    default: "Needs attention"
    }
}

/// The symbol and tone of what needs attention, so a connected screen
/// with an incident never shows a healthy mark.
func attentionStyle(_ reason: AttentionReason) -> (symbol: String, tone: Tone) {
    switch reason.kind {
    case "status":
        let style = ScreenStatusStyle(reason.status ?? "")
        return (style.symbol, style.tone)
    case "incident":
        let style = SeverityStyle(reason.severity ?? "")
        return (style.symbol, style.tone)
    case "playback": return ("exclamationmark.triangle.fill", .degraded)
    default: return ("exclamationmark.circle.fill", .degraded)
    }
}

/// A Player command by its action ID or command type: its name, symbol,
/// and whether it interrupts what the screen shows. Disruptive commands
/// ask first; the rest send on the first tap.
struct ScreenActionStyle {
    let label: LocalizedStringResource
    let symbol: String
    let disruptive: Bool

    init(_ id: String) {
        switch id {
        case "identify", "identify_screen": (label, symbol, disruptive) = ("Identify", "rectangle.badge.checkmark", false)
        case "sync", "sync_now": (label, symbol, disruptive) = ("Sync Content", "arrow.triangle.2.circlepath", false)
        case "reload", "reload_playback": (label, symbol, disruptive) = ("Reload Playback", "arrow.clockwise", true)
        case "restart", "restart_player_process": (label, symbol, disruptive) = ("Restart Player", "power", true)
        case "display_on", "display_power_on": (label, symbol, disruptive) = ("Turn Display On", "sun.max", false)
        case "display_off", "display_power_off": (label, symbol, disruptive) = ("Turn Display Off", "moon", true)
        default: (label, symbol, disruptive) = ("Player Command", "terminal", true)
        }
    }
}

/// Text for each command phase. Success is shown only when the Player
/// reports it.
struct CommandPhaseText {
    let label: LocalizedStringResource
    let symbol: String
    let tone: Tone

    init(_ phase: CommandPhase) {
        switch phase {
        case .sending: (label, symbol, tone) = ("Sending", "arrow.up.circle", .active)
        case .queued: (label, symbol, tone) = ("Waiting for the Player", "clock", .active)
        case .delivered: (label, symbol, tone) = ("The Player received it", "tray.and.arrow.down", .active)
        case .running: (label, symbol, tone) = ("Running", "gearshape", .active)
        case .succeeded: (label, symbol, tone) = ("Done", "checkmark.circle.fill", .healthy)
        case .failed: (label, symbol, tone) = ("Failed", "xmark.octagon.fill", .critical)
        case .expired: (label, symbol, tone) = ("Expired before it ran", "clock.badge.xmark", .critical)
        case .cancelled: (label, symbol, tone) = ("Skipped", "minus.circle", .neutral)
        case .unconfirmed: (label, symbol, tone) = ("Not confirmed yet", "questionmark.circle", .degraded)
        }
    }
}

/// Text for a whole tracked operation.
struct OperationPhaseText {
    let label: LocalizedStringResource
    let symbol: String
    let tone: Tone

    init(_ phase: TrackedOperation.Phase) {
        switch phase {
        case .sending: (label, symbol, tone) = ("Sending", "arrow.up.circle", .active)
        case .inProgress: (label, symbol, tone) = ("In progress", "clock", .active)
        case .succeeded: (label, symbol, tone) = ("Done", "checkmark.circle.fill", .healthy)
        case .partial: (label, symbol, tone) = ("Partly done", "circle.lefthalf.filled", .degraded)
        case .failed: (label, symbol, tone) = ("Failed", "xmark.octagon.fill", .critical)
        case .unconfirmed: (label, symbol, tone) = ("Not confirmed yet", "questionmark.circle", .degraded)
        case .refused: (label, symbol, tone) = ("Not sent", "xmark.circle", .critical)
        case .showNow(let phase):
            switch phase {
            case .submitted: (label, symbol, tone) = ("Accepted by the Server", "paperplane", .active)
            case .preparing: (label, symbol, tone) = ("Preparing on the Player", "hourglass", .active)
            case .playing: (label, symbol, tone) = ("Playing", "play.circle.fill", .healthy)
            case .blockedByTakeover: (label, symbol, tone) = ("Held back by a Takeover", "exclamationmark.bubble.fill", .degraded)
            case .groupActive(let blocked) where blocked > 0:
                (label, symbol, tone) = ("Active; \(blocked) screens show a Takeover", "exclamationmark.bubble.fill", .degraded)
            case .groupActive: (label, symbol, tone) = ("Active on the group", "play.circle.fill", .healthy)
            case .ended: (label, symbol, tone) = ("Ended", "stop.circle", .neutral)
            }
        }
    }
}

/// Why the Server skipped or refused a member, or why an action or a
/// capture is unavailable.
func reasonText(_ code: String) -> LocalizedStringResource {
    switch code {
    case "screen_archived": "The screen is archived."
    case "screen_disabled": "The screen is disabled."
    case "no_active_credential": "The screen has no active Player credential."
    case "unsupported_by_player": "This Player doesn't support it."
    case "unsupported_by_display": "The display doesn't support it."
    case "permission_denied": "Your account can't do this."
    case "no_eligible_screens": "No screen in the group can do this."
    case "command_limit_reached": "Too many commands are waiting for this screen."
    case "command_idempotency_conflict", "screen_not_found": "The Server refused it for this screen."
    case "protected_content": "The screen shows protected content."
    case "not_connected": "The Player isn't connected."
    default: "The Server refused it."
    }
}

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

/// A symbol in its tone beside its text.
struct ToneLabel: View {
    private let text: Text
    let symbol: String
    let tone: Tone

    init(text: LocalizedStringResource, symbol: String, tone: Tone) {
        self.text = Text(text)
        self.symbol = symbol
        self.tone = tone
    }

    /// Text from the Server, such as an incident title, shown as it is.
    init(verbatim: String, symbol: String, tone: Tone) {
        text = Text(verbatim: verbatim)
        self.symbol = symbol
        self.tone = tone
    }

    var body: some View {
        Label {
            text
        } icon: {
            Image(systemName: symbol)
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(tone.color)
        }
    }
}

struct StatusLabel: View {
    let status: String

    var body: some View {
        let style = ScreenStatusStyle(status)
        ToneLabel(text: style.label, symbol: style.symbol, tone: style.tone)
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
