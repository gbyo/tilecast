import SwiftUI
import TilecastCore
import TilecastOperations

/// The fleet in one sentence, then three counts that open the fleet
/// filtered to them. The sentence uses the Server's recap facts and
/// Studio's words.
struct FleetSummary: View {
    let fleet: FleetStatus
    let openFleet: (FleetFilter) -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(sentence)
                .font(.title3.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 4)
                .accessibilityIdentifier("overview.recap")
            if fleet.screens.total > 0 {
                OverviewCard {
                    let layout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                        : AnyLayout(HStackLayout(alignment: .top, spacing: 0))
                    layout {
                        metric("Online", value: fleet.screens.online, of: fleet.screens.total,
                               symbol: "wifi", tone: onlineTone, filter: .online, id: "online")
                        separator
                        metric("Playing", value: Int(fleet.playback.healthy), of: Int(fleet.playback.online),
                               symbol: "play.fill", tone: playingTone, filter: .playing, id: "playing")
                        separator
                        metric("Need Attention", value: fleet.attention.total, of: nil,
                               symbol: "exclamationmark.triangle.fill",
                               tone: fleet.attention.total > 0 ? .degraded : .healthy, filter: .attention, id: "attention")
                    }
                }
            }
        }
    }

    private var sentence: LocalizedStringResource {
        if let recap = fleet.recap { return recapText(recap) }
        if fleet.screens.total == 0 { return "No screens are paired yet." }
        return "\(fleet.screens.online) of \(fleet.screens.total) screens are online."
    }

    private var onlineTone: Tone {
        if fleet.screens.online == fleet.screens.total { return .healthy }
        return fleet.screens.online == 0 ? .critical : .degraded
    }

    private var playingTone: Tone {
        if fleet.playback.online == 0 { return .neutral }
        return fleet.playback.healthy == fleet.playback.online ? .healthy : .degraded
    }

    @ViewBuilder private var separator: some View {
        if typeSize.isAccessibilitySize {
            Divider().padding(.leading, 16)
        } else {
            Divider().padding(.vertical, 14)
        }
    }

    private func metric(_ label: LocalizedStringResource, value: Int, of total: Int?, symbol: String, tone: Tone,
                        filter: FleetFilter, id: String) -> some View {
        Button {
            openFleet(filter)
        } label: {
            // The count leads so the three numbers share one baseline; the
            // label wraps below it when a language needs the room.
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(value, format: .number)
                        .font(.title.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.primary)
                    if let total {
                        Text("of \(total)")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                Label {
                    Text(label)
                } icon: {
                    Image(systemName: symbol).foregroundStyle(tone.color)
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(.secondary)
                .labelStyle(.titleAndIcon)
                .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxHeight: .infinity, alignment: .top)
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(OverviewRowButtonStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(Text("Shows these screens in the fleet."))
        .accessibilityIdentifier("overview.metric.\(id)")
    }

    /// The summary's shape while the first answer loads, without numbers
    /// that could be read as data.
    static var placeholder: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(verbatim: "Twelve of twelve screens are online.")
                .font(.title3.weight(.semibold))
            OverviewCard {
                Color.clear.frame(height: 82)
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Loading the Overview"))
    }
}

extension OverviewView {
    // MARK: First run

    func setupSection(_ setup: OperationsOverview.SetupPayload) -> some View {
        let next = setup.steps.first { !$0.complete }?.id
        return OverviewBlock(title: "Set Up Tilecast") {
            OverviewCard {
                OverviewRows(items: setup.steps, id: \.id) { step in
                    let text = SetupStepText(step.id)
                    HStack(spacing: 0) {
                        OverviewRowLabel(
                            symbol: step.complete ? "checkmark.circle.fill" : "circle",
                            tone: step.complete ? .healthy : .neutral,
                            title: Text(text.title),
                            subtitle: Text(text.detail)
                        )
                        if step.id == next, let action = setupAction(step.id) {
                            Button(action.label, action: action.run)
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                .padding(.trailing, 16)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(step.complete ? Text("Done") : Text("Not done"))
                }
            }
        }
        .accessibilityIdentifier("overview.setup")
    }

    private func setupAction(_ step: String) -> (label: LocalizedStringResource, run: () -> Void)? {
        switch step {
        case "screen" where pairScreen != nil: ("Pair", { Task { await openPairScreen() } })
        case "content" where canUpload: ("Upload", upload)
        case "assign" where canOpenFleet: ("Open", { openFleet(.all) })
        default: nil
        }
    }

    // MARK: Needs Attention

    /// Shown only while a screen or an incident needs attention: the fleet
    /// summary already says when everything works.
    @ViewBuilder var attentionSection: some View {
        if let fleet, fleet.screens.total > 0, fleet.attention.total > 0 || !(fleet.incidents?.items.isEmpty ?? true) {
            let limit = isWide ? 5 : 3
            let items = Array(fleet.attention.items.prefix(limit))
            OverviewBlock(title: OverviewSection.attention.title, count: fleet.attention.total > 0 ? fleet.attention.total : nil) {
                if fleet.attention.total > items.count, canOpenFleet {
                    Button("See All") { openFleet(.attention) }
                        .accessibilityIdentifier("overview.attention.seeAll")
                }
            } content: {
                VStack(alignment: .leading, spacing: 12) {
                    OverviewCard {
                        if items.isEmpty {
                            OverviewNote(text: Text("Every screen is working."), symbol: "checkmark.circle.fill", tone: .healthy)
                        } else {
                            OverviewRows(items: items, id: \.screenId) { item in
                                attentionRow(item)
                            }
                        }
                    }
                    incidents(fleet)
                }
            }
            .accessibilityIdentifier("overview.section.attention")
        }
    }

    private func attentionRow(_ item: Components.Schemas.OperationsAttentionItem) -> some View {
        let reason = item.reasons.first
        let style = reason.map(attentionStyle) ?? ("exclamationmark.circle.fill", .degraded)
        let reasons = item.reasons.map { String(localized: attentionText($0)) }.joined(separator: ", ")
        let target = ScreenTarget(id: item.screenId, name: item.screenName, status: item.status)
        return NavigationLink(value: NativeRoute.screen(id: item.screenId, name: item.screenName)) {
            OverviewRowLabel(
                symbol: style.symbol, tone: style.tone,
                title: Text(verbatim: item.screenName),
                subtitle: Text(verbatim: reasons),
                footnote: item.location.isEmpty ? nil : Text(verbatim: item.location),
                chevron: true
            )
        }
        .buttonStyle(OverviewRowButtonStyle())
        .accessibilityElement(children: .combine)
        .accessibilityRotorEntry(id: "attention:\(item.screenId)", in: rotor)
        .contextMenu {
            ResourceActionMenuContent(screenActions, targets: [target], presentation: .contextMenu, runner: runner)
        } preview: {
            if let row = store.row(item.screenId) {
                ScreenRowPreview(row: row, thumbnail: store.screenPreviews.thumbnails[row.id])
            }
        }
    }

    @ViewBuilder private func incidents(_ fleet: FleetStatus) -> some View {
        if let incidents = fleet.incidents, !incidents.items.isEmpty {
            let shown = Array(incidents.items.prefix(isWide ? 4 : 2))
            OverviewCard {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("Open Incidents")
                    Text(incidents.active, format: .number).foregroundStyle(.secondary)
                }
                    .font(.subheadline.weight(.semibold))
                    .accessibilityElement(children: .combine)
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .accessibilityAddTraits(.isHeader)
                OverviewRows(items: shown, id: \.id) { incident in
                    let severity = SeverityStyle(incident.severity)
                    let label = OverviewRowLabel(
                        symbol: severity.symbol, tone: severity.tone,
                        title: Text(verbatim: incident.title),
                        subtitle: incident.primaryScreenName.map { Text(verbatim: $0) },
                        trailing: Text(incident.openedAt, format: .relative(presentation: .named, unitsStyle: .abbreviated)),
                        chevron: incident.primaryScreenId != nil
                    )
                    Group {
                        if let id = incident.primaryScreenId {
                            NavigationLink(value: NativeRoute.screen(id: id, name: incident.primaryScreenName ?? "")) { label }
                                .buttonStyle(OverviewRowButtonStyle())
                        } else {
                            label
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityRotorEntry(id: "incident:\(incident.id)", in: rotor)
                }
            }
            .accessibilityIdentifier("overview.incidents")
        }
    }

    // MARK: Quick actions

    @ViewBuilder var quickActionsSection: some View {
        let actions = quickActions
        if !actions.isEmpty {
            OverviewBlock(title: OverviewSection.quickActions.title) {
                let count = typeSize.isAccessibilitySize ? 1 : min(2, actions.count)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: count), spacing: 10) {
                    ForEach(actions, id: \.id) { action in
                        Button(action: action.run) {
                            HStack(spacing: 10) {
                                Image(systemName: action.symbol)
                                    .font(.body.weight(.medium))
                                    .foregroundStyle(.tint)
                                    .frame(width: 26)
                                    .accessibilityHidden(true)
                                Text(action.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                            }
                            .padding(.vertical, 6)
                            .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                        }
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.roundedRectangle(radius: 16))
                        .accessibilityIdentifier("overview.quick.\(action.id)")
                    }
                }
            }
        }
    }

    private struct QuickAction {
        let id: String
        let title: LocalizedStringResource
        let symbol: String
        let run: () -> Void
    }

    private var quickActions: [QuickAction] {
        var actions: [QuickAction] = []
        if canShowNow {
            actions.append(QuickAction(id: "showNow", title: "Show Now", symbol: "play.rectangle.on.rectangle") { choosingShowNow = true })
        }
        if canUpload {
            actions.append(QuickAction(id: "upload", title: "Upload Media", symbol: "square.and.arrow.up", run: upload))
        }
        if pairScreen != nil {
            actions.append(QuickAction(id: "pair", title: "Pair Screen", symbol: "plus.rectangle.on.rectangle", run: { Task { await openPairScreen() } }))
        }
        if canOpenFleet, (fleet?.screens.total ?? 0) > 0 {
            actions.append(QuickAction(id: "openFleet", title: "Open Fleet", symbol: "rectangle.grid.2x2") { openFleet(.all) })
        }
        return actions
    }

    // MARK: Favorites

    @ViewBuilder var favoritesSection: some View {
        if let preferences = overview.preferences, let list = store.screens, !list.items.isEmpty {
            let screens = preferences.favorites.screens.compactMap { id in list.items.first { $0.id == id } }
            let groups = preferences.favorites.groups.compactMap { id in list.groups.first { $0.id == id } }
            OverviewBlock(title: OverviewSection.favorites.title) {
                Button("Edit") { customizing = true }
                    .accessibilityIdentifier("overview.favorites.edit")
            } content: {
                VStack(alignment: .leading, spacing: 12) {
                    if screens.isEmpty && groups.isEmpty {
                        OverviewCard {
                            OverviewNote(
                                text: Text("Add the screens and Display Groups you check most. Their latest screenshots appear here."),
                                symbol: "star",
                                action: ("Choose Favorites", { customizing = true })
                            )
                        }
                    }
                    if !screens.isEmpty { favoriteScreens(screens) }
                    if !groups.isEmpty { favoriteGroups(groups, rows: list.items) }
                }
            }
            .accessibilityIdentifier("overview.section.favorites")
        }
    }

    @ViewBuilder private func favoriteScreens(_ rows: [ScreenRow]) -> some View {
        if isWide {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 200), spacing: 12)], spacing: 12) {
                favoriteCards(rows, width: nil)
            }
        } else {
            ScrollView(.horizontal) {
                LazyHStack(spacing: 12) {
                    favoriteCards(rows, width: 236)
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
            .scrollClipDisabled()
        }
    }

    private func favoriteCards(_ rows: [ScreenRow], width: CGFloat?) -> some View {
        ForEach(rows) { favoriteCard($0).frame(width: width) }
    }

    private func favoriteCard(_ row: ScreenRow) -> some View {
        Button {
            openScreen(id: row.id, name: row.name)
        } label: {
            FavoriteScreenCard(row: row, thumbnail: store.screenPreviews.thumbnails[row.id])
        }
        .buttonStyle(.plain)
        .modifier(ZoomSource(id: row.id, namespace: zoom))
        .screenPreviewVisibility(row.id, in: store.screenPreviews)
        .contextMenu {
            ResourceActionMenuContent(screenActions, targets: [ScreenTarget(row)], presentation: .contextMenu, runner: runner)
        } preview: {
            ScreenRowPreview(row: row, thumbnail: store.screenPreviews.thumbnails[row.id])
        }
        .accessibilityIdentifier("overview.favorite.\(row.id)")
    }

    private func favoriteGroups(_ groups: [ScreenGroup], rows: [ScreenRow]) -> some View {
        OverviewCard {
            OverviewRows(items: groups, id: \.id) { group in
                let members = rows.filter { group.screenIds.contains($0.id) }
                let online = members.filter { $0.status == "online" }.count
                let attention = members.filter { !$0.attention.isEmpty }.count
                NavigationLink(value: NativeRoute.group(id: group.id, name: group.name)) {
                    OverviewRowLabel(
                        symbol: "rectangle.3.group", tone: attention > 0 ? .degraded : .active,
                        title: Text(verbatim: group.name),
                        subtitle: Text("Online: \(online) of \(group.screenIds.count)"),
                        footnote: attention > 0 ? Text("Need attention: \(attention)") : nil,
                        chevron: true
                    )
                }
                .buttonStyle(OverviewRowButtonStyle())
                .accessibilityElement(children: .combine)
                .contextMenu {
                    Button {
                        path.append(.group(id: group.id, name: group.name))
                    } label: {
                        Label("Open", systemImage: "info.circle")
                    }
                    Button(role: .destructive) {
                        overview.toggleFavorite(group: group.id, undoManager: undoManager)
                    } label: {
                        Label("Remove from Favorites", systemImage: "star.slash")
                    }
                }
            }
        }
    }

    // MARK: On Air

    /// The life-safety and emergency Takeovers in progress.
    private var criticalOverrides: [OverviewOverride] {
        (overview.overview.value?.overrides ?? []).filter { $0.kind == "takeover" && TakeoverStyle($0._class).isCritical }
    }

    /// A life-safety or emergency Takeover replaces what screens show, so it
    /// leads the Overview while it runs, whatever the section order. On Air
    /// lists every other override.
    @ViewBuilder var takeoverBanner: some View {
        let critical = criticalOverrides
        if !critical.isEmpty {
            OverviewCard {
                OverviewRows(items: critical, id: \.id) { overrideRow($0) }
            }
            .overlay {
                RoundedRectangle(cornerRadius: OverviewMetrics.cardRadius)
                    .strokeBorder(Tone.critical.color.opacity(0.6), lineWidth: 1.5)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("overview.takeover")
        }
    }

    @ViewBuilder var onAirSection: some View {
        if let rows = store.screens?.items, !rows.isEmpty {
            let summary = OnAirSummary(rows: rows)
            let critical = Set(criticalOverrides.map(\.id))
            let all = overview.overview.value?.overrides ?? []
            let overrides = all.filter { !critical.contains($0.id) }
            let total = overview.overview.value?.overridesTotal ?? 0
            let groups = Array(summary.groups.prefix(isWide ? 6 : 4))
            OverviewBlock(title: OverviewSection.onAir.title) {
                OverviewCard {
                    if !overrides.isEmpty {
                        OverviewRows(items: overrides, id: \.id) { overrideRow($0) }
                        if total > all.count {
                            Text("More overrides: \(total - all.count)")
                                .font(.footnote).foregroundStyle(.secondary)
                                .padding(.horizontal, 16).padding(.bottom, 10)
                        }
                        if !groups.isEmpty { Divider().padding(.leading, OverviewMetrics.rowLeadingInset) }
                    }
                    if summary.online == 0 {
                        OverviewNote(text: Text("No screens are online."), symbol: "wifi.slash")
                    } else if groups.isEmpty {
                        OverviewNote(text: Text("Online screens have nothing assigned."), symbol: "rectangle.dashed")
                    } else {
                        OverviewRows(items: groups, id: \.id) { group in
                            OverviewRowLabel(
                                symbol: contentSymbol(group.contentType), tone: .active,
                                title: Text(verbatim: group.contentName),
                                subtitle: group.confirmed == group.screens
                                    ? Text("Playing on \(group.screens) screens")
                                    : Text("Assigned on \(group.screens) screens · \(group.confirmed) confirmed playing")
                            )
                            .accessibilityElement(children: .combine)
                        }
                    }
                    if summary.idle > 0 && summary.online > summary.idle {
                        Text("Online screens with nothing assigned: \(summary.idle)")
                            .font(.footnote).foregroundStyle(.secondary)
                            .padding(.horizontal, 16).padding(.bottom, 12)
                    }
                }
            }
            .accessibilityIdentifier("overview.section.onAir")
        }
    }

    @ViewBuilder private func overrideRow(_ item: OverviewOverride) -> some View {
        let isTakeover = item.kind == "takeover"
        let style = TakeoverStyle(item._class)
        let label = OverviewRowLabel(
            symbol: isTakeover ? "exclamationmark.octagon.fill" : "play.rectangle.on.rectangle.fill",
            tone: isTakeover ? style.tone : .active,
            title: Text(verbatim: item.contentName),
            subtitle: isTakeover
                ? Text("\(Text(style.label)) · Screens: \(item.screens ?? 0)")
                : Text("Show Now · \(item.targetName ?? "")"),
            footnote: item.expiresAt.map { Text("Ends \(Text($0, style: .time))") },
            trailing: Text(item.startedAt, format: .relative(presentation: .named, unitsStyle: .abbreviated)),
            chevron: !isTakeover && item.targetId != nil
        )
        if !isTakeover, let id = item.targetId {
            NavigationLink(value: item.targetType == "group"
                           ? NativeRoute.group(id: id, name: item.targetName ?? "")
                           : NativeRoute.screen(id: id, name: item.targetName ?? "")) { label }
                .buttonStyle(OverviewRowButtonStyle())
                .accessibilityElement(children: .combine)
        } else {
            label.accessibilityElement(children: .combine)
        }
    }

    // MARK: Coming Up

    @ViewBuilder var comingUpSection: some View {
        if let upcoming = overview.overview.value?.upcoming {
            OverviewBlock(title: OverviewSection.comingUp.title) {
                OverviewCard {
                    if upcoming.items.isEmpty {
                        OverviewNote(text: Text("No upcoming change. Fallback assignments continue until a schedule starts."),
                                     symbol: "calendar")
                    } else {
                        OverviewRows(items: upcoming.items, id: \.at) { upcomingRow($0) }
                    }
                }
            }
            .accessibilityIdentifier("overview.section.comingUp")
        }
    }

    @ViewBuilder private func upcomingRow(_ change: UpcomingChange) -> some View {
        let targets = change.targets.map { $0.name ?? "" }.filter { !$0.isEmpty }.joined(separator: ", ")
        let more = change.targetCount - change.targets.count
        let label = HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .trailing, spacing: 1) {
                Text(change.at, format: .dateTime.hour().minute())
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                Text(change.at, format: .relative(presentation: .named, unitsStyle: .abbreviated))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .frame(minWidth: 62, alignment: .trailing)
            VStack(alignment: .leading, spacing: 2) {
                Text(change.kind == "ends" ? "Ends" : "Starts")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(change.kind == "ends" ? Color.secondary : Tone.healthy.color)
                Text(verbatim: change.contentName).font(.body.weight(.medium))
                Group {
                    if more > 0 {
                        Text("\(change.scheduleName) · \(targets) and \(more) more")
                    } else {
                        Text(verbatim: "\(change.scheduleName) · \(targets)")
                    }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .contentShape(.rect)
        if let navigation, let route = NativeDestinations.route(.schedule(id: change.scheduleId), name: change.scheduleName, in: navigation) {
            NavigationLink(value: route) { label }
                .buttonStyle(OverviewRowButtonStyle())
                .accessibilityElement(children: .combine)
        } else {
            label.accessibilityElement(children: .combine)
        }
    }

    // MARK: Availability

    @ViewBuilder var availabilitySection: some View {
        if let fleet, fleet.screens.total > 0 {
            let window = overview.preferences?.chartWindow ?? .week
            OverviewBlock(title: OverviewSection.availability.title) {
                AvailabilityCard(
                    read: overview.availability[window],
                    window: window,
                    select: { next in Task { await overview.selectWindow(next, readActivity: readActivity) } },
                    retry: { Task { await overview.refreshHistory(readActivity: readActivity) } }
                )
            }
            .accessibilityIdentifier("overview.section.availability")
        }
    }

    // MARK: Player updates

    @ViewBuilder var updatesSection: some View {
        if let summary = fleet.flatMap({ UpdatesSummary(deployments: $0.operations.deployments) }) {
            OverviewBlock(title: OverviewSection.updates.title) {
                OverviewCard {
                    OverviewRows(items: summary.items, id: \.id) { item in
                        let row = UpdateRow(item: item)
                        if let studioPath = item.deployment.studioPath {
                            NavigationLink(value: NativeRoute.studio(path: studioPath, title: item.deployment.name)) { row }
                                .buttonStyle(OverviewRowButtonStyle())
                        } else {
                            row
                        }
                    }
                }
            }
            .accessibilityIdentifier("overview.section.updates")
        }
    }

    // MARK: Recent activity

    @ViewBuilder var activitySection: some View {
        let read = overview.activity
        if !read.isForbidden, fleet != nil {
            OverviewBlock(title: OverviewSection.activity.title) {
                if let navigation, let studioPath = NativeDestinations.path(.activity, in: navigation) {
                    Button("See All") { path.append(.studio(path: studioPath, title: String(localized: "Activity"))) }
                        .accessibilityIdentifier("overview.activity.seeAll")
                }
            } content: {
                OverviewCard {
                    if let items = read.value?.items {
                        if items.isEmpty {
                            OverviewNote(text: Text("No recent activity."), symbol: "clock")
                        } else {
                            OverviewRows(items: Array(items.prefix(5)), id: \.id) { activityRow($0) }
                        }
                    } else if let error = read.error {
                        OverviewNote(text: Text(error.message), symbol: "exclamationmark.triangle", tone: .degraded,
                                     action: ("Try Again", { Task { await overview.refreshHistory(readActivity: readActivity) } }))
                    } else {
                        ProgressView().frame(maxWidth: .infinity, minHeight: 80)
                    }
                }
            }
            .accessibilityIdentifier("overview.section.activity")
        }
    }

    private func activityRow(_ item: ActivityItem) -> some View {
        let symbol: String
        let tone: Tone
        let title: Text
        switch item.kind {
        case "incident":
            let severity = SeverityStyle(item.severity)
            symbol = item.state == "recovered" ? "checkmark.circle" : severity.symbol
            tone = item.state == "recovered" ? .healthy : severity.tone
            title = Text(verbatim: item.incident?.title ?? "")
        case "command":
            let style = ScreenActionStyle(item.commandType ?? "")
            symbol = style.symbol
            tone = item.commandState == "failed" ? .critical : .neutral
            title = Text(style.label)
        default:
            symbol = "arrow.down.circle"
            tone = .active
            title = Text(verbatim: item.deploymentName ?? "")
        }
        return OverviewRowLabel(
            symbol: symbol, tone: tone, title: title,
            subtitle: item.screenName.map { Text(verbatim: $0) },
            trailing: Text(item.occurredAt, format: .relative(presentation: .named, unitsStyle: .abbreviated))
        )
        .accessibilityElement(children: .combine)
    }

    // MARK: Content health

    @ViewBuilder var contentHealthSection: some View {
        let read = overview.contentHealth
        if !read.isForbidden, fleet != nil {
            OverviewBlock(title: OverviewSection.contentHealth.title) {
                OverviewCard {
                    if let report = read.value {
                        healthRows(ContentHealthCounts(report))
                    } else if let error = read.error {
                        OverviewNote(text: Text(error.message), symbol: "exclamationmark.triangle", tone: .degraded,
                                     action: ("Try Again", { Task { await overview.refreshCurrent() } }))
                    } else {
                        ProgressView().frame(maxWidth: .infinity, minHeight: 80)
                    }
                }
            }
            .accessibilityIdentifier("overview.section.contentHealth")
        }
    }

    @ViewBuilder private func healthRows(_ counts: ContentHealthCounts) -> some View {
        if counts.isHealthy {
            OverviewNote(text: Text("Data sources are current, no media is expiring, and every playlist has items."),
                         symbol: "checkmark.circle.fill", tone: .healthy)
        } else {
            let rows: [(id: String, symbol: String, tone: Tone, title: Text, detail: Text?)] = [
                counts.staleSources > 0 ? ("stale", "antenna.radiowaves.left.and.right.slash", .degraded,
                    Text("Data sources not updating: \(counts.staleSources)"),
                    counts.staleUsingCache > 0 ? Text("Showing cached data: \(counts.staleUsingCache)") : nil) : nil,
                counts.expiringAssets > 0 ? ("expiring", "calendar.badge.exclamationmark", counts.expiringInUse > 0 ? .degraded : .neutral,
                    Text("Media expiring soon: \(counts.expiringAssets)"),
                    counts.expiringInUse > 0 ? Text("In use: \(counts.expiringInUse)") : nil) : nil,
                counts.emptyPlaylists > 0 ? ("empty", "list.bullet.rectangle", counts.emptyPlaylistsInUse > 0 ? .degraded : .neutral,
                    Text("Empty playlists: \(counts.emptyPlaylists)"),
                    counts.emptyPlaylistsInUse > 0 ? Text("Assigned to a screen: \(counts.emptyPlaylistsInUse)") : nil) : nil,
                counts.unassignedScreens > 0 ? ("unassigned", "rectangle.dashed", .degraded,
                    Text("Screens without content: \(counts.unassignedScreens)"), nil) : nil,
            ].compactMap { $0 }
            OverviewRows(items: rows, id: \.id) { row in
                OverviewRowLabel(symbol: row.symbol, tone: row.tone, title: row.title, subtitle: row.detail)
                    .accessibilityElement(children: .combine)
            }
        }
    }

    // MARK: Recommendations

    @ViewBuilder var recommendationsSection: some View {
        let items = overview.recommendations
        if !items.isEmpty {
            OverviewBlock(title: OverviewSection.recommendations.title) {
                OverviewCard {
                    OverviewRows(items: items, id: \.id) { recommendationRow($0) }
                }
            }
            .accessibilityIdentifier("overview.section.recommendations")
        }
    }

    private func recommendationRow(_ item: OverviewRecommendation) -> some View {
        let text = RecommendationText(item)
        let review = { path.append(.studio(path: item.studioPath, title: String(localized: text.title))) }
        let dismiss = {
            overview.update(actionName: "Dismiss Recommendation", undoManager: undoManager) { $0.dismiss(item) }
        }
        return HStack(alignment: .top, spacing: 0) {
            Button(action: review) {
                OverviewRowLabel(symbol: text.symbol, tone: .active, title: Text(text.title), subtitle: Text(text.detail))
            }
            .buttonStyle(OverviewRowButtonStyle())
            .accessibilityElement(children: .combine)
            .accessibilityHint(Text("Opens it in Studio."))
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Dismiss \(Text(text.title))"))
            .accessibilityIdentifier("overview.recommendation.\(item.id).dismiss")
            .padding(.trailing, 4)
        }
        .contextMenu {
            Button(action: review) { Label("Review in Studio", systemImage: "safari") }
            Button(action: dismiss) { Label("Dismiss", systemImage: "xmark") }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("overview.recommendation.\(item.id)")
    }
}

/// One Player update deployment: its counts as a bar and as words. The
/// bar shows the Server's counts; there is no other percentage.
private struct UpdateRow: View {
    let item: UpdatesSummary.Item

    private var deployment: DeploymentProgress { item.deployment }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: deployment.name).font(.body.weight(.medium))
                Spacer(minLength: 8)
                ToneLabel(text: stateText, symbol: stateSymbol, tone: stateTone)
                    .font(.subheadline)
                    .labelStyle(.titleAndIcon)
            }
            ProgressView(value: Double(deployment.completed), total: Double(max(deployment.targets, 1)))
                .tint(stateTone.color)
                .accessibilityHidden(true)
            Text(verbatim: counts)
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var counts: String {
        let done = deployment.completed, total = deployment.targets
        var parts = [String(localized: "Updated: \(done) of \(total)")]
        if deployment.inProgress > 0 { parts.append(String(localized: "Updating: \(deployment.inProgress)")) }
        if item.pending > 0 && !deployment.terminal { parts.append(String(localized: "Waiting: \(item.pending)")) }
        if deployment.failed > 0 { parts.append(String(localized: "Failed: \(deployment.failed)")) }
        if deployment.blocked > 0 { parts.append(String(localized: "Blocked: \(deployment.blocked)")) }
        return parts.joined(separator: " · ")
    }

    private var stateText: LocalizedStringResource {
        if deployment.status == "paused" { return "Paused" }
        switch item.state {
        case .pending: return "Waiting to start"
        case .updating: return "Updating"
        case .completed: return "Completed"
        case .completedWithFailures: return "Finished with failures"
        case .cancelled: return "Cancelled"
        }
    }

    private var stateSymbol: String {
        if deployment.status == "paused" { return "pause.circle.fill" }
        switch item.state {
        case .pending: return "clock"
        case .updating: return "arrow.down.circle"
        case .completed: return "checkmark.circle.fill"
        case .completedWithFailures: return "exclamationmark.triangle.fill"
        case .cancelled: return "xmark.circle"
        }
    }

    private var stateTone: Tone {
        if deployment.failed > 0 || deployment.blocked > 0 { return .degraded }
        switch item.state {
        case .completed: return .healthy
        case .cancelled: return .neutral
        default: return .active
        }
    }
}

/// A favorite screen: its latest screenshot, name, and state.
private struct FavoriteScreenCard: View {
    let row: ScreenRow
    let thumbnail: ScreenPreviewCoordinator.Thumbnail?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ScreenThumbnailView(preview: row.preview, thumbnail: thumbnail)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: row.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 4)
                    StatusLabel(status: row.status)
                        .labelStyle(.iconOnly)
                        .font(.subheadline)
                }
                Group {
                    if let reason = row.attention.first {
                        Text(attentionText(reason))
                    } else if let playing = row.nowPlayingName {
                        Text(verbatim: playing)
                    } else {
                        Text(PlaybackStyle(row.playback.state).label)
                    }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            }
            .padding(.horizontal, 4)
        }
        .padding(8)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 20))
        .contentShape(.rect(cornerRadius: 20))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: row.name))
        .accessibilityValue(Text(ScreenStatusStyle(row.status).label))
        .accessibilityAddTraits(.isButton)
    }
}

/// Marks a favorite card as the source of the zoom into its screen.
private struct ZoomSource: ViewModifier {
    let id: String
    let namespace: Namespace.ID?

    func body(content: Content) -> some View {
        if let namespace {
            content.matchedTransitionSource(id: id, in: namespace)
        } else {
            content
        }
    }
}
