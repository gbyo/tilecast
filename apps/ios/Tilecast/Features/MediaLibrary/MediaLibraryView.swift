import SwiftUI
import TilecastCore

extension MediaQuery.Kind: @retroactive Identifiable {
    public var id: String { rawValue }

    var label: LocalizedStringResource {
        switch self {
        case .media: "Images and Videos"
        case .image: "Images"
        case .video: "Videos"
        case .widget: "Widgets and Websites"
        }
    }
}

extension MediaQuery.Sort: @retroactive Identifiable {
    public var id: String { rawValue }

    var label: LocalizedStringResource {
        switch self {
        case .updated: "Recently Updated"
        case .newest: "Newest"
        case .oldest: "Oldest"
        case .name: "Name"
        }
    }
}

enum MediaLayout: String, CaseIterable, Identifiable {
    case grid, list
    var id: String { rawValue }

    var label: LocalizedStringResource {
        switch self {
        case .grid: "Grid"
        case .list: "List"
        }
    }

    var symbol: String {
        switch self {
        case .grid: "square.grid.2x2"
        case .list: "list.bullet"
        }
    }
}

extension MediaAsset: @retroactive Identifiable {}

/// The media library: the items this account can see, with Studio's
/// filters, upload through the system pickers, and the shared actions.
struct MediaLibraryView: View {
    let store: MediaLibraryStore
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) private var host
    @AppStorage("media.layout") private var layout = MediaLayout.grid
    @State private var search = ""
    @State private var selection = Set<String>()
    @State private var editMode = EditMode.inactive
    @State private var runner = ActionRunner<MediaTarget>()
    @State private var renaming: MediaTarget?
    @State private var failure: ActionFailure?

    private var query: MediaQuery { store.query }

    private func studioPath(_ page: NativeDestinations.StudioPage) -> String? {
        host.page.flatMap { NativeDestinations.path(page, in: $0.bridge.navigation) }
    }

    private var actions: [ResourceAction<MediaTarget>] {
        MediaActions.actions(.init(
            store: store,
            open: { path.append(.media(id: $0.id, name: $0.name)) },
            rename: { renaming = $0 },
            openInStudio: { target in
                if let studio = studioPath(.mediaSearch(target.name)) { path.append(.studio(path: studio, title: target.name)) }
            },
            studioAvailable: studioPath(.mediaSearch("")) != nil,
            failed: { failure = $0 }
        ))
    }

    private var selectedTargets: [MediaTarget] {
        store.items.filter { selection.contains($0.id) }.map(MediaTarget.init)
    }

    private func targets(for asset: MediaAsset) -> [MediaTarget] {
        selection.contains(asset.id) && selection.count > 1 ? selectedTargets : [MediaTarget(asset)]
    }

    private var canUpload: Bool {
        store.can("media.upload") && !query.archived && query.kind != .widget && host.mediaIntake.canBegin
    }

    var body: some View {
        content
            .navigationTitle(query.archived ? Text("Archive") : Text("Media"))
            .searchable(text: $search, prompt: Text("Search media"))
            .onSubmit(of: .search) { store.query.search = search }
            .onChange(of: search) { _, text in
                if text.isEmpty { store.query.search = "" }
            }
            .refreshable { await store.reload() }
            .toolbar { toolbar }
            .environment(\.editMode, $editMode)
            .actionConfirmations(runner)
            .sheet(item: $renaming) { target in
                MediaRenameSheet(store: store, target: target) { failure = ActionFailure($0) }
            }
            .actionFailureAlert($failure)
            .focusedSceneValue(\.resourceActions, FocusedResourceActions(
                "Media", actions: actions, targets: selectedTargets, runner: runner))
            .overlay { overlay }
            .onChange(of: store.items.map(\.id)) { _, ids in
                selection.formIntersection(ids)
            }
            .task { await store.followProcessing() }
    }

    @ViewBuilder private var content: some View {
        switch layout {
        case .grid: grid
        case .list: list
        }
    }

    private var grid: some View {
        ScrollView {
            if let error = store.error, store.loaded {
                MediaErrorBanner(error: error) { await store.reload() }.padding(.horizontal)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 16) {
                ForEach(store.items) { asset in
                    NavigationLink(value: NativeRoute.media(id: asset.id, name: asset.name)) {
                        MediaCard(asset: asset, store: store)
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        ResourceActionMenuContent(actions, targets: [MediaTarget(asset)], presentation: .contextMenu, runner: runner)
                    } preview: {
                        MediaPreview(asset: asset, store: store)
                    }
                    .onAppear { loadMoreIfLast(asset) }
                }
            }
            .padding()
            if store.hasMore { ProgressView().padding() }
        }
    }

    private var list: some View {
        List(selection: $selection) {
            if let error = store.error, store.loaded {
                MediaErrorBanner(error: error) { await store.reload() }
            }
            ForEach(store.items) { asset in
                NavigationLink(value: NativeRoute.media(id: asset.id, name: asset.name)) {
                    MediaRow(asset: asset, store: store)
                }
                .contextMenu {
                    ResourceActionMenuContent(actions, targets: targets(for: asset), presentation: .contextMenu, runner: runner)
                } preview: {
                    MediaPreview(asset: asset, store: store)
                }
                .onAppear { loadMoreIfLast(asset) }
            }
            if store.hasMore {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .listStyle(.plain)
    }

    private func loadMoreIfLast(_ asset: MediaAsset) {
        guard asset.id == store.items.last?.id else { return }
        Task { await store.loadMore() }
    }

    private func upload() {
        let folder = query.folderID.flatMap(UUID.init(uuidString:))
        _ = host.mediaIntake.beginNative(folderID: folder) { [store] count in
            if count > 0 { Task { await store.reload() } }
        }
    }

    @ViewBuilder private var overlay: some View {
        if !store.loaded {
            if let error = store.error {
                ContentUnavailableView {
                    Label { Text("Media Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
                } description: {
                    Text(error.message)
                } actions: {
                    Button("Try Again") { Task { await store.reload() } }
                }
            } else {
                ProgressView()
            }
        } else if store.items.isEmpty {
            if !query.search.isEmpty {
                ContentUnavailableView.search(text: query.search)
            } else {
                ContentUnavailableView {
                    Label { Text(query.archived ? "No Archived Items" : "No Media") } icon: { Image(systemName: "photo.on.rectangle") }
                } description: {
                    Text(query.archived ? "Archived items appear here." : "Upload images or videos to show them on your screens.")
                } actions: {
                    if canUpload { Button("Upload") { upload() } }
                }
            }
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if canUpload {
            ToolbarItem(placement: .primaryAction) {
                Button(action: upload) {
                    Label { Text("Upload") } icon: { Image(systemName: "plus") }
                }
                .keyboardShortcut("u", modifiers: [.command, .shift])
                .accessibilityIdentifier("media.upload")
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Picker(selection: Binding(get: { store.query.kind ?? .media }, set: { store.query.kind = $0 })) {
                    ForEach(MediaQuery.Kind.allCases) { Text($0.label).tag($0) }
                } label: {
                    Label("Show", systemImage: "photo.on.rectangle")
                }
                .pickerStyle(.menu)
                if !store.folders.isEmpty {
                    Picker(selection: Binding(get: { store.query.folderID }, set: { store.query.folderID = $0 })) {
                        Text("All Folders").tag(String?.none)
                        ForEach(store.folders, id: \.id) { folder in
                            Text(verbatim: folder.name).tag(Optional(folder.id))
                        }
                    } label: {
                        Label("Folder", systemImage: "folder")
                    }
                    .pickerStyle(.menu)
                }
                Picker(selection: Binding(get: { store.query.sort }, set: { store.query.sort = $0 })) {
                    ForEach(MediaQuery.Sort.allCases) { Text($0.label).tag($0) }
                } label: {
                    Label("Sort By", systemImage: "arrow.up.arrow.down")
                }
                .pickerStyle(.menu)
                Toggle(isOn: Binding(get: { store.query.archived }, set: { store.query.archived = $0; selection = [] })) {
                    Label("Show Archive", systemImage: "archivebox")
                }
                Picker(selection: $layout) {
                    ForEach(MediaLayout.allCases) { option in
                        Label { Text(option.label) } icon: { Image(systemName: option.symbol) }.tag(option)
                    }
                } label: {
                    Label("View As", systemImage: layout.symbol)
                }
                .pickerStyle(.inline)
            } label: {
                Label("View Options", systemImage: isFiltered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
            }
            .accessibilityIdentifier("media.viewOptions")
        }
        if layout == .list {
            ToolbarItem(placement: .topBarTrailing) {
                EditButton().accessibilityIdentifier("media.select")
            }
        }
        if !selection.isEmpty {
            ToolbarItem(placement: .bottomBar) {
                ResourceActionOverflowMenu(actions: actions, targets: selectedTargets, runner: runner)
            }
        }
    }

    private var isFiltered: Bool {
        query.kind != .media || query.folderID != nil || query.archived
    }
}

/// An item's thumbnail, read once and kept for the connection.
struct MediaThumbnail: View {
    let asset: MediaAsset
    let store: MediaLibraryStore
    var fitsImage = false
    @State private var result: MediaLibraryStore.Thumbnail?

    var body: some View {
        Rectangle().fill(.quaternary)
            .overlay {
                GeometryReader { geometry in
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .aspectRatio(contentMode: fitsImage ? .fit : .fill)
                            .frame(width: geometry.size.width, height: geometry.size.height)
                            .clipped()
                    } else {
                        placeholder
                            .frame(width: geometry.size.width, height: geometry.size.height)
                            .clipped()
                    }
                }
            }
        .overlay(alignment: .topLeading) {
            if asset.archivedAt != nil {
                Image(systemName: "archivebox.fill")
                    .font(.caption2)
                    .padding(4)
                    .background(.ultraThinMaterial, in: .circle)
                    .padding(4)
                    .accessibilityLabel(Text("Archived"))
            }
        }
        .clipped()
        .task(id: "\(asset.id)|\(asset.updatedAt.timeIntervalSince1970)") { await load() }
    }

    private var image: UIImage? {
        if case .image(let image) = result { return image }
        return store.cachedThumbnail(asset)
    }

    /// What stands in for the image, by why there is none.
    @ViewBuilder private var placeholder: some View {
        let kind = Image(systemName: MediaKindStyle(asset).symbol).font(.title).foregroundStyle(.secondary)
        if asset.processingStatus == .failed {
            Image(systemName: "exclamationmark.triangle").font(.title2).foregroundStyle(.secondary)
                .accessibilityHidden(true)
        } else if asset.isProcessing {
            ProgressView().accessibilityHidden(true)
        } else {
            switch result {
            case .forbidden:
                Image(systemName: "lock").font(.title2).foregroundStyle(.secondary)
                    .accessibilityLabel(Text("Thumbnail not available to your account"))
            case .failed:
                VStack(spacing: 4) {
                    kind
                    Image(systemName: "arrow.clockwise").font(.caption).foregroundStyle(.secondary)
                }
                .accessibilityLabel(Text("Thumbnail couldn't be loaded"))
            case nil where MediaLibraryStore.hasThumbnail(asset):
                kind.opacity(0.5).accessibilityHidden(true)
            default:
                kind.accessibilityHidden(true)
            }
        }
    }

    /// Reads the thumbnail while the item is visible. A failed read is
    /// tried again after a pause, a few times.
    private func load() async {
        result = nil
        guard !asset.isProcessing, asset.processingStatus != .failed else { return }
        for attempt in 0..<3 {
            if attempt > 0 {
                try? await Task.sleep(for: MediaLibraryStore.thumbnailRetryInterval)
                guard !Task.isCancelled else { return }
            }
            let next = await store.thumbnail(asset)
            guard !Task.isCancelled else { return }
            result = next
            if case .failed = next { continue }
            return
        }
    }
}

/// The symbol and name of an item's type.
struct MediaKindStyle {
    let symbol: String
    let label: LocalizedStringResource

    init(_ asset: MediaAsset) {
        switch asset._type {
        case .image: symbol = "photo"; label = "Image"
        case .video: symbol = "film"; label = "Video"
        case .widget: symbol = asset.website != nil ? "globe" : "square.grid.2x2"; label = asset.website != nil ? "Website" : "Widget"
        }
    }
}

/// Processing state in words, shown only when the item is not ready.
struct MediaStatusLabel: View {
    let asset: MediaAsset

    var body: some View {
        switch asset.processingStatus {
        case .ready, .deleted, .deleting:
            EmptyView()
        case .failed:
            ToneLabel(text: "Processing Failed", symbol: "exclamationmark.triangle.fill", tone: .critical)
        default:
            if let progress = asset.processingProgress, progress > 0 {
                ToneLabel(text: "Processing \(progress.formatted(.percent.precision(.fractionLength(0))))",
                          symbol: "hourglass", tone: .neutral)
            } else {
                ToneLabel(text: "Processing", symbol: "hourglass", tone: .neutral)
            }
        }
    }
}

struct MediaCard: View {
    let asset: MediaAsset
    let store: MediaLibraryStore

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            MediaThumbnail(asset: asset, store: store)
                .aspectRatio(16 / 9, contentMode: .fit)
                .clipShape(.rect(cornerRadius: 10))
                .overlay(alignment: .bottomTrailing) {
                    if let duration = asset.durationSeconds, duration > 0 {
                        Text(Duration.seconds(duration).formatted(.time(pattern: .minuteSecond)))
                            .font(.caption2.monospacedDigit().weight(.semibold))
                            .padding(.horizontal, 5).padding(.vertical, 2)
                            .background(.black.opacity(0.6), in: .capsule)
                            .foregroundStyle(.white)
                            .padding(6)
                    }
                }
            Text(verbatim: asset.name).font(.subheadline.weight(.medium)).lineLimit(1)
            MediaStatusLabel(asset: asset).font(.caption)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(MediaKindStyle(asset).label))
    }
}

struct MediaRow: View {
    let asset: MediaAsset
    let store: MediaLibraryStore

    var body: some View {
        HStack(spacing: 12) {
            MediaThumbnail(asset: asset, store: store)
                .frame(width: 72, height: 44)
                .clipShape(.rect(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: asset.name).font(.body.weight(.medium)).lineLimit(1)
                HStack(spacing: 6) {
                    Text(MediaKindStyle(asset).label)
                    Text(Int64(asset.originalSize), format: .byteCount(style: .file))
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                MediaStatusLabel(asset: asset).font(.footnote)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The context menu preview: a larger thumbnail and the item's facts, from
/// what the library already read.
struct MediaPreview: View {
    let asset: MediaAsset
    let store: MediaLibraryStore

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            MediaThumbnail(asset: asset, store: store, fitsImage: true)
                .aspectRatio(16 / 9, contentMode: .fit)
                .clipped()
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: asset.name).font(.headline)
                MediaFacts(asset: asset).font(.subheadline).foregroundStyle(.secondary)
                MediaStatusLabel(asset: asset).font(.subheadline)
            }
            .padding([.horizontal, .bottom])
        }
        .frame(width: 340)
    }
}

/// Type, size and dimensions on one line.
struct MediaFacts: View {
    let asset: MediaAsset

    var body: some View {
        HStack(spacing: 6) {
            Text(MediaKindStyle(asset).label)
            if let width = asset.width, let height = asset.height {
                Text(verbatim: "\(width) × \(height)")
            }
            if asset._type != .widget {
                Text(Int64(asset.originalSize), format: .byteCount(style: .file))
            }
        }
    }
}

struct MediaErrorBanner: View {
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

/// Changes an item's name and description.
struct MediaRenameSheet: View {
    let store: MediaLibraryStore
    let target: MediaTarget
    let failed: (LibraryError) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var description = ""
    @State private var loaded = false
    @State private var saving = false

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var valid: Bool { (1...180).contains(trimmed.count) && description.count <= 2000 }

    var body: some View {
        NavigationStack {
            Form {
                TextField(text: $name) { Text("Name") }
                    .accessibilityIdentifier("media.rename.name")
                TextField(text: $description, axis: .vertical) { Text("Description") }
                    .lineLimit(3...8)
            }
            .disabled(!loaded || saving)
            .navigationTitle(Text("Rename"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(!loaded || !valid || saving)
                }
            }
            .task {
                guard !loaded else { return }
                name = target.name
                if let asset = try? await store.asset(target.id) {
                    name = asset.name
                    description = asset.description
                }
                loaded = true
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do throws(LibraryError) {
            _ = try await store.rename(target.id, name: trimmed, description: description)
            dismiss()
        } catch {
            dismiss()
            failed(error)
        }
    }
}
