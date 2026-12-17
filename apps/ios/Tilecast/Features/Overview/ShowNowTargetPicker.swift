import SwiftUI
import TilecastOperations

/// A screen or a Display Group that Show Now can target.
struct ShowNowTarget: Hashable, Identifiable {
    enum Kind: Hashable { case screen, group }
    let kind: Kind
    let id: String
    let name: String
}

/// Chooses where Show Now goes, from the screen list the app already has.
/// Studio's Show Now flow then chooses the content; the Server decides
/// whether the target accepts it.
struct ShowNowTargetPicker: View {
    let store: OperationsStore
    let choose: (ShowNowTarget) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

    private var screens: [ScreenRow] {
        let items = store.screens?.items ?? []
        let query = search.trimmingCharacters(in: .whitespaces)
        return items
            .filter { query.isEmpty || $0.name.localizedStandardContains(query) || $0.location.localizedStandardContains(query) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    private var groups: [ScreenGroup] {
        let items = store.screens?.groups ?? []
        let query = search.trimmingCharacters(in: .whitespaces)
        return items
            .filter { query.isEmpty || $0.name.localizedStandardContains(query) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        NavigationStack {
            List {
                if !groups.isEmpty {
                    Section("Display Groups") {
                        ForEach(groups, id: \.id) { group in
                            Button {
                                choose(ShowNowTarget(kind: .group, id: group.id, name: group.name))
                            } label: {
                                LabeledContent {
                                    Text("Screens: \(group.screenIds.count)")
                                } label: {
                                    Label { Text(verbatim: group.name) } icon: { Image(systemName: "rectangle.3.group") }
                                }
                            }
                            .tint(.primary)
                        }
                    }
                }
                Section("Screens") {
                    ForEach(screens) { row in
                        Button {
                            choose(ShowNowTarget(kind: .screen, id: row.id, name: row.name))
                        } label: {
                            ScreenRowView(row: row)
                        }
                        .tint(.primary)
                        .accessibilityIdentifier("showNow.target.\(row.id)")
                    }
                }
            }
            .overlay {
                if screens.isEmpty && groups.isEmpty {
                    ContentUnavailableView.search(text: search)
                }
            }
            .searchable(text: $search, prompt: Text("Search screens and groups"))
            .navigationTitle(Text("Show Now"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .cancel) { dismiss() }
                }
            }
        }
    }
}
