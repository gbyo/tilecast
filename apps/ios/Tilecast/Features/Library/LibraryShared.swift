import SwiftUI
import TilecastCore

extension LibraryError {
    /// What the person can do about the failure.
    var message: LocalizedStringResource {
        switch self {
        case .unauthenticated: "Sign in again to continue."
        case .forbidden: "Your account can't do this."
        case .notFound: "This is no longer available."
        case .conflict: "The item changed since it was read. Check it and try again."
        case .invalid: "The Server refused this request."
        case .unavailable: "The Server can't be reached."
        case .unexpectedResponse: "The Server sent an answer this app doesn't understand."
        }
    }
}

/// A failed action, with the words for this action. Shown with
/// `actionFailureAlert(_:)`.
struct ActionFailure: Identifiable {
    let id = UUID()
    let message: LocalizedStringResource

    init(_ message: LocalizedStringResource) {
        self.message = message
    }

    init(_ error: LibraryError) {
        message = error.message
    }
}

extension View {
    func actionFailureAlert(_ failure: Binding<ActionFailure?>) -> some View {
        alert(Text("Couldn't Complete the Action"),
              isPresented: Binding(get: { failure.wrappedValue != nil }, set: { if !$0 { failure.wrappedValue = nil } }),
              presenting: failure.wrappedValue) { _ in
            Button("OK") {}
        } message: { failure in
            Text(failure.message)
        }
    }
}

/// The signed-in account's capabilities for one connection, read with the
/// native credential. They choose which actions the native views offer;
/// the Server still decides every request. Purged with the connection.
@MainActor
@Observable
final class AccountAccess {
    private(set) var capabilities: Set<String> = []

    @ObservationIgnored private var generation = 0

    func can(_ capability: String) -> Bool { capabilities.contains(capability) }

    /// Reads the capabilities again. A failed read keeps the last answer.
    func refresh(_ session: NativeAuthSession) async {
        let generation = generation
        guard let access = try? await ContentLibrary(session: session).access(),
              generation == self.generation else { return }
        capabilities = Set(access.capabilities)
    }

    func purge() {
        generation += 1
        capabilities = []
    }
}

/// A searchable, paged list of one library type for one connection.
@MainActor
@Observable
final class LibraryListStore<Item: Identifiable & Sendable> where Item.ID == String {
    typealias Fetch = @Sendable (ContentLibrary, String, Int) async throws(LibraryError) -> LibraryPage<Item>

    private(set) var items: [Item] = []
    private(set) var total = 0
    private(set) var hasMore = false
    private(set) var loaded = false
    private(set) var isLoading = false
    private(set) var error: LibraryError?
    private(set) var updatedAt: Date?

    var search = "" {
        didSet { if search != oldValue { Task { await reload() } } }
    }

    @ObservationIgnored private let session: @MainActor () async -> NativeAuthSession?
    @ObservationIgnored private let access: AccountAccess
    @ObservationIgnored private let fetch: Fetch
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var page = 0

    init(session: @escaping @MainActor () async -> NativeAuthSession?, access: AccountAccess, fetch: @escaping Fetch) {
        self.session = session
        self.access = access
        self.fetch = fetch
    }

    /// Reads the first page and the account's capabilities.
    func reload() async {
        generation += 1
        let generation = generation
        isLoading = true
        defer { if generation == self.generation { isLoading = false } }
        guard let session = await session() else {
            if generation == self.generation { error = .unauthenticated }
            return
        }
        Task { [access] in await access.refresh(session) }
        do throws(LibraryError) {
            let first = try await fetch(ContentLibrary(session: session), search, 1)
            guard generation == self.generation else { return }
            items = first.items
            total = first.total
            hasMore = first.hasMore
            page = first.page
            error = nil
            loaded = true
            updatedAt = .now
        } catch {
            if generation == self.generation { self.error = error }
        }
    }

    /// Reads again when the list appears with an answer older than the
    /// operations freshness limit, for example after an edit in Studio.
    func reloadIfStale() async {
        guard let updatedAt, Date.now.timeIntervalSince(updatedAt) <= OperationsStore.freshness else {
            return await reload()
        }
    }

    func loadMore() async {
        guard hasMore, !isLoading, let session = await session() else { return }
        let generation = generation
        isLoading = true
        defer { if generation == self.generation { isLoading = false } }
        do throws(LibraryError) {
            let next = try await fetch(ContentLibrary(session: session), search, page + 1)
            guard generation == self.generation else { return }
            let known = Set(items.map(\.id))
            items += next.items.filter { !known.contains($0.id) }
            total = next.total
            hasMore = next.hasMore
            page = next.page
            error = nil
        } catch {
            if generation == self.generation { self.error = error }
        }
    }

    /// Puts a fresher read of one item in place, for example from its detail.
    func replace(_ item: Item) {
        guard let index = items.firstIndex(where: { $0.id == item.id }) else { return }
        items[index] = item
    }

    func purge() {
        generation += 1
        items = []
        total = 0
        hasMore = false
        loaded = false
        page = 0
        error = nil
        updatedAt = nil
    }
}

extension Playlist: @retroactive Identifiable {}
extension LayoutSummary: @retroactive Identifiable {}
extension Schedule: @retroactive Identifiable {}

/// The library reads of one connection: media, playlists, Layouts, and
/// schedules, with the account's capabilities and Layout preview images.
@MainActor
final class LibraryStores {
    let access = AccountAccess()
    let media: MediaLibraryStore
    let playlists: LibraryListStore<Playlist>
    let layouts: LibraryListStore<LayoutSummary>
    let schedules: LibraryListStore<Schedule>
    let session: @MainActor () async -> NativeAuthSession?

    private let previews = NSCache<NSString, UIImage>()
    private var previewGeneration = 0

    init(session: @escaping @MainActor () async -> NativeAuthSession?) {
        self.session = session
        media = MediaLibraryStore(session: session, access: access)
        playlists = LibraryListStore(session: session, access: access) { library, search, page throws(LibraryError) in
            try await library.playlists(search: search, page: page)
        }
        layouts = LibraryListStore(session: session, access: access) { library, search, page throws(LibraryError) in
            try await library.layouts(search: search, page: page)
        }
        schedules = LibraryListStore(session: session, access: access) { library, search, page throws(LibraryError) in
            try await library.schedules(search: search, page: page)
        }
        previews.countLimit = 100
    }

    func library() async -> ContentLibrary? {
        await session().map { ContentLibrary(session: $0) }
    }

    /// A Layout's preview image, decoded small, keyed by its capture.
    func layoutPreview(id: String, capturedAt: Date) async -> UIImage? {
        let key = "\(id)|\(capturedAt.timeIntervalSince1970)" as NSString
        if let image = previews.object(forKey: key) { return image }
        let generation = previewGeneration
        guard let library = await library(), let data = try? await library.layoutPreview(id: id),
              let image = UIImage(data: data) else { return nil }
        let side: CGFloat = 640
        let scale = min(1, side / max(image.size.width, image.size.height, 1))
        let small = await image.byPreparingThumbnail(ofSize: CGSize(width: image.size.width * scale,
                                                                   height: image.size.height * scale)) ?? image
        guard generation == previewGeneration, !Task.isCancelled else { return nil }
        previews.setObject(small, forKey: key)
        return small
    }

    func cachedLayoutPreview(id: String, capturedAt: Date) -> UIImage? {
        previews.object(forKey: "\(id)|\(capturedAt.timeIntervalSince1970)" as NSString)
    }

    func purge() {
        access.purge()
        media.purge()
        playlists.purge()
        layouts.purge()
        schedules.purge()
        previewGeneration += 1
        previews.removeAllObjects()
    }
}
