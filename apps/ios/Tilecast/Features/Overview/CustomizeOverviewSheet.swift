import SwiftUI
import TilecastOperations

/// Orders and hides Overview sections and manages favorites. Each change
/// applies at once, is saved on this device for this account, and can be
/// undone.
struct CustomizeOverviewSheet: View {
    let store: OperationsStore

    @Environment(\.dismiss) private var dismiss
    @Environment(\.undoManager) private var undoManager
    /// The favorites picker on screen. A button sets it because a list in
    /// edit mode does not follow navigation links.
    @State private var picking: FavoritePicker.Kind?

    private var overview: OverviewStore { store.overview }

    var body: some View {
        NavigationStack {
            List {
                if let preferences = overview.preferences {
                    sections(preferences)
                    favoriteScreens(preferences)
                    favoriteGroups(preferences)
                    Section {
                        Button("Restore Default Layout") {
                            overview.update(actionName: "Restore Default Layout", undoManager: undoManager) { $0.restoreLayout() }
                        }
                        .disabled(preferences.hasDefaultLayout)
                        .accessibilityIdentifier("customize.restore")
                    } footer: {
                        Text("Restores the order and shows every section. Favorites stay.")
                    }
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationDestination(item: $picking) { kind in
                FavoritePicker(store: store, kind: kind)
                    .environment(\.editMode, .constant(.inactive))
            }
            .navigationTitle(Text("Customize Overview"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(role: .confirm) { dismiss() }
                        .accessibilityIdentifier("customize.done")
                }
            }
        }
    }

    // MARK: Sections

    private func sections(_ preferences: OverviewPreferences) -> some View {
        Section {
            reorderable(preferences.order, id: \.self) { section in
                Toggle(isOn: Binding(
                    get: { preferences.isVisible(section) },
                    set: { visible in
                        overview.update(actionName: visible ? "Show Section" : "Hide Section", undoManager: undoManager) {
                            $0.setVisible(section, visible)
                        }
                    }
                )) {
                    Label { Text(section.title) } icon: { Image(systemName: section.symbol) }
                }
                .accessibilityIdentifier("customize.section.\(section.rawValue)")
            } onMove: { source, destination in
                overview.update(actionName: "Move Section", undoManager: undoManager) {
                    $0.move(fromOffsets: source, toOffset: destination)
                }
            }
        } header: {
            Text("Sections")
        } footer: {
            Text("The fleet summary always comes first. On a wide screen, each section keeps its column.")
        }
    }

    // MARK: Favorites

    private func favoriteScreens(_ preferences: OverviewPreferences) -> some View {
        let rows = store.screens?.items ?? []
        return Section {
            reorderable(preferences.favorites.screens, id: \.self) { id in
                favoriteLabel(rows.first { $0.id == id }?.name, symbol: "tv")
            } onMove: { source, destination in
                let list = preferences.favorites.screens
                let moved = source.map { list[$0] }
                let target = list[destination...].first { !moved.contains($0) }
                overview.update(actionName: "Move Favorite", undoManager: undoManager) {
                    $0.favorites.move(screens: moved, before: target)
                }
            } onDelete: { offsets in
                let removed = offsets.map { preferences.favorites.screens[$0] }
                overview.update(actionName: "Remove from Favorites", undoManager: undoManager) { value in
                    value.favorites.screens.removeAll { removed.contains($0) }
                }
            }
            Button { picking = .screen } label: {
                Label("Add Screens", systemImage: "plus")
            }
            .accessibilityIdentifier("customize.addScreens")
        } header: {
            Text("Favorite Screens")
        }
    }

    private func favoriteGroups(_ preferences: OverviewPreferences) -> some View {
        let groups = store.screens?.groups ?? []
        return Section {
            reorderable(preferences.favorites.groups, id: \.self) { id in
                favoriteLabel(groups.first { $0.id == id }?.name, symbol: "rectangle.3.group")
            } onMove: { source, destination in
                let list = preferences.favorites.groups
                let moved = source.map { list[$0] }
                let target = list[destination...].first { !moved.contains($0) }
                overview.update(actionName: "Move Favorite", undoManager: undoManager) {
                    $0.favorites.move(groups: moved, before: target)
                }
            } onDelete: { offsets in
                let removed = offsets.map { preferences.favorites.groups[$0] }
                overview.update(actionName: "Remove from Favorites", undoManager: undoManager) { value in
                    value.favorites.groups.removeAll { removed.contains($0) }
                }
            }
            if !groups.isEmpty {
                Button { picking = .group } label: {
                    Label("Add Display Groups", systemImage: "plus")
                }
                .accessibilityIdentifier("customize.addGroups")
            }
        } header: {
            Text("Favorite Display Groups")
        }
    }

    /// A favorite's name from the current list. A favorite outside the
    /// account's access, or deleted, says so and can be removed.
    @ViewBuilder private func favoriteLabel(_ name: String?, symbol: String) -> some View {
        if let name {
            Label { Text(verbatim: name) } icon: { Image(systemName: symbol) }
        } else {
            Label { Text("Not available") } icon: { Image(systemName: "questionmark.square.dashed") }
                .foregroundStyle(.secondary)
        }
    }

    /// Rows a person reorders with the list's move handles, which edit mode
    /// shows on every supported system. The iOS 27 reorder container is not
    /// used: in a list it shows no handles.
    private func reorderable<Item: Hashable, Row: View>(
        _ items: [Item], id: KeyPath<Item, Item>,
        @ViewBuilder row: @escaping (Item) -> Row,
        onMove: @escaping (IndexSet, Int) -> Void,
        onDelete: ((IndexSet) -> Void)? = nil
    ) -> some View {
        ForEach(items, id: id) { row($0) }.onMove(perform: onMove).onDelete(perform: onDelete)
    }
}

/// Adds or removes favorites from the account's current screens or Display
/// Groups.
private struct FavoritePicker: View {
    enum Kind: Hashable { case screen, group }

    let store: OperationsStore
    let kind: Kind

    @Environment(\.undoManager) private var undoManager
    @State private var search = ""

    private var items: [(id: String, name: String)] {
        let query = search.trimmingCharacters(in: .whitespaces)
        let all: [(id: String, name: String)] = switch kind {
        case .screen: (store.screens?.items ?? []).map { ($0.id, $0.name) }
        case .group: (store.screens?.groups ?? []).map { ($0.id, $0.name) }
        }
        return all
            .filter { query.isEmpty || $0.name.localizedStandardContains(query) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    var body: some View {
        List(items, id: \.id) { item in
            let selected = kind == .screen ? store.overview.isFavorite(screen: item.id) : store.overview.isFavorite(group: item.id)
            Button {
                switch kind {
                case .screen: store.overview.toggleFavorite(screen: item.id, undoManager: undoManager)
                case .group: store.overview.toggleFavorite(group: item.id, undoManager: undoManager)
                }
            } label: {
                HStack {
                    Text(verbatim: item.name).foregroundStyle(.primary)
                    Spacer()
                    if selected {
                        Image(systemName: "checkmark").foregroundStyle(.tint).fontWeight(.semibold)
                    }
                }
                .contentShape(.rect)
            }
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("favoritePicker.\(item.id)")
        }
        .searchable(text: $search)
        .navigationTitle(kind == .screen ? Text("Add Screens") : Text("Add Display Groups"))
        .navigationBarTitleDisplayMode(.inline)
    }
}
