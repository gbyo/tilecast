import SwiftUI
import TilecastOperations

/// Every screen the account can reach, with the Server's status and
/// playback health. Screens that need attention come first.
struct ScreenListView: View {
    @Environment(WatchModel.self) private var model
    @State private var search = ""

    var body: some View {
        List {
            if let screens = model.screens {
                let rows = filtered(screens.value.items)
                if rows.isEmpty {
                    Text(search.isEmpty ? "No screens" : "No matching screens")
                        .foregroundStyle(.secondary)
                }
                ForEach(rows, id: \.id) { row in
                    NavigationLink(value: WatchRoute.screen(row.id)) {
                        ScreenRowView(row: row, favorite: model.isFavorite(row.id))
                    }
                    .swipeActions {
                        Button {
                            model.toggleFavorite(row.id)
                        } label: {
                            Label(model.isFavorite(row.id) ? "Remove Favorite" : "Add Favorite",
                                  systemImage: model.isFavorite(row.id) ? "star.slash" : "star")
                        }
                        .tint(.yellow)
                    }
                }
                Section { AgeLabel(date: screens.value.generatedAt) }
            } else if model.isRefreshing {
                ProgressView().frame(maxWidth: .infinity)
            } else if let error = model.lastError {
                Text(error.message).foregroundStyle(.orange)
            }
        }
        .searchable(text: $search)
        .navigationTitle("Screens")
        .refreshable { await model.refresh() }
    }

    private func filtered(_ rows: [ScreenRow]) -> [ScreenRow] {
        let query = search.trimmingCharacters(in: .whitespaces)
        let matching = query.isEmpty ? rows : rows.filter {
            $0.name.localizedStandardContains(query) || $0.location.localizedStandardContains(query)
        }
        return matching.enumerated().sorted { a, b in
            let attentionA = !a.element.attention.isEmpty, attentionB = !b.element.attention.isEmpty
            return attentionA != attentionB ? attentionA : a.offset < b.offset
        }.map(\.element)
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
                if row.status == "online" || row.status == "recent" {
                    if row.playback.state == "impaired" || row.playback.state == "offline" {
                        Label { Text(playback.label) } icon: { Image(systemName: playback.symbol) }
                            .font(.footnote)
                            .foregroundStyle(playback.color)
                            .lineLimit(1)
                    } else {
                        Text(row.nowPlayingName ?? String(localized: playback.label))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                if let incident = row.attention.first(where: { $0.kind == "incident" }) {
                    Label { Text(attentionText(incident)) } icon: { Image(systemName: "exclamationmark.bubble.fill") }
                        .font(.footnote)
                        .foregroundStyle(SeverityStyle(incident.severity ?? "").color)
                        .lineLimit(1)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
