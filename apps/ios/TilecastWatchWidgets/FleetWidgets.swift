import AppIntents
import SwiftUI
import TilecastOperations
import WidgetKit

/// Complications and Smart Stack widgets. They read only the summaries
/// that the Watch app or the iPhone saved; the extension holds no
/// credential and makes no network request. A summary older than fifteen
/// minutes is shown as stale with its time, never as current, and a stale
/// summary never shows a count as if it were healthy.
@main
struct TilecastWatchWidgets: WidgetBundle {
    var body: some Widget {
        FleetHealthWidget()
        AttentionWidget()
        FavoriteScreenWidget()
        GroupHealthWidget()
    }
}

// MARK: Configuration

/// An installation with a saved summary. The ID is the installation ID, so
/// a configured widget keeps its installation when the app selects another
/// server.
struct InstallationEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Installation"
    static let defaultQuery = InstallationQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct InstallationQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [InstallationEntity] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [InstallationEntity] {
        (SnapshotStore.forMainBundle()?.all() ?? []).map {
            InstallationEntity(id: $0.installationID.uuidString.lowercased(), name: $0.installationName)
        }
    }
}

/// The summary for a configured installation, or the selected server's
/// when none is configured.
func summary(for installation: InstallationEntity?) -> FleetSnapshot? {
    guard let store = SnapshotStore.forMainBundle() else { return nil }
    guard let installation else { return store.preferred() }
    return store.all().first { $0.installationID.uuidString.lowercased() == installation.id }
}

struct SelectInstallationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Select Installation"
    static let description = IntentDescription("Choose the Tilecast installation to show.")

    @Parameter(title: "Installation")
    var installation: InstallationEntity?

    init() {}
}

/// A screen, named by its installation and its ID, so the same screen ID on
/// two installations is two entities.
struct ScreenEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Screen"
    static let defaultQuery = ScreenQuery()

    let id: String
    let name: String
    let installationName: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", subtitle: "\(installationName)")
    }

    var parts: (installationID: String, screenID: String)? { splitEntityID(id) }
}

struct ScreenQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [ScreenEntity] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }

    func entities(matching string: String) async throws -> [ScreenEntity] {
        try await suggestedEntities().filter { $0.name.localizedStandardContains(string) }
    }

    /// Favorites first, then the screens that need attention, then the rest
    /// of each summary's directory.
    func suggestedEntities() async throws -> [ScreenEntity] {
        var seen = Set<String>()
        return (SnapshotStore.forMainBundle()?.all() ?? []).flatMap { snapshot in
            (snapshot.favorites + snapshot.attention + (snapshot.directory ?? [])).compactMap { screen in
                let id = entityID(snapshot.installationID, screen.id)
                return seen.insert(id).inserted ? ScreenEntity(id: id, name: screen.name, installationName: snapshot.installationName) : nil
            }
        }
    }
}

struct GroupEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Display Group"
    static let defaultQuery = GroupQuery()

    let id: String
    let name: String
    let installationName: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", subtitle: "\(installationName)")
    }

    var parts: (installationID: String, groupID: String)? { splitEntityID(id).map { ($0.0, $0.1) } }
}

struct GroupQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [GroupEntity] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [GroupEntity] {
        var seen = Set<String>()
        return (SnapshotStore.forMainBundle()?.all() ?? []).flatMap { snapshot in
            ((snapshot.favoriteGroups ?? []) + (snapshot.groups ?? [])).compactMap { group in
                let id = entityID(snapshot.installationID, group.id)
                return seen.insert(id).inserted ? GroupEntity(id: id, name: group.name, installationName: snapshot.installationName) : nil
            }
        }
    }
}

func entityID(_ installationID: UUID, _ objectID: String) -> String {
    "\(installationID.uuidString.lowercased())/\(objectID)"
}

func splitEntityID(_ id: String) -> (String, String)? {
    let parts = id.split(separator: "/", maxSplits: 1).map(String.init)
    return parts.count == 2 ? (parts[0], parts[1]) : nil
}

func summary(installationID: String) -> FleetSnapshot? {
    SnapshotStore.forMainBundle()?.all().first { $0.installationID.uuidString.lowercased() == installationID }
}

struct SelectScreenIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Select Screen"
    static let description = IntentDescription("Choose a screen to show.")

    @Parameter(title: "Screen")
    var screen: ScreenEntity?

    init() {}
}

struct SelectGroupIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Select Display Group"
    static let description = IntentDescription("Choose a Display Group to show.")

    @Parameter(title: "Display Group")
    var group: GroupEntity?

    init() {}
}

// MARK: Timeline

struct FleetEntry: TimelineEntry {
    let date: Date
    let snapshot: FleetSnapshot?
    let relevance: TimelineEntryRelevance?

    var freshness: Freshness {
        snapshot.map { Freshness(age: date.timeIntervalSince($0.generatedAt)) } ?? .stale
    }

    var stale: Bool { freshness == .stale }

    var link: URL {
        WatchLink(.fleet, installationID: snapshot?.installationID).url
    }
}

/// One entry now and one at each freshness limit, so the widget turns
/// stale on time without a network request.
struct FleetProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> FleetEntry {
        FleetEntry(date: .now, snapshot: .placeholder, relevance: nil)
    }

    func snapshot(for configuration: SelectInstallationIntent, in context: Context) async -> FleetEntry {
        context.isPreview ? placeholder(in: context) : entries(summary(for: configuration.installation), now: .now).first!
    }

    func timeline(for configuration: SelectInstallationIntent, in context: Context) async -> Timeline<FleetEntry> {
        Timeline(entries: entries(summary(for: configuration.installation), now: .now), policy: .never)
    }

    func recommendations() -> [AppIntentRecommendation<SelectInstallationIntent>] {
        (SnapshotStore.forMainBundle()?.all() ?? []).map { snapshot in
            let intent = SelectInstallationIntent()
            intent.installation = InstallationEntity(id: snapshot.installationID.uuidString.lowercased(), name: snapshot.installationName)
            return AppIntentRecommendation(intent: intent, description: Text(snapshot.installationName))
        }
    }

    func entries(_ snapshot: FleetSnapshot?, now: Date) -> [FleetEntry] {
        var entries = [FleetEntry(date: now, snapshot: snapshot, relevance: snapshot.map { Self.relevance($0, at: now) })]
        if let snapshot {
            for limit in [Freshness.currentLimit, Freshness.agingLimit] {
                let date = snapshot.generatedAt.addingTimeInterval(limit + 1)
                if date > now { entries.append(FleetEntry(date: date, snapshot: snapshot, relevance: Self.relevance(snapshot, at: date))) }
            }
        }
        return entries
    }

    /// The Smart Stack raises the widget only for current problems. A
    /// healthy fleet or a stale summary scores zero, so neither a stale
    /// problem nor good news is promoted.
    static func relevance(_ snapshot: FleetSnapshot, at date: Date) -> TimelineEntryRelevance {
        guard snapshot.freshness(at: date) != .stale else { return TimelineEntryRelevance(score: 0) }
        let critical = snapshot.criticalIncidents ?? 0
        let score: Float = critical > 0 ? 100 : snapshot.attentionCount > 0 ? 60 : 0
        let remaining = snapshot.generatedAt.addingTimeInterval(Freshness.agingLimit).timeIntervalSince(date)
        return TimelineEntryRelevance(score: score, duration: max(remaining, 0))
    }
}

extension FleetSnapshot {
    static let placeholder = FleetSnapshot(
        serverID: UUID(), installationID: UUID(), installationName: "Tilecast", generatedAt: .now,
        totalScreens: 12, onlineScreens: 11, attentionCount: 1, activeIncidents: 1, criticalIncidents: 0,
        activeDeployments: 0, attention: [.init(id: "lobby", name: "Lobby", status: "stale", playback: "unknown", needsAttention: true)],
        favorites: [], favoriteGroups: [.init(id: "wall", name: "Front Hall", total: 3, online: 3, attention: 0)]
    )
}

// MARK: Fleet health

struct FleetHealthWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "org.tilecast.fleet-health", intent: SelectInstallationIntent.self, provider: FleetProvider()) { entry in
            FleetHealthView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(entry.link)
        }
        .configurationDisplayName("Fleet Health")
        .description("Screens online and screens that need attention.")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline, .accessoryCorner])
    }
}

struct FleetHealthView: View {
    let entry: FleetEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode

    var body: some View {
        if let snapshot = entry.snapshot {
            switch family {
            case .accessoryCircular:
                Gauge(value: Double(snapshot.onlineScreens), in: 0...Double(max(snapshot.totalScreens, 1))) {
                    Image(systemName: entry.stale ? "exclamationmark.arrow.circlepath" : "rectangle.on.rectangle")
                } currentValueLabel: {
                    if entry.stale {
                        Image(systemName: "exclamationmark.arrow.circlepath")
                    } else {
                        Text("\(snapshot.onlineScreens)")
                    }
                }
                .gaugeStyle(.accessoryCircular)
                .tint(entry.stale ? .gray : snapshot.attentionCount > 0 ? .orange : .green)
                .widgetAccentable()
                .accessibilityLabel(entry.stale
                                    ? Text("Stale since \(Text(snapshot.generatedAt, style: .time))")
                                    : Text("\(snapshot.onlineScreens) of \(snapshot.totalScreens) online"))
            case .accessoryCorner:
                Image(systemName: entry.stale ? "exclamationmark.arrow.circlepath" : snapshot.attentionCount > 0 ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                    .font(.title3)
                    .widgetAccentable()
                    .widgetLabel {
                        Text(entry.stale ? "Stale" : snapshot.attentionCount > 0
                             ? "\(snapshot.onlineScreens)/\(snapshot.totalScreens) · \(snapshot.attentionCount) attention"
                             : "\(snapshot.onlineScreens)/\(snapshot.totalScreens) online")
                    }
            case .accessoryInline:
                Text(entry.stale
                     ? "Tilecast: stale since \(Text(snapshot.generatedAt, style: .time))"
                     : "\(snapshot.onlineScreens)/\(snapshot.totalScreens) online · \(snapshot.attentionCount) attention")
            default:
                VStack(alignment: .leading, spacing: 1) {
                    Text(snapshot.installationName)
                        .font(.headline)
                        .widgetAccentable()
                        .lineLimit(1)
                    Text("\(snapshot.onlineScreens) of \(snapshot.totalScreens) online")
                    if snapshot.attentionCount > 0 {
                        Label("\(snapshot.attentionCount) need attention", systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(renderingMode == .fullColor && !entry.stale ? .orange : .primary)
                    }
                    UpdatedText(entry: entry, snapshot: snapshot)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else {
            NoSummaryView()
        }
    }
}

struct UpdatedText: View {
    let entry: FleetEntry
    let snapshot: FleetSnapshot

    var body: some View {
        Group {
            if entry.stale {
                Label { Text("Stale since \(Text(snapshot.generatedAt, style: .time))") } icon: {
                    Image(systemName: "exclamationmark.arrow.circlepath")
                }
            } else {
                Text("Updated \(Text(snapshot.generatedAt, style: .time))")
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
}

struct NoSummaryView: View {
    var body: some View {
        Label("Open Tilecast", systemImage: "rectangle.on.rectangle")
            .font(.footnote)
    }
}

// MARK: Attention

struct AttentionWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "org.tilecast.attention", intent: SelectInstallationIntent.self, provider: FleetProvider()) { entry in
            AttentionView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(attentionLink(entry))
        }
        .configurationDisplayName("Needs Attention")
        .description("The screens and incidents that need attention.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular])
    }

    private func attentionLink(_ entry: FleetEntry) -> URL {
        guard let snapshot = entry.snapshot, let first = snapshot.attention.first, !entry.stale else { return entry.link }
        return WatchLink(.screen(first.id), installationID: snapshot.installationID).url
    }
}

struct AttentionView: View {
    let entry: FleetEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let snapshot = entry.snapshot {
            if family == .accessoryCircular {
                VStack(spacing: 0) {
                    if entry.stale {
                        // A stale count could be zero while screens fail.
                        Image(systemName: "exclamationmark.arrow.circlepath")
                        Text("Stale").font(.caption2)
                    } else {
                        Image(systemName: snapshot.attentionCount > 0 ? "exclamationmark.triangle.fill" : "checkmark.seal")
                        Text("\(snapshot.attentionCount)").font(.headline)
                    }
                }
                .widgetAccentable()
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(entry.stale
                                    ? Text("Stale since \(Text(snapshot.generatedAt, style: .time))")
                                    : Text("\(snapshot.attentionCount) need attention"))
            } else {
                VStack(alignment: .leading, spacing: 1) {
                    if entry.stale {
                        Text(snapshot.installationName).font(.headline).widgetAccentable().lineLimit(1)
                        Text("Open Tilecast for current problems.").lineLimit(2)
                    } else if snapshot.attentionCount == 0 {
                        Label("No screens need attention", systemImage: "checkmark.seal")
                    } else {
                        Text("\(snapshot.attentionCount) need attention").font(.headline).widgetAccentable()
                        ForEach(snapshot.attention.prefix(2)) { screen in
                            Text(screen.name).lineLimit(1)
                        }
                    }
                    if !entry.stale, let incidents = snapshot.activeIncidents, incidents > 0 {
                        Text("\(incidents) open incidents").font(.footnote)
                    }
                    UpdatedText(entry: entry, snapshot: snapshot)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else {
            NoSummaryView()
        }
    }
}

// MARK: Screen

struct ScreenEntry: TimelineEntry {
    let date: Date
    let snapshot: FleetSnapshot?
    let screen: FleetSnapshot.Screen?
    let chosen: Bool

    var stale: Bool { snapshot.map { Freshness(age: date.timeIntervalSince($0.generatedAt)) == .stale } ?? true }
}

struct ScreenProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> ScreenEntry {
        ScreenEntry(date: .now, snapshot: .placeholder, screen: FleetSnapshot.placeholder.attention.first, chosen: true)
    }

    func snapshot(for configuration: SelectScreenIntent, in context: Context) async -> ScreenEntry {
        context.isPreview ? placeholder(in: context) : entry(for: configuration, now: .now)
    }

    func timeline(for configuration: SelectScreenIntent, in context: Context) async -> Timeline<ScreenEntry> {
        let now = Date.now
        let current = entry(for: configuration, now: now)
        var entries = [current]
        if let snapshot = current.snapshot {
            let staleAt = snapshot.generatedAt.addingTimeInterval(Freshness.agingLimit + 1)
            if staleAt > now { entries.append(ScreenEntry(date: staleAt, snapshot: snapshot, screen: current.screen, chosen: current.chosen)) }
        }
        return Timeline(entries: entries, policy: .never)
    }

    func recommendations() -> [AppIntentRecommendation<SelectScreenIntent>] {
        (SnapshotStore.forMainBundle()?.all() ?? []).flatMap { snapshot in
            snapshot.favorites.prefix(3).map { screen in
                let intent = SelectScreenIntent()
                intent.screen = ScreenEntity(id: entityID(snapshot.installationID, screen.id), name: screen.name, installationName: snapshot.installationName)
                return AppIntentRecommendation(intent: intent, description: Text(screen.name))
            }
        }
    }

    /// The configured screen, or the first favorite of the selected server
    /// when none is configured.
    private func entry(for configuration: SelectScreenIntent, now: Date) -> ScreenEntry {
        if let parts = configuration.screen?.parts {
            let snapshot = summary(installationID: parts.installationID)
            return ScreenEntry(date: now, snapshot: snapshot, screen: snapshot?.screen(id: parts.screenID), chosen: true)
        }
        let snapshot = SnapshotStore.forMainBundle()?.preferred()
        return ScreenEntry(date: now, snapshot: snapshot, screen: snapshot?.favorites.first, chosen: false)
    }
}

struct FavoriteScreenWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "org.tilecast.favorite-screen", intent: SelectScreenIntent.self, provider: ScreenProvider()) { entry in
            FavoriteScreenView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(link(entry))
        }
        .configurationDisplayName("Screen Health")
        .description("The status of one screen.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline, .accessoryCorner])
    }

    private func link(_ entry: ScreenEntry) -> URL {
        guard let snapshot = entry.snapshot else { return WatchLink(.fleet, installationID: nil).url }
        guard let screen = entry.screen else { return WatchLink(.screens, installationID: snapshot.installationID).url }
        return WatchLink(.screen(screen.id), installationID: snapshot.installationID).url
    }
}

struct FavoriteScreenView: View {
    let entry: ScreenEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let screen = entry.screen, let snapshot = entry.snapshot {
            let symbol = entry.stale ? "exclamationmark.arrow.circlepath" : screenSymbol(screen.status)
            let status = entry.stale ? Text("Stale") : Text(screenStatusText(screen.status))
            switch family {
            case .accessoryCircular:
                if entry.stale {
                    VStack(spacing: 0) {
                        status.font(.caption2)
                        Text(snapshot.generatedAt, style: .relative).font(.system(size: 9)).lineLimit(1).minimumScaleFactor(0.6)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel(Text(screen.name) + Text(verbatim: ": ") + status + Text(verbatim: ", ") + Text(snapshot.generatedAt, style: .relative))
                } else {
                    Image(systemName: symbol)
                        .font(.title3)
                        .widgetAccentable()
                        .accessibilityLabel(Text("\(screen.name): \(status)"))
                }
            case .accessoryCorner:
                Image(systemName: symbol)
                    .font(.title3)
                    .widgetAccentable()
                    .widgetLabel {
                        if entry.stale {
                            status + Text(verbatim: " · ") + Text(snapshot.generatedAt, style: .relative)
                        } else {
                            Text("\(screen.name): \(status)")
                        }
                    }
            case .accessoryInline:
                if entry.stale {
                    status + Text(verbatim: " · ") + Text(snapshot.generatedAt, style: .relative)
                } else {
                    Text("\(screen.name): \(status)")
                }
            default:
                VStack(alignment: .leading, spacing: 1) {
                    Text(screen.name).font(.headline).widgetAccentable().lineLimit(1)
                    Label { status } icon: { Image(systemName: symbol) }
                    UpdatedText(entry: FleetEntry(date: entry.date, snapshot: snapshot, relevance: nil), snapshot: snapshot)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else if entry.chosen {
            Label("Screen not in the summary", systemImage: "questionmark.circle").font(.footnote)
        } else {
            Label("Add a favorite in Tilecast", systemImage: "star").font(.footnote)
        }
    }
}

// MARK: Display Group

struct GroupEntry: TimelineEntry {
    let date: Date
    let snapshot: FleetSnapshot?
    let group: FleetSnapshot.Group?
    let chosen: Bool

    var stale: Bool { snapshot.map { Freshness(age: date.timeIntervalSince($0.generatedAt)) == .stale } ?? true }
}

struct GroupProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> GroupEntry {
        GroupEntry(date: .now, snapshot: .placeholder, group: FleetSnapshot.placeholder.favoriteGroups?.first, chosen: true)
    }

    func snapshot(for configuration: SelectGroupIntent, in context: Context) async -> GroupEntry {
        context.isPreview ? placeholder(in: context) : entry(for: configuration, now: .now)
    }

    func timeline(for configuration: SelectGroupIntent, in context: Context) async -> Timeline<GroupEntry> {
        let now = Date.now
        let current = entry(for: configuration, now: now)
        var entries = [current]
        if let snapshot = current.snapshot {
            let staleAt = snapshot.generatedAt.addingTimeInterval(Freshness.agingLimit + 1)
            if staleAt > now { entries.append(GroupEntry(date: staleAt, snapshot: snapshot, group: current.group, chosen: current.chosen)) }
        }
        return Timeline(entries: entries, policy: .never)
    }

    func recommendations() -> [AppIntentRecommendation<SelectGroupIntent>] {
        (SnapshotStore.forMainBundle()?.all() ?? []).flatMap { snapshot in
            (snapshot.favoriteGroups ?? []).prefix(3).map { group in
                let intent = SelectGroupIntent()
                intent.group = GroupEntity(id: entityID(snapshot.installationID, group.id), name: group.name, installationName: snapshot.installationName)
                return AppIntentRecommendation(intent: intent, description: Text(group.name))
            }
        }
    }

    private func entry(for configuration: SelectGroupIntent, now: Date) -> GroupEntry {
        if let parts = configuration.group?.parts {
            let snapshot = summary(installationID: parts.installationID)
            return GroupEntry(date: now, snapshot: snapshot, group: snapshot?.group(id: parts.groupID), chosen: true)
        }
        let snapshot = SnapshotStore.forMainBundle()?.preferred()
        return GroupEntry(date: now, snapshot: snapshot, group: snapshot?.favoriteGroups?.first, chosen: false)
    }
}

struct GroupHealthWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "org.tilecast.group-health", intent: SelectGroupIntent.self, provider: GroupProvider()) { entry in
            GroupHealthView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(link(entry))
        }
        .configurationDisplayName("Display Group Health")
        .description("How many screens of one Display Group are online.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline])
    }

    private func link(_ entry: GroupEntry) -> URL {
        guard let snapshot = entry.snapshot else { return WatchLink(.fleet, installationID: nil).url }
        guard let group = entry.group else { return WatchLink(.fleet, installationID: snapshot.installationID).url }
        return WatchLink(.group(group.id), installationID: snapshot.installationID).url
    }
}

struct GroupHealthView: View {
    let entry: GroupEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let group = entry.group, let snapshot = entry.snapshot {
            switch family {
            case .accessoryCircular:
                if entry.stale {
                    VStack(spacing: 0) {
                        Text("Stale").font(.caption2)
                        Text(snapshot.generatedAt, style: .relative).font(.system(size: 9)).lineLimit(1).minimumScaleFactor(0.6)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel(Text(group.name) + Text(verbatim: ": ") + Text("Stale") + Text(verbatim: ", ") + Text(snapshot.generatedAt, style: .relative))
                } else {
                Gauge(value: Double(group.online), in: 0...Double(max(group.total, 1))) {
                    Image(systemName: "rectangle.3.group")
                } currentValueLabel: {
                    if entry.stale {
                        Image(systemName: "exclamationmark.arrow.circlepath")
                    } else {
                        Text("\(group.online)")
                    }
                }
                .gaugeStyle(.accessoryCircular)
                .tint(entry.stale ? .gray : group.attention > 0 || group.online < group.total ? .orange : .green)
                .widgetAccentable()
                .accessibilityLabel(entry.stale ? Text("\(group.name): stale") : Text("\(group.name): \(group.online) of \(group.total) online"))
                }
            case .accessoryInline:
                if entry.stale {
                    Text("Stale") + Text(verbatim: " · ") + Text(snapshot.generatedAt, style: .relative)
                } else {
                    Text(entry.stale ? "\(group.name): stale" : "\(group.name): \(group.online)/\(group.total) online")
                }
            default:
                VStack(alignment: .leading, spacing: 1) {
                    Text(group.name).font(.headline).widgetAccentable().lineLimit(1)
                    if entry.stale {
                        Text("Open Tilecast for the current state.")
                    } else {
                        Text("\(group.online) of \(group.total) online")
                        if group.attention > 0 {
                            Label("\(group.attention) need attention", systemImage: "exclamationmark.triangle.fill")
                        }
                    }
                    UpdatedText(entry: FleetEntry(date: entry.date, snapshot: snapshot, relevance: nil), snapshot: snapshot)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else if entry.chosen {
            Label("Group not in the summary", systemImage: "questionmark.circle").font(.footnote)
        } else {
            Label("Add a favorite group in Tilecast", systemImage: "star").font(.footnote)
        }
    }
}

func screenSymbol(_ status: String) -> String {
    switch status {
    case "online", "recent": "checkmark.circle.fill"
    case "stale": "exclamationmark.circle.fill"
    case "offline": "xmark.circle.fill"
    default: "questionmark.circle"
    }
}

func screenStatusText(_ status: String) -> LocalizedStringResource {
    switch status {
    case "online": "Online"
    case "recent": "Recently seen"
    case "stale": "Stale"
    case "offline": "Offline"
    case "disabled": "Disabled"
    case "revoked": "Revoked"
    case "awaiting_player": "Awaiting Player"
    default: "Unknown"
    }
}
