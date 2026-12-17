import SwiftUI
import TilecastClient
import TilecastOperations

// The operations vocabulary of the iOS and Watch apps: how a status,
// playback state, severity, attention reason, command, and phase read. The
// Server computes every value; this file maps names only. Both targets
// compile this one file, so the apps cannot drift apart.

/// What a color means. Every tone comes with a symbol and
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

/// How a computed screen status reads. The Server computes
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
    case "not_in_safe_mode": "The Player isn't in safe mode."
    case "synchronized_playback": "The screen plays in a synchronization group."
    case "assignment_scope_changed": "The screens this change reaches have changed."
    default: "The Server refused it."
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
