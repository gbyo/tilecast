import SwiftUI
import TilecastCore

/// The state an action needs from its view: a confirmation runner, a
/// failure alert, and a short notice such as "Submitted for review."
@MainActor
@Observable
final class ContentActionState {
    let runner = ActionRunner<ContentTarget>()
    var failure: ActionFailure?
    var notice: LocalizedStringResource?
}

extension View {
    func contentActionPresentation(_ state: ContentActionState) -> some View {
        @Bindable var state = state
        return actionConfirmations(state.runner)
            .actionFailureAlert($state.failure)
            .alert(state.notice.map { Text($0) } ?? Text(verbatim: ""),
                   isPresented: Binding(get: { state.notice != nil }, set: { if !$0 { state.notice = nil } })) {
                Button("OK") {}
            }
    }
}

extension NativeRoute {
    /// The Studio editor of a library item, opened as a workspace on the
    /// native stack. Nil when the catalog has no Studio page for it.
    @MainActor
    static func editor(_ target: ContentTarget, host: StudioHost) -> NativeRoute? {
        guard let navigation = host.page?.bridge.navigation,
              let path = NativeDestinations.path(target.studioPage, in: navigation) else { return nil }
        return .studio(path: path, title: target.name)
    }
}

/// One library list: search, pages, context menus, and the shared actions.
struct ContentBrowser<Item: Identifiable & Sendable, Row: View>: View where Item.ID == String {
    let title: LocalizedStringResource
    let searchPrompt: LocalizedStringResource
    let empty: (title: LocalizedStringResource, message: LocalizedStringResource, symbol: String)
    let store: LibraryListStore<Item>
    let stores: LibraryStores
    @Binding var path: [NativeRoute]
    let target: (Item) -> ContentTarget
    @ViewBuilder let row: (Item) -> Row

    @Environment(StudioHost.self) private var host
    @State private var state = ContentActionState()
    @State private var search = ""

    private var actions: [ResourceAction<ContentTarget>] {
        ContentActions.actions(.init(
            stores: stores,
            open: { path.append($0.route) },
            edit: { target in
                if let route = NativeRoute.editor(target, host: host) { path.append(route) }
            },
            changed: { [store] _ in await store.reload() },
            notice: { state.notice = $0 },
            failed: { state.failure = $0 }
        ))
    }

    var body: some View {
        List {
            if let error = store.error, store.loaded {
                LibraryErrorBanner(error: error) { await store.reload() }
            }
            ForEach(store.items) { item in
                let target = target(item)
                NavigationLink(value: target.route) {
                    row(item)
                }
                .contextMenu {
                    ResourceActionMenuContent(actions, targets: [target], presentation: .contextMenu, runner: state.runner)
                }
                .swipeActions(edge: .trailing) {
                    ResourceSwipeActions(actions: actions, ids: ["content.edit"], target: target, runner: state.runner)
                }
                .onAppear {
                    if item.id == store.items.last?.id { Task { await store.loadMore() } }
                }
            }
            if store.hasMore {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(Text(title))
        .searchable(text: $search, prompt: Text(searchPrompt))
        .onSubmit(of: .search) { store.search = search }
        .onChange(of: search) { _, text in
            if text.isEmpty { store.search = "" }
        }
        .refreshable { await store.reload() }
        .contentActionPresentation(state)
        .overlay { overlay }
        .task { await store.reloadIfStale() }
    }

    @ViewBuilder private var overlay: some View {
        if !store.loaded {
            if let error = store.error {
                ContentUnavailableView {
                    Label { Text(title) } icon: { Image(systemName: "exclamationmark.triangle") }
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await store.reload() } }
                }
            } else {
                ProgressView()
            }
        } else if store.items.isEmpty {
            if !store.search.isEmpty {
                ContentUnavailableView.search(text: store.search)
            } else {
                ContentUnavailableView {
                    Label { Text(empty.title) } icon: { Image(systemName: empty.symbol) }
                } description: {
                    Text(empty.message)
                }
            }
        }
    }
}

struct LibraryErrorBanner: View {
    let error: LibraryError
    let retry: () async -> Void

    var body: some View {
        HStack {
            ToneLabel(text: error.message, symbol: "exclamationmark.triangle.fill", tone: .degraded)
            Spacer()
            Button("Try Again") { Task { await retry() } }
        }
        .font(.footnote)
    }
}

// MARK: Playlists

struct PlaylistsView: View {
    let stores: LibraryStores
    @Binding var path: [NativeRoute]

    var body: some View {
        ContentBrowser(
            title: "Playlists", searchPrompt: "Search playlists",
            empty: ("No Playlists", "Create a playlist in Studio to order media for your screens.", "list.bullet.rectangle"),
            store: stores.playlists, stores: stores, path: $path, target: ContentTarget.init
        ) { playlist in
            PlaylistRow(playlist: playlist)
        }
    }
}

struct PlaylistRow: View {
    let playlist: Playlist

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: playlist.name).font(.body.weight(.medium))
            HStack(spacing: 10) {
                Label {
                    Text(playlist.itemCount, format: .number)
                } icon: {
                    Image(systemName: playlist.sourceType == .tag ? "tag" : "list.bullet")
                }
                .accessibilityLabel(Text("Items"))
                .accessibilityValue(Text(playlist.itemCount, format: .number))
                PublishStateLabel(unpublished: playlist.hasUnpublishedChanges,
                                  published: playlist.publishedRevision != nil)
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Whether the draft differs from what screens play.
struct PublishStateLabel: View {
    let unpublished: Bool
    let published: Bool

    var body: some View {
        if !published {
            ToneLabel(text: "Not Published", symbol: "circle.dashed", tone: .neutral)
        } else if unpublished {
            ToneLabel(text: "Unpublished Changes", symbol: "pencil.circle", tone: .degraded)
        } else {
            ToneLabel(text: "Published", symbol: "checkmark.circle", tone: .healthy)
        }
    }
}

// MARK: Layouts

struct LayoutsView: View {
    let stores: LibraryStores
    @Binding var path: [NativeRoute]

    var body: some View {
        ContentBrowser(
            title: "Layouts", searchPrompt: "Search Layouts",
            empty: ("No Layouts", "Create a Layout in Studio to arrange zones on a screen.", "rectangle.3.group"),
            store: stores.layouts, stores: stores, path: $path, target: ContentTarget.init
        ) { layout in
            LayoutRow(layout: layout, stores: stores)
        }
    }
}

struct LayoutRow: View {
    let layout: LayoutSummary
    let stores: LibraryStores

    var body: some View {
        HStack(spacing: 12) {
            LayoutPreviewImage(id: layout.id, capturedAt: layout.previewUpdatedAt ?? layout.updatedAt,
                               hasPreview: layout.previewImageUrl != nil, stores: stores)
                .frame(width: 80, height: 45)
                .clipShape(.rect(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: layout.name).font(.body.weight(.medium))
                HStack(spacing: 10) {
                    Text(verbatim: "\(layout.canvasWidth) × \(layout.canvasHeight)")
                    PublishStateLabel(unpublished: layout.hasUnpublishedChanges, published: layout.publishedRevision != nil)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The frozen preview Studio captured from the Layout editor.
struct LayoutPreviewImage: View {
    let id: String
    let capturedAt: Date
    let hasPreview: Bool
    let stores: LibraryStores
    @State private var loaded: (key: String, image: UIImage)?

    private var key: String { "\(id)|\(capturedAt.timeIntervalSince1970)|\(hasPreview)" }

    var body: some View {
        ZStack {
            Rectangle().fill(.quaternary)
            if hasPreview, let image = (loaded?.key == key ? loaded?.image : nil) ?? stores.cachedLayoutPreview(id: id, capturedAt: capturedAt) {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                Image(systemName: "rectangle.3.group").foregroundStyle(.secondary)
            }
        }
        .accessibilityHidden(true)
        .task(id: key) {
            loaded = nil
            guard hasPreview else { return }
            let requestedKey = key
            let image = await stores.layoutPreview(id: id, capturedAt: capturedAt)
            guard !Task.isCancelled, let image else { return }
            loaded = (requestedKey, image)
        }
    }
}

// MARK: Schedules

struct SchedulesView: View {
    let stores: LibraryStores
    @Binding var path: [NativeRoute]

    var body: some View {
        ContentBrowser(
            title: "Schedules", searchPrompt: "Search schedules",
            empty: ("No Schedules", "Create a schedule in Studio to choose what plays and when.", "calendar"),
            store: stores.schedules, stores: stores, path: $path, target: ContentTarget.init
        ) { schedule in
            ScheduleRow(schedule: schedule)
        }
    }
}

struct ScheduleRow: View {
    let schedule: Schedule

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: schedule.name).font(.body.weight(.medium))
                Spacer(minLength: 8)
                if !schedule.enabled {
                    ToneLabel(text: "Off", symbol: "pause.circle", tone: .neutral).font(.footnote)
                }
            }
            SchedulePresentationLabel(schedule: schedule).font(.footnote)
            ScheduleWhenText(schedule: schedule).font(.footnote).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// What a schedule presents: a playlist, a Layout, or a display action.
struct SchedulePresentationLabel: View {
    let schedule: Schedule

    var body: some View {
        switch schedule.presentationType {
        case .playlist:
            Label { Text(verbatim: schedule.playlistName) } icon: { Image(systemName: "list.bullet.rectangle") }
        case .layout:
            Label { Text(verbatim: schedule.layoutName ?? "") } icon: { Image(systemName: "rectangle.3.group") }
        case .displayControl:
            Label { Text(displayActionText(schedule.displayAction)) } icon: { Image(systemName: "tv") }
        }
    }
}

/// A display action in words.
func displayActionText(_ action: Components.Schemas.DisplayControlAction?) -> LocalizedStringResource {
    guard let action else { return "Display Control" }
    switch action._type {
    case .displayPowerOn: return "Turn Display On"
    case .displayPowerOff: return "Turn Display Off"
    case .displaySetInput: return "Switch Input to \(action.input ?? "")"
    case .displaySetVolume: return "Set Volume to \(action.volume ?? 0)"
    case .displayMute: return "Mute Display"
    case .displayUnmute: return "Unmute Display"
    case .displaySetBrightness: return "Set Brightness to \(action.brightness ?? 0)"
    }
}

/// When a schedule runs, in the schedule's own time zone.
struct ScheduleWhenText: View {
    let schedule: Schedule

    var body: some View {
        switch schedule._type {
        case .weekly:
            Text(verbatim: "\(days), \(hours)")
        case .oneTime:
            if let start = schedule.oneTimeStart, let end = schedule.oneTimeEnd {
                Text(verbatim: interval(start, end))
            } else {
                Text("One Time")
            }
        }
    }

    private func interval(_ start: Date, _ end: Date) -> String {
        let formatter = DateIntervalFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        formatter.timeZone = TimeZone(identifier: schedule.timezone) ?? .gmt
        return formatter.string(from: start, to: max(start, end))
    }

    private var days: String {
        let all = Set(schedule.daysOfWeek ?? [])
        if all.count == 7 { return String(localized: "Every Day") }
        let symbols = Calendar.current.shortWeekdaySymbols
        let first = Calendar.current.firstWeekday - 1
        let ordered = (0..<7).map { ($0 + first) % 7 }.filter(all.contains)
        return ordered.compactMap { symbols.indices.contains($0) ? symbols[$0] : nil }.formatted(.list(type: .and, width: .narrow))
    }

    private var hours: String {
        guard let start = schedule.dailyStart, let end = schedule.dailyEnd else { return String(localized: "All Day") }
        return "\(start)–\(end)"
    }
}
