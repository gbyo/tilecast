import SwiftUI
import TilecastOperations

/// Every screen the account can reach, filtered and searchable. The order
/// is fixed when the list opens or the filter changes, so rows do not jump
/// while the person scrolls: screens that need attention, then favorites,
/// then the rest. A refresh updates the rows in place.
struct ScreenBrowser: View {
    enum Filter: String, Hashable, CaseIterable {
        case all, favorites, attention, recent, location

        var title: LocalizedStringResource {
            switch self {
            case .all: "All Screens"
            case .favorites: "Favorites"
            case .attention: "Needs Attention"
            case .recent: "Recent"
            case .location: "By Location"
            }
        }
    }

    @State var filter: Filter
    @Environment(WatchModel.self) private var model
    @State private var search = ""
    @State private var order: [String] = []

    var body: some View {
        List {
            Section {
                Picker("Show", selection: $filter) {
                    ForEach(Filter.allCases, id: \.self) { Text($0.title).tag($0) }
                }
                .pickerStyle(.navigationLink)
            }
            if let screens = model.screens?.value {
                content(screens)
                Section { AgeLabel(date: screens.generatedAt) }
            } else if let error = model.screensError ?? (model.canReach ? nil : .relayUnreachable) {
                ErrorRow(error: error) { await model.refresh(force: true) }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .searchable(text: $search)
        .navigationTitle(Text(filter.title))
        .refreshable {
            await model.refresh(force: true)
            reorder()
        }
        .task(id: filter) { reorder() }
        .onChange(of: model.screens?.value.items.map(\.id)) { _, _ in mergeOrder() }
        .onChange(of: model.currentFavorites?.screens) { _, _ in mergeOrder() }
        .onChange(of: model.screens?.value.items.filter { !$0.attention.isEmpty }.map(\.id)) { _, _ in mergeOrder() }
        .onChange(of: model.recentScreens) { _, _ in mergeOrder() }
    }

    // MARK: Content

    @ViewBuilder
    private func content(_ screens: ScreenList) -> some View {
        let rows = Dictionary(screens.items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let visible = order.compactMap { rows[$0] }.filter(matches)
        switch filter {
        case .location:
            let byLocation = Dictionary(grouping: visible) { $0.location }
            ForEach(byLocation.keys.sorted { $0.localizedStandardCompare($1) == .orderedAscending }, id: \.self) { location in
                Section(location.isEmpty ? String(localized: "No location") : location) {
                    ForEach(byLocation[location] ?? [], id: \.id) { row($0) }
                }
            }
        case .favorites:
            favoriteGroups(screens)
            Section("Screens") {
                if visible.isEmpty { empty }
                favoriteRows(visible)
            }
        default:
            if visible.isEmpty { empty }
            ForEach(visible, id: \.id) { row($0) }
        }
    }

    @ViewBuilder
    private func favoriteRows(_ visible: [ScreenRow]) -> some View {
        #if compiler(>=6.4)
        if #available(watchOS 27.0, *) {
            ForEach(visible, id: \.id) { row($0) }
                .reorderable()
                .reorderContainer(for: ScreenRow.self, itemID: \.id) { difference in
                    let target: String? = switch difference.destination.position {
                    case .before(let id): id
                    case .end: nil
                    }
                    model.moveFavorites(screens: difference.sources, before: target)
                    reorder()
                }
        } else {
            ForEach(visible, id: \.id) { row($0) }
        }
        #else
        ForEach(visible, id: \.id) { row($0) }
        #endif
    }

    @ViewBuilder
    private func favoriteGroups(_ screens: ScreenList) -> some View {
        let ids = model.currentFavorites?.groups ?? []
        let groups = ids.compactMap { id in screens.groups.first { $0.id == id } }
        if !groups.isEmpty {
            Section("Display Groups") {
                ForEach(groups, id: \.id) { group in
                    NavigationLink(value: WatchRoute.group(group.id)) {
                        GroupRowView(group: group, rows: screens.items)
                    }
                }
            }
        }
    }

    private var empty: some View {
        Text(emptyText)
            .foregroundStyle(.secondary)
            .listRowBackground(Color.clear)
    }

    private var emptyText: LocalizedStringResource {
        if !search.isEmpty { return "No matching screens" }
        switch filter {
        case .favorites: return "Swipe a screen and choose Add Favorite."
        case .attention: return "No screens need attention."
        case .recent: return "Screens you open appear here."
        default: return "No screens"
        }
    }

    private func row(_ row: ScreenRow) -> some View {
        let favorite = model.isFavorite(screen: row.id)
        return NavigationLink(value: WatchRoute.screen(row.id)) {
            ScreenRowView(row: row, favorite: favorite)
        }
        .swipeActions {
            Button {
                model.toggleFavorite(screen: row.id)
            } label: {
                Label(favorite ? "Remove Favorite" : "Add Favorite", systemImage: favorite ? "star.slash" : "star")
            }
            .tint(.yellow)
            if filter == .favorites, favorite, model.currentFavorites?.screens.first != row.id {
                Button {
                    model.moveFavorites(screens: [row.id], before: model.currentFavorites?.screens.first)
                    reorder()
                } label: {
                    Label("Move to Top", systemImage: "arrow.up.to.line")
                }
            }
        }
    }

    private func matches(_ row: ScreenRow) -> Bool {
        let query = search.trimmingCharacters(in: .whitespaces)
        return query.isEmpty || row.name.localizedStandardContains(query) || row.location.localizedStandardContains(query)
    }

    // MARK: Order

    /// Sets the order for the current filter from the current rows.
    private func reorder() {
        guard let items = model.screens?.value.items else {
            order = []
            return
        }
        let favorites = model.currentFavorites?.screens ?? []
        switch filter {
        case .all, .location:
            let attention = items.filter { !$0.attention.isEmpty }.map(\.id)
            let favored = favorites.filter { id in items.contains { $0.id == id } && !attention.contains(id) }
            let rest = items.map(\.id).filter { !attention.contains($0) && !favored.contains($0) }
            order = attention + favored + rest
        case .favorites:
            order = favorites.filter { id in items.contains { $0.id == id } }
        case .attention:
            order = items.filter { !$0.attention.isEmpty }.map(\.id)
        case .recent:
            order = model.recentScreens.filter { id in items.contains { $0.id == id } }
        }
    }

    /// Keeps the order across a refresh: screens that left are dropped,
    /// and new screens join at the end.
    private func mergeOrder() {
        guard let items = model.screens?.value.items else { return }
        if order.isEmpty { return reorder() }
        let ids = Set(items.map(\.id))
        let eligible: [String] = switch filter {
        case .all, .location: items.map(\.id)
        case .favorites: (model.currentFavorites?.screens ?? []).filter { ids.contains($0) }
        case .attention: items.filter { !$0.attention.isEmpty }.map(\.id)
        case .recent: model.recentScreens.filter { ids.contains($0) }
        }
        let membership = Set(eligible)
        order.removeAll { !membership.contains($0) }
        order += eligible.filter { !order.contains($0) }
    }
}

struct ScreenRowView: View {
    let row: ScreenRow
    let favorite: Bool

    var body: some View {
        let status = ScreenStatusStyle(row.status)
        let playback = PlaybackStyle(row.playback.state)
        HStack(alignment: .top) {
            Image(systemName: status.symbol)
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(status.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 3) {
                    Text(row.name).lineLimit(2)
                    if favorite {
                        Image(systemName: "star.fill")
                            .font(.caption2)
                            .foregroundStyle(.yellow)
                            .accessibilityLabel(Text("Favorite"))
                    }
                }
                Text(status.label)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                if ScreenStatusStyle.isConnected(row.status) {
                    if row.playback.state == "impaired" || row.playback.state == "offline" {
                        ToneLabel(text: playback.label, symbol: playback.symbol, tone: playback.tone)
                            .font(.footnote)
                            .lineLimit(1)
                    } else {
                        Text(row.nowPlayingName ?? String(localized: playback.label))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                if let incident = row.attention.first(where: { $0.kind == "incident" }) {
                    let severity = SeverityStyle(incident.severity ?? "")
                    ToneLabel(text: attentionText(incident), symbol: severity.symbol, tone: severity.tone)
                        .font(.footnote)
                        .lineLimit(1)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
