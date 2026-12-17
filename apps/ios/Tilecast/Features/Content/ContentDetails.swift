import SwiftUI
import TilecastCore

/// What every library detail shares: the item's read, its actions, the
/// Edit in Studio transition, and a read again each time the view appears,
/// so a change made in the Studio editor shows on return.
@MainActor
@Observable
final class ContentDetailModel<Item: Sendable> {
    private(set) var item: Item?
    private(set) var error: LibraryError?
    let actions = ContentActionState()

    @ObservationIgnored private let read: (ContentLibrary) async throws(LibraryError) -> Item
    @ObservationIgnored private let stores: LibraryStores

    init(stores: LibraryStores, read: @escaping (ContentLibrary) async throws(LibraryError) -> Item) {
        self.stores = stores
        self.read = read
    }

    func load() async {
        guard let library = await stores.library() else {
            error = .unauthenticated
            return
        }
        do throws(LibraryError) {
            item = try await read(library)
            error = nil
        } catch {
            self.error = error
        }
    }
}

/// The shell of a library detail: loading, failure, toolbar actions, and
/// the Edit in Studio button.
struct ContentDetailScaffold<Item: Sendable, Content: View>: View {
    let name: String
    let model: ContentDetailModel<Item>
    let stores: LibraryStores
    @Binding var path: [NativeRoute]
    let target: (Item) -> ContentTarget
    let changed: (Item) -> Void
    @ViewBuilder let content: (Item) -> Content

    @Environment(StudioHost.self) private var host

    private var actions: [ResourceAction<ContentTarget>] {
        ContentActions.actions(.init(
            stores: stores,
            open: { target in
                // Duplicate opens the copy; the item itself is already open.
                if let current = model.item.map(self.target), current.id == target.id { return }
                path.append(target.route)
            },
            edit: { target in
                if let route = NativeRoute.editor(target, host: host) { path.append(route) }
            },
            changed: { _ in await reload() },
            notice: { model.actions.notice = $0 },
            failed: { model.actions.failure = $0 }
        ))
    }

    var body: some View {
        Group {
            if let item = model.item {
                List {
                    content(item)
                    if let route = NativeRoute.editor(target(item), host: host),
                       actions.first(where: { $0.id == "content.edit" })?.resolvedAvailability(for: [target(item)]) == .available {
                        Section {
                            NavigationLink(value: route) {
                                Label { Text("Edit in Studio") } icon: { Image(systemName: "pencil") }
                            }
                            .accessibilityIdentifier("content.editInStudio")
                        }
                    }
                }
                .listStyle(.insetGrouped)
            } else if let error = model.error {
                ContentUnavailableView {
                    Label { Text("Item Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await reload() } }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(Text(verbatim: model.item.map { target($0).name } ?? name))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let item = model.item {
                ToolbarItem(placement: .topBarTrailing) {
                    ResourceActionOverflowMenu(actions: actions, targets: [target(item)], runner: model.actions.runner)
                }
            }
        }
        .contentActionPresentation(model.actions)
        .focusedSceneValue(\.resourceActions, model.item.map {
            FocusedResourceActions("Actions", actions: actions, targets: [target($0)], runner: model.actions.runner)
        })
        .refreshable { await reload() }
        // Runs each time the view appears, including on return from the
        // Studio editor.
        .task { await reload() }
    }

    private func reload() async {
        await model.load()
        if let item = model.item { changed(item) }
    }
}

/// A row that names a related item, opening it natively or in Studio.
struct RelatedRow: View {
    let name: String
    let symbol: String
    let route: NativeRoute?
    var detail: Text?

    var body: some View {
        let label = VStack(alignment: .leading, spacing: 2) {
            Label { Text(verbatim: name) } icon: { Image(systemName: symbol) }
            if let detail { detail.font(.footnote).foregroundStyle(.secondary) }
        }
        if let route {
            NavigationLink(value: route) { label }
        } else {
            label
        }
    }
}

/// Screens, schedules, and campaigns that play an item.
struct UsageSections: View {
    let screens: [(id: String, name: String)]
    let schedules: [(id: String, name: String)]
    let campaigns: [(id: String, name: String)]
    @Environment(StudioHost.self) private var host

    var body: some View {
        Section {
            if screens.isEmpty && schedules.isEmpty && campaigns.isEmpty {
                Text("No screen, schedule, or campaign plays it.").foregroundStyle(.secondary)
            }
            ForEach(screens, id: \.id) { screen in
                RelatedRow(name: screen.name, symbol: "tv", route: .screen(id: screen.id, name: screen.name))
            }
            ForEach(schedules, id: \.id) { schedule in
                RelatedRow(name: schedule.name, symbol: "calendar",
                           route: host.page.flatMap { NativeDestinations.route(.schedule(id: schedule.id), name: schedule.name, in: $0.bridge.navigation) })
            }
            ForEach(campaigns, id: \.id) { campaign in
                RelatedRow(name: campaign.name, symbol: "megaphone", route: nil)
            }
        } header: {
            Text("Played By")
        }
    }
}

// MARK: Playlist

struct PlaylistDetailView: View {
    let playlistID: String
    let name: String
    let stores: LibraryStores
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) private var host
    @State private var model: ContentDetailModel<Playlist>

    init(playlistID: String, name: String, stores: LibraryStores, path: Binding<[NativeRoute]>) {
        self.playlistID = playlistID
        self.name = name
        self.stores = stores
        _path = path
        _model = State(initialValue: ContentDetailModel(stores: stores) { library throws(LibraryError) in
            try await library.playlist(id: playlistID)
        })
    }

    var body: some View {
        ContentDetailScaffold(name: name, model: model, stores: stores, path: $path, target: ContentTarget.init,
                              changed: { stores.playlists.replace($0) }) { playlist in
            Section {
                PublishStateLabel(unpublished: playlist.hasUnpublishedChanges, published: playlist.publishedRevision != nil)
                LabeledContent { Text(playlist.itemCount, format: .number) } label: { Text("Items") }
                LabeledContent {
                    Text(playlist.sourceType == .tag ? "Media with chosen tags" : "Items in a fixed order")
                } label: { Text("Source") }
                LabeledContent { Text(playlist.updatedAt, format: .dateTime) } label: { Text("Updated") }
                if !playlist.description.isEmpty {
                    Text(verbatim: playlist.description).foregroundStyle(.secondary)
                }
            }
            if !playlist.warnings.isEmpty {
                Section {
                    ForEach(Array(playlist.warnings.enumerated()), id: \.offset) { _, warning in
                        Label { Text(verbatim: warning) } icon: {
                            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                        }
                    }
                } header: {
                    Text("Warnings")
                }
            }
            Section {
                if playlist.items.isEmpty {
                    Text("This playlist has no items.").foregroundStyle(.secondary)
                }
                ForEach(playlist.items, id: \.id) { item in
                    RelatedRow(name: item.assetName, symbol: symbol(item), route: route(item), detail: duration(item))
                }
            } header: {
                Text("Items")
            }
            if let usage = playlist.usage {
                UsageSections(screens: usage.screens.map { ($0.id, $0.name) },
                              schedules: usage.schedules.map { ($0.id, $0.name) },
                              campaigns: usage.campaigns.map { ($0.id, $0.name) })
            }
            if !playlist.layoutUsage.isEmpty {
                Section {
                    ForEach(playlist.layoutUsage, id: \.id) { layout in
                        RelatedRow(name: layout.name, symbol: "rectangle.3.group",
                                   route: navigation.flatMap { NativeDestinations.route(.layout(id: layout.id), name: layout.name, in: $0) },
                                   detail: layout.published ? nil : Text("Draft only"))
                    }
                } header: {
                    Text("Used in Layouts")
                }
            }
        }
    }

    private var navigation: NativeNavigationModel? { host.page?.bridge.navigation }

    private func symbol(_ item: Components.Schemas.PlaylistItem) -> String {
        switch item.assetType {
        case .image: "photo"
        case .video: "film"
        case .widget: "square.grid.2x2"
        case .layout: "rectangle.3.group"
        }
    }

    private func route(_ item: Components.Schemas.PlaylistItem) -> NativeRoute? {
        if let layoutID = item.layoutId {
            return navigation.flatMap { NativeDestinations.route(.layout(id: layoutID), name: item.assetName, in: $0) }
        }
        guard let navigation, NativeDestinations.destinationID(for: .media, in: navigation) != nil else { return nil }
        return .media(id: item.assetId, name: item.assetName)
    }

    private func duration(_ item: Components.Schemas.PlaylistItem) -> Text? {
        let seconds = item.durationMs.map { Double($0) / 1000 } ?? item.assetDurationSeconds
        guard let seconds, seconds > 0 else { return nil }
        return Text(Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)))
    }
}

// MARK: Layout

struct LayoutDetailView: View {
    let layoutID: String
    let name: String
    let stores: LibraryStores
    @Binding var path: [NativeRoute]

    @State private var model: ContentDetailModel<LayoutDetail>

    init(layoutID: String, name: String, stores: LibraryStores, path: Binding<[NativeRoute]>) {
        self.layoutID = layoutID
        self.name = name
        self.stores = stores
        _path = path
        _model = State(initialValue: ContentDetailModel(stores: stores) { library throws(LibraryError) in
            try await library.layout(id: layoutID)
        })
    }

    var body: some View {
        ContentDetailScaffold(name: name, model: model, stores: stores, path: $path, target: ContentTarget.init,
                              changed: { _ in Task { await stores.layouts.reload() } }) { layout in
            Section {
                LayoutPreviewImage(id: layout.id, capturedAt: layout.previewUpdatedAt ?? layout.updatedAt,
                                   hasPreview: layout.previewImageUrl != nil, stores: stores)
                    .aspectRatio(CGFloat(layout.canvasWidth) / CGFloat(max(layout.canvasHeight, 1)), contentMode: .fit)
                    .clipShape(.rect(cornerRadius: 12))
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }
            Section {
                PublishStateLabel(unpublished: layout.hasUnpublishedChanges, published: layout.publishedRevision != nil)
                LabeledContent { Text(verbatim: "\(layout.canvasWidth) × \(layout.canvasHeight)") } label: { Text("Canvas") }
                if let published = layout.publishedAt {
                    LabeledContent { Text(published, format: .dateTime) } label: { Text("Published") }
                }
                LabeledContent { Text(layout.updatedAt, format: .dateTime) } label: { Text("Updated") }
                if !layout.dependencies.isEmpty {
                    LabeledContent { Text(layout.dependencies.count, format: .number) } label: { Text("Content It Uses") }
                }
                if !layout.description.isEmpty {
                    Text(verbatim: layout.description).foregroundStyle(.secondary)
                }
            }
            UsageSections(screens: layout.usage.screens.map { ($0.id, $0.name) },
                          schedules: layout.usage.schedules.map { ($0.id, $0.name) },
                          campaigns: layout.usage.campaigns.map { ($0.id, $0.name) })
        }
    }
}

// MARK: Schedule

struct ScheduleDetailView: View {
    let scheduleID: String
    let name: String
    let stores: LibraryStores
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) private var host
    @State private var model: ContentDetailModel<Schedule>

    init(scheduleID: String, name: String, stores: LibraryStores, path: Binding<[NativeRoute]>) {
        self.scheduleID = scheduleID
        self.name = name
        self.stores = stores
        _path = path
        _model = State(initialValue: ContentDetailModel(stores: stores) { library throws(LibraryError) in
            try await library.schedule(id: scheduleID)
        })
    }

    private var navigation: NativeNavigationModel? { host.page?.bridge.navigation }

    var body: some View {
        ContentDetailScaffold(name: name, model: model, stores: stores, path: $path, target: ContentTarget.init,
                              changed: { stores.schedules.replace($0) }) { schedule in
            Section {
                if schedule.enabled {
                    ToneLabel(text: "On", symbol: "play.circle.fill", tone: .healthy)
                } else {
                    ToneLabel(text: "Off", symbol: "pause.circle", tone: .neutral)
                }
                presents(schedule)
                LabeledContent { ScheduleWhenText(schedule: schedule) } label: { Text("When") }
                if let start = schedule.startDate {
                    LabeledContent { Text(verbatim: start) } label: { Text("Starts") }
                }
                if let end = schedule.endDate {
                    LabeledContent { Text(verbatim: end) } label: { Text("Ends") }
                }
                LabeledContent { Text(verbatim: schedule.timezone) } label: { Text("Time Zone") }
                LabeledContent { Text(schedule.priority, format: .number) } label: { Text("Priority") }
                if !schedule.description.isEmpty {
                    Text(verbatim: schedule.description).foregroundStyle(.secondary)
                }
            }
            Section {
                if schedule.targets.isEmpty {
                    Text("This schedule has no screens.").foregroundStyle(.secondary)
                }
                ForEach(schedule.targets, id: \.id) { target in
                    let name = target.name ?? target.id
                    switch target._type {
                    case "screen": RelatedRow(name: name, symbol: "tv", route: .screen(id: target.id, name: name))
                    case "group": RelatedRow(name: name, symbol: "rectangle.3.group.bubble", route: .group(id: target.id, name: name))
                    default: RelatedRow(name: name, symbol: "mappin.and.ellipse", route: nil, detail: Text("Location"))
                    }
                }
            } header: {
                Text("Screens")
            }
        }
    }

    @ViewBuilder private func presents(_ schedule: Schedule) -> some View {
        switch schedule.presentationType {
        case .playlist:
            RelatedRow(name: schedule.playlistName, symbol: "list.bullet.rectangle",
                       route: schedule.playlistId.flatMap { id in navigation.flatMap { NativeDestinations.route(.playlist(id: id), name: schedule.playlistName, in: $0) } })
        case .layout:
            let name = schedule.layoutName ?? ""
            RelatedRow(name: name, symbol: "rectangle.3.group",
                       route: schedule.layoutId.flatMap { id in navigation.flatMap { NativeDestinations.route(.layout(id: id), name: name, in: $0) } })
        case .displayControl:
            Label { Text(displayActionText(schedule.displayAction)) } icon: { Image(systemName: "tv") }
        }
    }
}
