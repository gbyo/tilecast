import SwiftUI
import TilecastOperations

// How the Overview's Server facts read. The Server decides every value;
// this file chooses words only, the same words Studio uses.

/// Studio's one-sentence fleet summary for the Server's recap facts.
func recapText(_ recap: FleetRecap) -> LocalizedStringResource {
    let online = recap.online
    let total = recap.total
    let count = recap.attention.count
    let attention = recap.attention.kind
    switch recap.kind {
    case "singleScreenHealthyPlayback":
        return "Your screen is online and reporting healthy playback."
    case "singleScreenNoHealthyPlayback":
        return "Your screen is online, but it isn’t reporting healthy playback."
    case "singleScreen":
        switch (online > 0, attention == "none") {
        case (true, true): return "Your screen is online."
        case (true, false): return "Your screen is online, but it needs attention."
        case (false, true): return "Your screen isn’t online."
        case (false, false): return "Your screen isn’t online, and it needs attention."
        }
    case "allOnlineHealthyPlayback":
        return "All \(total) screens are online and reporting healthy playback."
    case "allOnlineNoHealthyPlayback":
        return "All \(total) screens are online, but none is reporting healthy playback."
    case "allOnline":
        switch attention {
        case "exact": return "All \(total) screens are online, but \(count) need attention."
        case "atLeast": return "All \(total) screens are online, but at least \(count) need attention."
        default: return "All \(total) screens are online."
        }
    case "mostOnline":
        switch attention {
        case "exact": return "Most of your fleet is online, but \(count) screens need attention."
        case "atLeast": return "Most of your fleet is online, but at least \(count) screens need attention."
        default: return "Most of your fleet is online."
        }
    case "fewOnline":
        switch attention {
        case "exact": return "Only \(online) of \(total) screens are online, and \(count) need attention."
        case "atLeast": return "Only \(online) of \(total) screens are online, and at least \(count) need attention."
        default: return "Only \(online) of \(total) screens are online."
        }
    case "noneOnline":
        switch attention {
        case "exact": return "No screens are online, and \(count) need attention."
        case "atLeast": return "No screens are online, and at least \(count) need attention."
        default: return "No screens are online."
        }
    default:
        // someOnline, and a kind from a newer Server.
        switch attention {
        case "exact": return "\(online) of \(total) screens are online, and \(count) need attention."
        case "atLeast": return "\(online) of \(total) screens are online, and at least \(count) need attention."
        default: return "\(online) of \(total) screens are online."
        }
    }
}

extension OverviewSection {
    var title: LocalizedStringResource {
        switch self {
        case .attention: "Needs Attention"
        case .quickActions: "Quick Actions"
        case .favorites: "Favorites"
        case .onAir: "On Air"
        case .comingUp: "Coming Up"
        case .availability: "Availability"
        case .updates: "Player Updates"
        case .activity: "Recent Activity"
        case .contentHealth: "Content Health"
        case .recommendations: "Recommendations"
        }
    }

    var symbol: String {
        switch self {
        case .attention: "exclamationmark.triangle"
        case .quickActions: "bolt"
        case .favorites: "star"
        case .onAir: "dot.radiowaves.left.and.right"
        case .comingUp: "calendar"
        case .availability: "chart.bar.xaxis"
        case .updates: "arrow.down.circle"
        case .activity: "clock.arrow.circlepath"
        case .contentHealth: "heart.text.square"
        case .recommendations: "lightbulb"
        }
    }
}

/// A Studio recommendation by its Server ID.
struct RecommendationText {
    let title: LocalizedStringResource
    let detail: LocalizedStringResource
    let symbol: String

    init(_ item: OverviewRecommendation) {
        let count = item.count ?? 0
        switch item.id {
        case "legacy":
            (title, detail, symbol) = ("Review legacy Linux Players",
                                       "Legacy Linux Players: \(count). Check whether Tilecast Edge is suitable before migrating.",
                                       "exclamationmark.arrow.trianglehead.2.clockwise.rotate.90")
        case "updates":
            (title, detail, symbol) = ("Update your Players",
                                       "Available Player updates: \(count). Review compatible releases before deploying.",
                                       "arrow.down.circle")
        case "backups":
            (title, detail, symbol) = ("Review your backups",
                                       "Check your backup schedule and make sure a recent backup is available.",
                                       "externaldrive.badge.timemachine")
        case "https":
            (title, detail, symbol) = ("Use HTTPS",
                                       "Studio is using an unencrypted connection. Use HTTPS before exposing your Server outside a trusted LAN.",
                                       "lock.open")
        case "unassigned":
            (title, detail, symbol) = ("Assign content to screens",
                                       "Screens without assigned content: \(count). Give them something to play.",
                                       "rectangle.dashed")
        case "groups":
            (title, detail, symbol) = ("Manage screens together",
                                       "Screens assigned content with the same name: \(count). Consider a Display Group if they should show the same content.",
                                       "rectangle.3.group")
        case "playback":
            (title, detail, symbol) = ("Investigate playback failures",
                                       "Affected screens: \(count). Review active playback incidents to find the cause.",
                                       "exclamationmark.triangle")
        default:
            (title, detail, symbol) = ("Recommendation", "Review this in Studio.", "lightbulb")
        }
    }
}

/// A first-run step by its Server ID.
struct SetupStepText {
    let title: LocalizedStringResource
    let detail: LocalizedStringResource

    init(_ id: String) {
        switch id {
        case "screen": (title, detail) = ("Pair a screen", "Install Tilecast Player on a display and pair it with this Server.")
        case "content": (title, detail) = ("Add content", "Upload media, or create a playlist or Layout.")
        case "assign": (title, detail) = ("Assign content", "Choose what a screen shows by default.")
        case "playback": (title, detail) = ("Confirm playback", "A Player reports healthy playback.")
        default: (title, detail) = ("Set up", "Finish this step in Studio.")
        }
    }
}

/// How a Takeover class reads. Emergency and life-safety Takeovers are
/// critical; the Server applies their precedence.
struct TakeoverStyle {
    let label: LocalizedStringResource
    let tone: Tone
    /// A class that preempts every other content.
    let isCritical: Bool

    init(_ takeoverClass: String?) {
        isCritical = takeoverClass == "life_safety" || takeoverClass == "emergency"
        switch takeoverClass {
        case "life_safety": (label, tone) = ("Life-safety Takeover", .critical)
        case "emergency": (label, tone) = ("Emergency Takeover", .critical)
        case "automation": (label, tone) = ("Automated Takeover", .active)
        default: (label, tone) = ("Takeover", .degraded)
        }
    }
}

/// The symbol of a playlist or a Layout.
func contentSymbol(_ type: String?) -> String {
    switch type {
    case "layout": "rectangle.3.group"
    case "playlist": "list.and.film"
    default: "play.rectangle"
    }
}

extension UptimeWindow {
    var label: LocalizedStringResource {
        switch self {
        case .day: "24 Hours"
        case .week: "7 Days"
        case .month: "30 Days"
        }
    }

    var shortLabel: LocalizedStringResource {
        switch self {
        case .day: "24H"
        case .week: "7D"
        case .month: "30D"
        }
    }
}

extension AvailabilitySummary.Point.Series {
    var label: LocalizedStringResource {
        switch self {
        case .up: "Available"
        case .impaired: "Playback impaired"
        case .down: "Down"
        case .unknown: "Not reported"
        }
    }

    /// Available time is the quiet background of each bar, so the small
    /// impaired and down segments are what the eye finds.
    var color: Color {
        switch self {
        case .up: .green.opacity(0.4)
        case .impaired: .orange
        case .down: .red
        case .unknown: Color(uiColor: .systemGray4)
        }
    }
}
