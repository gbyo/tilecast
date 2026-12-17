import SwiftUI
import TilecastCore
import TilecastOperations

/// What a default-content picker changes: one screen, whose assignment may
/// reach its whole Display Group.
struct DefaultContentPickerRequest: Identifiable {
    let id = UUID()
    let screenID: String
    let screenName: String
    /// What is assigned now, to mark it in the list.
    let currentID: String?
}

/// Chooses a screen's default content from the paginated playlist and
/// Layout lists. Before it changes anything it reads the scope the change
/// reaches; a screen in a Display Group writes the group default, so the
/// person confirms the group and its member count. The Server refuses the
/// change when that scope changed since.
struct DefaultContentPicker: View {
    enum Kind: Hashable { case playlists, layouts }

    let request: DefaultContentPickerRequest
    let store: OperationsStore
    let onChange: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var kind: Kind = .playlists
    @State private var playlists: LibraryListStore<Playlist>
    @State private var layouts: LibraryListStore<LayoutSummary>
    @State private var pending: Choice?
    @State private var confirming = false
    @State private var working = false
    @State private var error: OperationsError?

    /// A change the person picked, with the scope it reaches.
    struct Choice: Equatable {
        enum Content: Equatable {
            case playlist(id: String, name: String)
            case layout(id: String, name: String)
            case none
        }

        let content: Content
        let scope: AssignmentScope?
    }

    init(request: DefaultContentPickerRequest, store: OperationsStore, onChange: @escaping () async -> Void) {
        self.request = request
        self.store = store
        self.onChange = onChange
        let library = store.library
        _playlists = State(initialValue: LibraryListStore(session: library.session, access: library.access) { library, search, page throws(LibraryError) in
            try await library.playlists(search: search, page: page)
        })
        _layouts = State(initialValue: LibraryListStore(session: library.session, access: library.access) { library, search, page throws(LibraryError) in
            try await library.layouts(search: search, page: page)
        })
    }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Section { ToneLabel(text: error.message, symbol: "exclamationmark.triangle.fill", tone: .degraded) }
                }
                Section {
                    Picker(selection: $kind) {
                        Text("Playlists").tag(Kind.playlists)
                        Text("Layouts").tag(Kind.layouts)
                    } label: {
                        Text("Content Type")
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
                switch kind {
                case .playlists:
                    ForEach(playlists.items) { item in
                        row(id: item.id, name: item.name, published: item.publishedRevision != nil) {
                            .playlist(id: item.id, name: item.name)
                        }
                    }
                    footer(playlists)
                case .layouts:
                    ForEach(layouts.items) { item in
                        row(id: item.id, name: item.name, published: item.publishedRevision != nil) {
                            .layout(id: item.id, name: item.name)
                        }
                    }
                    footer(layouts)
                }
                if request.currentID != nil {
                    Section {
                        Button("Remove Default Content", role: .destructive) {
                            Task { await choose(.none) }
                        }
                        .disabled(working)
                    }
                }
            }
            .searchable(text: searchBinding, prompt: Text("Search"))
            .navigationTitle(Text("Default Content"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(working)
                }
            }
            .task(id: kind) {
                switch kind {
                case .playlists: if !playlists.loaded { await playlists.reload() }
                case .layouts: if !layouts.loaded { await layouts.reload() }
                }
            }
            .confirmationDialog(confirmationTitle, isPresented: $confirming, titleVisibility: .visible, presenting: pending) { choice in
                Button(role: choice.content == .none ? .destructive : nil) {
                    Task { await apply(choice) }
                } label: {
                    Text(choice.content == .none ? "Remove" : "Change Default Content")
                }
            } message: { choice in
                if let scope = choice.scope, scope.reachesGroup {
                    Text("\(request.screenName) is in \(scope.groupName ?? String(localized: "a Display Group")). This changes the group's default content on \(scope.memberCount) screens.")
                }
            }
        }
        .interactiveDismissDisabled(working)
    }

    private var confirmationTitle: Text {
        guard let pending else { return Text(verbatim: "") }
        switch pending.content {
        case .playlist(_, let name), .layout(_, let name): return Text("Show \(name) by default?")
        case .none: return Text("Remove the default content?")
        }
    }

    private var searchBinding: Binding<String> {
        Binding(
            get: { kind == .playlists ? playlists.search : layouts.search },
            set: { text in
                if kind == .playlists { playlists.search = text } else { layouts.search = text }
            }
        )
    }

    private func row(id: String, name: String, published: Bool, content: @escaping () -> Choice.Content) -> some View {
        Button {
            Task { await choose(content()) }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: name).foregroundStyle(.primary)
                    if !published {
                        Text("Publish it in Studio before a screen can show it.").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if id == request.currentID {
                    Image(systemName: "checkmark").foregroundStyle(.tint).accessibilityLabel(Text("Current"))
                }
            }
        }
        .disabled(!published || working || id == request.currentID)
    }

    @ViewBuilder private func footer<Item>(_ list: LibraryListStore<Item>) -> some View {
        if list.hasMore {
            ProgressView().frame(maxWidth: .infinity).task { await list.loadMore() }
        } else if list.loaded, list.items.isEmpty {
            Text("Nothing matches.").foregroundStyle(.secondary)
        } else if !list.loaded, list.isLoading {
            ProgressView().frame(maxWidth: .infinity)
        }
    }

    /// Reads the scope first, so the confirmation names what changes. After
    /// a refused change the person always confirms again.
    private func choose(_ content: Choice.Content, confirmAgain: Bool = false) async {
        guard let service = await store.management() else {
            error = .unauthenticated
            return
        }
        working = true
        defer { working = false }
        do {
            let scope = try await service.assignment(screenID: request.screenID).scope
            pending = Choice(content: content, scope: scope)
            if confirmAgain || scope?.reachesGroup == true || content == .none {
                confirming = true
            } else {
                await apply(pending!)
            }
        } catch {
            self.error = error
        }
    }

    /// Applies once with the confirmed scope. A changed scope reads it
    /// again and asks again; no failure is retried on its own.
    private func apply(_ choice: Choice) async {
        guard let service = await store.management() else { return }
        working = true
        defer { working = false }
        do {
            switch choice.content {
            case .playlist(let id, _):
                try await service.assignDefaultContent(screenID: request.screenID, contentType: .playlist, contentID: id,
                                                       expectedScope: choice.scope?.fingerprint)
            case .layout(let id, _):
                try await service.assignDefaultContent(screenID: request.screenID, contentType: .layout, contentID: id,
                                                       expectedScope: choice.scope?.fingerprint)
            case .none:
                try await service.clearDefaultContent(screenID: request.screenID, expectedScope: choice.scope?.fingerprint)
            }
            await onChange()
            dismiss()
        } catch .conflict {
            error = .conflict
            await choose(choice.content, confirmAgain: true)
        } catch {
            self.error = error
        }
    }
}
