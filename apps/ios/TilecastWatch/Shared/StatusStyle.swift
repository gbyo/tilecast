import SwiftUI
import TilecastOperations

/// How a computed screen status reads on the Watch. Every status pairs its
/// color with a symbol and text, so color is never the only signal. The
/// Server computes the status; this maps names only.
struct ScreenStatusStyle {
    let label: LocalizedStringResource
    let symbol: String
    let color: Color

    init(_ status: String) {
        switch status {
        case "online": (label, symbol, color) = ("Online", "checkmark.circle.fill", .green)
        case "recent": (label, symbol, color) = ("Recently seen", "clock.fill", .green)
        case "stale": (label, symbol, color) = ("Stale", "exclamationmark.circle.fill", .orange)
        case "offline": (label, symbol, color) = ("Offline", "xmark.circle.fill", .red)
        case "disabled": (label, symbol, color) = ("Disabled", "pause.circle.fill", .secondary)
        case "revoked": (label, symbol, color) = ("Revoked", "minus.circle.fill", .secondary)
        case "awaiting_player": (label, symbol, color) = ("Awaiting Player", "hourglass.circle.fill", .blue)
        default: (label, symbol, color) = ("Unknown", "questionmark.circle.fill", .secondary)
        }
    }
}

/// How the Server's playback health reads.
struct PlaybackStyle {
    let label: LocalizedStringResource
    let symbol: String
    let color: Color

    init(_ state: String) {
        switch state {
        case "healthy": (label, symbol, color) = ("Playing normally", "play.circle.fill", .green)
        case "impaired": (label, symbol, color) = ("Playback impaired", "exclamationmark.triangle.fill", .orange)
        case "offline": (label, symbol, color) = ("Not playing", "stop.circle.fill", .red)
        case "unmeasured": (label, symbol, color) = ("Playback not reported", "questionmark.circle", .secondary)
        default: (label, symbol, color) = ("Playback unknown", "questionmark.circle", .secondary)
        }
    }
}

/// How an incident severity reads.
struct SeverityStyle {
    let label: LocalizedStringResource
    let color: Color

    init(_ severity: String) {
        switch severity {
        case "critical": (label, color) = ("Critical", .red)
        case "warning": (label, color) = ("Warning", .orange)
        default: (label, color) = ("Information", .blue)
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

extension OperationsError {
    /// What the person can do about the failure.
    var message: LocalizedStringResource {
        switch self {
        case .unauthenticated: "Sign in again in Tilecast on iPhone."
        case .forbidden: "Your account can't do this."
        case .notFound: "This is no longer available."
        case .conflict: "The Server refused this because of the screen's current state."
        case .invalid: "The Server refused this request."
        case .rateLimited: "Too many requests. Try again shortly."
        case .unavailable: "The Server can't be reached."
        case .relayUnreachable: "Your iPhone isn't reachable."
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
            .foregroundStyle(freshness == .stale ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
            .accessibilityElement(children: .combine)
        }
    }
}

struct StatusLabel: View {
    let status: String

    var body: some View {
        let style = ScreenStatusStyle(status)
        Label { Text(style.label) } icon: { Image(systemName: style.symbol).foregroundStyle(style.color) }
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
