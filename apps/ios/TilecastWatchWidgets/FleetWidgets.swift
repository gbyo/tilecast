import AppIntents
import SwiftUI
import TilecastOperations
import WidgetKit

/// Complications and Smart Stack widgets. They read only the summary that
/// the Watch app or the iPhone saved; the extension holds no credential and
/// makes no network request. A summary older than fifteen minutes is shown
/// as stale with its time, never as current.
@main
struct TilecastWatchWidgets: WidgetBundle {
    var body: some Widget {
        FleetHealthWidget()
        AttentionWidget()
        FavoriteScreenWidget()
    }
}

struct FleetEntry: TimelineEntry {
    let date: Date
    let snapshot: FleetSnapshot?
    let relevance: TimelineEntryRelevance?

    var freshness: Freshness {
        snapshot.map { Freshness(age: date.timeIntervalSince($0.generatedAt)) } ?? .stale
    }
}

/// One entry now and one at each freshness limit, so the widget turns stale
/// on time without a network request.
struct FleetProvider: TimelineProvider {
    func placeholder(in context: Context) -> FleetEntry {
        FleetEntry(date: .now, snapshot: .placeholder, relevance: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (FleetEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entries(now: .now).first!)
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<FleetEntry>) -> Void) {
        completion(Timeline(entries: entries(now: .now), policy: .never))
    }

    func entries(now: Date) -> [FleetEntry] {
        let snapshot = SnapshotStore.forMainBundle()?.preferred()
        let relevance = snapshot.map(Self.relevance)
        var entries = [FleetEntry(date: now, snapshot: snapshot, relevance: relevance)]
        if let snapshot {
            for limit in [Freshness.currentLimit, Freshness.agingLimit] {
                let date = snapshot.generatedAt.addingTimeInterval(limit + 1)
                if date > now { entries.append(FleetEntry(date: date, snapshot: snapshot, relevance: relevance)) }
            }
        }
        return entries
    }

    /// The Smart Stack raises the widget when screens need attention.
    static func relevance(_ snapshot: FleetSnapshot) -> TimelineEntryRelevance {
        let critical = snapshot.criticalIncidents ?? 0
        let score: Float = critical > 0 ? 100 : snapshot.attentionCount > 0 ? 60 : 5
        return TimelineEntryRelevance(score: score, duration: Freshness.agingLimit)
    }
}

extension FleetSnapshot {
    static let placeholder = FleetSnapshot(
        serverID: UUID(), installationID: UUID(), installationName: "Tilecast", generatedAt: .now,
        totalScreens: 12, onlineScreens: 11, attentionCount: 1, activeIncidents: 1, criticalIncidents: 0,
        activeDeployments: 0, attention: [.init(id: "lobby", name: "Lobby", status: "stale", playback: "unknown", needsAttention: true)],
        favorites: []
    )
}

// MARK: Fleet health

struct FleetHealthWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "org.tilecast.fleet-health", provider: FleetProvider()) { entry in
            FleetHealthView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(URL(string: "tilecast-watch://screens"))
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
                    Image(systemName: "rectangle.on.rectangle")
                } currentValueLabel: {
                    Text("\(snapshot.onlineScreens)")
                }
                .gaugeStyle(.accessoryCircular)
                .tint(snapshot.attentionCount > 0 ? .orange : .green)
                .overlay(alignment: .bottomTrailing) { staleMark }
                .accessibilityLabel(Text("\(snapshot.onlineScreens) of \(snapshot.totalScreens) online"))
            case .accessoryCorner:
                Text("\(snapshot.onlineScreens)/\(snapshot.totalScreens)")
                    .widgetCurvesContent()
                    .widgetLabel {
                        Text(entry.freshness == .stale ? "Stale" : snapshot.attentionCount > 0 ? "\(snapshot.attentionCount) need attention" : "All good")
                    }
            case .accessoryInline:
                Text(entry.freshness == .stale
                     ? "Tilecast: stale \(Text(snapshot.generatedAt, style: .time))"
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
                            .foregroundStyle(renderingMode == .fullColor ? .orange : .primary)
                    }
                    UpdatedText(entry: entry, snapshot: snapshot)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        } else {
            NoSummaryView()
        }
    }

    @ViewBuilder
    private var staleMark: some View {
        if entry.freshness == .stale {
            Image(systemName: "exclamationmark.arrow.circlepath")
                .font(.caption2)
                .accessibilityLabel(Text("Stale"))
        }
    }
}

struct UpdatedText: View {
    let entry: FleetEntry
    let snapshot: FleetSnapshot

    var body: some View {
        Group {
            if entry.freshness == .stale {
                Text("Stale since \(Text(snapshot.generatedAt, style: .time))")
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
        StaticConfiguration(kind: "org.tilecast.attention", provider: FleetProvider()) { entry in
            AttentionView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(URL(string: entry.snapshot?.attention.first.map { "tilecast-watch://screen/\($0.id)" } ?? "tilecast-watch://screens"))
        }
        .configurationDisplayName("Needs Attention")
        .description("The screens and incidents that need attention.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular])
    }
}

struct AttentionView: View {
    let entry: FleetEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let snapshot = entry.snapshot {
            if family == .accessoryCircular {
                VStack(spacing: 0) {
                    Image(systemName: snapshot.attentionCount > 0 ? "exclamationmark.triangle.fill" : "checkmark.seal")
                    Text("\(snapshot.attentionCount)").font(.headline)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text("\(snapshot.attentionCount) need attention"))
            } else {
                VStack(alignment: .leading, spacing: 1) {
                    if snapshot.attentionCount == 0 {
                        Label("No screens need attention", systemImage: "checkmark.seal")
                    } else {
                        Text("\(snapshot.attentionCount) need attention").font(.headline).widgetAccentable()
                        ForEach(snapshot.attention.prefix(2)) { screen in
                            Text(screen.name).lineLimit(1)
                        }
                    }
                    if let incidents = snapshot.activeIncidents, incidents > 0 {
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

// MARK: Favorite screen

/// A screen the widget can show: a favorite or a screen that needs
/// attention in the stored summary.
struct ScreenEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Screen"
    static let defaultQuery = ScreenQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct ScreenQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [ScreenEntity] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [ScreenEntity] {
        guard let snapshot = SnapshotStore.forMainBundle()?.preferred() else { return [] }
        var seen = Set<String>()
        return (snapshot.favorites + snapshot.attention).compactMap { screen in
            seen.insert(screen.id).inserted ? ScreenEntity(id: screen.id, name: screen.name) : nil
        }
    }
}

struct SelectScreenIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Select Screen"
    static let description = IntentDescription("Choose a favorite screen to show.")

    @Parameter(title: "Screen")
    var screen: ScreenEntity?

    init() {}
}

struct ScreenEntry: TimelineEntry {
    let date: Date
    let snapshot: FleetSnapshot?
    let screen: FleetSnapshot.Screen?
    let chosen: Bool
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
        guard let snapshot = SnapshotStore.forMainBundle()?.preferred() else { return [] }
        return snapshot.favorites.prefix(3).map { screen in
            let intent = SelectScreenIntent()
            intent.screen = ScreenEntity(id: screen.id, name: screen.name)
            return AppIntentRecommendation(intent: intent, description: Text(screen.name))
        }
    }

    private func entry(for configuration: SelectScreenIntent, now: Date) -> ScreenEntry {
        let snapshot = SnapshotStore.forMainBundle()?.preferred()
        let id = configuration.screen?.id ?? snapshot?.favorites.first?.id
        let screen = id.flatMap { id in (snapshot?.favorites ?? []).first { $0.id == id } ?? (snapshot?.attention ?? []).first { $0.id == id } }
        return ScreenEntry(date: now, snapshot: snapshot, screen: screen, chosen: id != nil)
    }
}

struct FavoriteScreenWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "org.tilecast.favorite-screen", intent: SelectScreenIntent.self, provider: ScreenProvider()) { entry in
            FavoriteScreenView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(URL(string: entry.screen.map { "tilecast-watch://screen/\($0.id)" } ?? "tilecast-watch://screens"))
        }
        .configurationDisplayName("Screen Health")
        .description("The status of one favorite screen.")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

struct FavoriteScreenView: View {
    let entry: ScreenEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let screen = entry.screen, let snapshot = entry.snapshot {
            let stale = Freshness(age: entry.date.timeIntervalSince(snapshot.generatedAt)) == .stale
            let symbol = stale ? "exclamationmark.arrow.circlepath" : screenSymbol(screen.status)
            switch family {
            case .accessoryCircular:
                Image(systemName: symbol)
                    .font(.title3)
                    .accessibilityLabel(Text("\(screen.name): \(screenStatusText(screen.status))"))
            case .accessoryInline:
                Text("\(screen.name): \(stale ? Text("stale") : Text(screenStatusText(screen.status)))")
            default:
                VStack(alignment: .leading, spacing: 1) {
                    Text(screen.name).font(.headline).widgetAccentable().lineLimit(1)
                    Label { Text(screenStatusText(screen.status)) } icon: { Image(systemName: symbol) }
                    let fleetEntry = FleetEntry(date: entry.date, snapshot: snapshot, relevance: nil)
                    UpdatedText(entry: fleetEntry, snapshot: snapshot)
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
