import SwiftUI
import TilecastCore

/// One media library item: its preview, facts, processing state, where it
/// is used, and the shared actions. Editing that the app does not offer
/// natively opens Studio.
struct MediaDetailView: View {
    let assetID: String
    let name: String
    let store: MediaLibraryStore
    @Binding var path: [NativeRoute]

    @Environment(StudioHost.self) private var host
    @State private var asset: MediaAsset?
    @State private var error: MediaLibraryError?
    @State private var runner = ActionRunner<MediaTarget>()
    @State private var renaming: MediaTarget?
    @State private var failure: MediaLibraryError?

    private func studioPath(_ page: NativeDestinations.StudioPage) -> String? {
        host.page.flatMap { NativeDestinations.path(page, in: $0.bridge.navigation) }
    }

    private var actions: [ResourceAction<MediaTarget>] {
        MediaActions.actions(.init(
            store: store,
            open: { _ in },
            rename: { renaming = $0 },
            openInStudio: { target in
                if let studio = studioPath(.mediaSearch(target.name)) { path.append(.studio(path: studio, title: target.name)) }
            },
            studioAvailable: studioPath(.mediaSearch("")) != nil,
            failed: { failure = $0 }
        ))
    }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: asset?.name ?? name))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let asset {
                    ToolbarItem(placement: .topBarTrailing) {
                        ResourceActionOverflowMenu(actions: actions, targets: [MediaTarget(asset)], runner: runner)
                    }
                }
            }
            .actionConfirmations(runner)
            .sheet(item: $renaming, onDismiss: { Task { await load() } }) { target in
                MediaRenameSheet(store: store, target: target) { failure = $0 }
            }
            .alert(Text("Couldn't Complete the Action"),
                   isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
                   presenting: failure) { _ in
                Button("OK") {}
            } message: { error in
                Text(error.message)
            }
            .focusedSceneValue(\.resourceActions, asset.map {
                FocusedResourceActions("Media", actions: actions, targets: [MediaTarget($0)], runner: runner)
            })
            .refreshable { await load() }
            .task { await follow() }
            .onChange(of: store.items.first { $0.id == assetID }?.updatedAt) { _, _ in
                // An action in the library or here changed the item.
                if let changed = store.items.first(where: { $0.id == assetID }) { asset = changed }
            }
    }

    @ViewBuilder private var content: some View {
        if let asset {
            details(asset)
        } else if let error {
            ContentUnavailableView {
                Label { Text("Item Unavailable") } icon: { Image(systemName: "exclamationmark.triangle") }
            } description: {
                Text(error.message)
            } actions: {
                Button("Try Again") { Task { await load() } }
            }
        } else {
            ProgressView()
        }
    }

    private func details(_ asset: MediaAsset) -> some View {
        List {
            Section {
                MediaThumbnail(asset: asset, store: store)
                    .aspectRatio(16 / 9, contentMode: .fit)
                    .clipShape(.rect(cornerRadius: 12))
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }
            if asset.processingStatus != .ready || asset.archivedAt != nil {
                Section {
                    MediaStatusLabel(asset: asset)
                    if let message = asset.errorMessage, asset.processingStatus == .failed {
                        Text(verbatim: message).font(.footnote).foregroundStyle(.secondary)
                    }
                    if let archived = asset.archivedAt {
                        LabeledContent { Text(archived, format: .dateTime) } label: { Text("Archived") }
                    }
                } header: {
                    Text("Status")
                }
            }
            Section {
                LabeledContent { Text(MediaKindStyle(asset).label) } label: { Text("Type") }
                if let width = asset.width, let height = asset.height {
                    LabeledContent { Text(verbatim: "\(width) × \(height)") } label: { Text("Dimensions") }
                }
                if let duration = asset.durationSeconds, duration > 0 {
                    LabeledContent {
                        Text(Duration.seconds(duration).formatted(.time(pattern: .hourMinuteSecond)))
                    } label: { Text("Duration") }
                }
                if let frameRate = asset.frameRate, frameRate > 0 {
                    LabeledContent { Text(frameRate, format: .number.precision(.fractionLength(0...2))) } label: { Text("Frame Rate") }
                }
                if let codec = asset.videoCodec, !codec.isEmpty {
                    LabeledContent { Text(verbatim: codec) } label: { Text("Video Codec") }
                }
                if asset._type != .widget {
                    LabeledContent { Text(Int64(asset.originalSize), format: .byteCount(style: .file)) } label: { Text("Size") }
                    if !asset.originalFilename.isEmpty {
                        LabeledContent { Text(verbatim: asset.originalFilename) } label: { Text("File Name") }
                    }
                }
                if let folder = asset.folderId.flatMap({ id in store.folders.first { $0.id == id } }) {
                    LabeledContent { Text(verbatim: folder.name) } label: { Text("Folder") }
                }
                if !asset.tags.isEmpty {
                    LabeledContent {
                        Text(verbatim: asset.tags.map(\.name).formatted(.list(type: .and)))
                    } label: { Text("Tags") }
                }
                if let creator = asset.creator {
                    LabeledContent { Text(verbatim: creator.name) } label: { Text("Added By") }
                }
                LabeledContent { Text(asset.createdAt, format: .dateTime) } label: { Text("Added") }
                LabeledContent { Text(asset.updatedAt, format: .dateTime) } label: { Text("Updated") }
            } header: {
                Text("Details")
            }
            if !asset.description.isEmpty {
                Section {
                    Text(verbatim: asset.description)
                } header: {
                    Text("Description")
                }
            }
            if asset.availableFrom != nil || asset.expiresAt != nil {
                Section {
                    if let from = asset.availableFrom {
                        LabeledContent { Text(from, format: .dateTime) } label: { Text("Available From") }
                    }
                    if let until = asset.expiresAt {
                        LabeledContent { Text(until, format: .dateTime) } label: { Text("Expires") }
                    }
                } header: {
                    Text("Availability")
                }
            }
            usage(asset)
            if let studio = studioPath(.mediaSearch(asset.name)) {
                Section {
                    Button {
                        path.append(.studio(path: studio, title: asset.name))
                    } label: {
                        Label { Text("Open in Studio") } icon: { Image(systemName: "safari") }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
    }

    @ViewBuilder private func usage(_ asset: MediaAsset) -> some View {
        let playlists = asset.playlistsUsing ?? []
        Section {
            if playlists.isEmpty && asset.layoutUsage.isEmpty {
                if asset.playlistUsage > 0 {
                    LabeledContent { Text(asset.playlistUsage, format: .number) } label: { Text("Playlists") }
                } else {
                    Text("Not used in any playlist or Layout.").foregroundStyle(.secondary)
                }
            }
            ForEach(playlists, id: \.id) { playlist in
                let row = UsageRow(name: playlist.name, symbol: "list.bullet.rectangle", kind: "Playlist", plays: playlist.plays)
                if let studio = studioPath(.playlist(id: playlist.id)) {
                    NavigationLink(value: NativeRoute.studio(path: studio, title: playlist.name)) { row }
                } else {
                    row
                }
            }
            ForEach(asset.layoutUsage, id: \.id) { layout in
                let row = UsageRow(name: layout.name, symbol: "rectangle.3.group",
                                   kind: layout.published ? "Layout" : "Layout Draft", plays: layout.plays)
                if let studio = studioPath(.layout(id: layout.id)) {
                    NavigationLink(value: NativeRoute.studio(path: studio, title: layout.name)) { row }
                } else {
                    row
                }
            }
        } header: {
            Text("Used By")
        }
    }

    private func load() async {
        do throws(MediaLibraryError) {
            asset = try await store.asset(assetID)
            error = nil
        } catch {
            self.error = error
        }
    }

    /// Reads the item, and again while it processes.
    private func follow() async {
        await load()
        while !Task.isCancelled, asset?.isProcessing == true {
            try? await Task.sleep(for: MediaLibraryStore.processingInterval)
            guard !Task.isCancelled else { return }
            await load()
        }
    }
}

private struct UsageRow: View {
    let name: String
    let symbol: String
    let kind: LocalizedStringResource
    let plays: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Label { Text(verbatim: name) } icon: { Image(systemName: symbol) }
            HStack(spacing: 6) {
                Text(kind)
                if !plays { Text("Not playing") }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
    }
}
