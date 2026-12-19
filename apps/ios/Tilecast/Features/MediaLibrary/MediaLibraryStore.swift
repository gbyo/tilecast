import SwiftUI
import TilecastCore

/// The media library of one verified connection: the items of the current
/// query, the folders, the account's capabilities, and small thumbnails.
///
/// It belongs to the connection's `OperationsStore` and is purged with it:
/// on sign-out, a lost credential, or a changed installation. Nothing is
/// written to disk. The Server filters every list by the account's content
/// access; the capabilities only choose which actions to offer.
@MainActor
@Observable
final class MediaLibraryStore {
    private(set) var items: [MediaAsset] = []
    private(set) var total = 0
    private(set) var hasMore = false
    private(set) var loaded = false
    private(set) var isLoading = false
    private(set) var error: MediaLibraryError?
    private(set) var folders: [MediaFolder] = []
    private(set) var capabilities: Set<String> = []

    /// What the library shows. Changing it reads the first page again.
    var query = MediaQuery() {
        didSet { if query != oldValue { Task { await reload() } } }
    }

    /// How often a visible library reads again while an item is processing.
    static let processingInterval: Duration = .seconds(3)
    /// The longest side of a decoded thumbnail, in points.
    static let thumbnailSide: CGFloat = 320

    @ObservationIgnored private let session: @MainActor () async -> NativeAuthSession?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var page = 0
    @ObservationIgnored private let thumbnails = NSCache<NSString, UIImage>()
    @ObservationIgnored private var thumbnailLoads: [String: Task<UIImage?, Never>] = [:]

    init(session: @escaping @MainActor () async -> NativeAuthSession?) {
        self.session = session
        thumbnails.countLimit = 400
    }

    private func library() async -> MediaLibrary? {
        await session().map { MediaLibrary(session: $0) }
    }

    func can(_ capability: String) -> Bool { capabilities.contains(capability) }

    /// Whether the account may rename or archive this kind of item. Media and
    /// Widgets have their own capabilities, as on the Server routes.
    func canEdit(_ asset: MediaAsset) -> Bool {
        asset._type == .widget ? can("widget.edit") : can("media.edit")
    }

    func canArchive(_ asset: MediaAsset) -> Bool {
        asset._type == .widget ? can("widget.delete") : can("media.archive")
    }

    /// Reads the first page, the folders, and the account's capabilities.
    func reload() async {
        generation += 1
        let generation = generation
        isLoading = true
        defer { if generation == self.generation { isLoading = false } }
        guard let library = await library() else {
            if generation == self.generation { error = .unauthenticated }
            return
        }
        do {
            async let first = library.list(query)
            async let folders = try? library.folders()
            async let access = try? library.access()
            let (page, folderList, accessValue) = try await (first, folders, access)
            guard generation == self.generation else { return }
            items = page.items
            total = page.total
            hasMore = page.hasMore
            self.page = page.page
            if let folderList { self.folders = folderList }
            if let accessValue { capabilities = Set(accessValue.capabilities) }
            error = nil
            loaded = true
        } catch {
            guard generation == self.generation else { return }
            self.error = error as? MediaLibraryError ?? .unavailable
        }
    }

    func loadMore() async {
        guard hasMore, !isLoading, let library = await library() else { return }
        let generation = generation
        isLoading = true
        defer { if generation == self.generation { isLoading = false } }
        do throws(MediaLibraryError) {
            let next = try await library.list(query, page: page + 1)
            guard generation == self.generation else { return }
            let known = Set(items.map(\.id))
            items += next.items.filter { !known.contains($0.id) }
            total = next.total
            hasMore = next.hasMore
            page = next.page
        } catch {
            guard generation == self.generation else { return }
            self.error = error
        }
    }

    /// Reads the loaded pages again while any item is still processing, so
    /// its status and thumbnail appear. Call from the library's `.task`.
    func followProcessing() async {
        if !loaded { await reload() }
        while !Task.isCancelled {
            try? await Task.sleep(for: Self.processingInterval)
            guard !Task.isCancelled, items.contains(where: \.isProcessing) else { continue }
            await refreshLoaded()
        }
    }

    /// Reads every loaded page again in one request, keeping the scroll
    /// position: the page size grows to cover what is on screen.
    private func refreshLoaded() async {
        guard let library = await library() else { return }
        let generation = generation
        var refreshed: [MediaAsset] = []
        for number in 1...max(page, 1) {
            guard let next = try? await library.list(query, page: number) else { return }
            refreshed += next.items
            if !next.hasMore { break }
        }
        guard generation == self.generation else { return }
        let changed = Dictionary(refreshed.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        items = items.compactMap { changed[$0.id] }
        for asset in items where asset.processingStatus == .ready { thumbnails.removeObject(forKey: key(asset)) }
    }

    func asset(_ id: String) async throws(MediaLibraryError) -> MediaAsset {
        guard let library = await library() else { throw .unauthenticated }
        let asset = try await library.asset(id: id)
        replace(asset)
        return asset
    }

    func rename(_ id: String, name: String, description: String) async throws(MediaLibraryError) -> MediaAsset {
        guard let library = await library() else { throw .unauthenticated }
        let asset = try await library.rename(id: id, name: name, description: description)
        replace(asset)
        return asset
    }

    func archive(_ ids: [String]) async throws(MediaLibraryError) {
        guard let library = await library() else { throw .unauthenticated }
        _ = try await library.archive(ids: ids)
        await reload()
    }

    func restore(_ ids: [String]) async throws(MediaLibraryError) {
        guard let library = await library() else { throw .unauthenticated }
        _ = try await library.restore(ids: ids)
        await reload()
    }

    func retry(_ id: String) async throws(MediaLibraryError) {
        guard let library = await library() else { throw .unauthenticated }
        replace(try await library.retry(id: id))
    }

    private func replace(_ asset: MediaAsset) {
        guard let index = items.firstIndex(where: { $0.id == asset.id }) else { return }
        items[index] = asset
    }

    // MARK: Thumbnails

    private func key(_ asset: MediaAsset) -> NSString {
        "\(asset.id)|\(asset.updatedAt.timeIntervalSince1970)" as NSString
    }

    func cachedThumbnail(_ asset: MediaAsset) -> UIImage? {
        thumbnails.object(forKey: key(asset))
    }

    /// The item's thumbnail, decoded at a small size. Concurrent callers for
    /// one item share one request. Nil when the item has none yet.
    func thumbnail(_ asset: MediaAsset) async -> UIImage? {
        let key = key(asset)
        if let image = thumbnails.object(forKey: key) { return image }
        if let load = thumbnailLoads[key as String] { return await load.value }
        let generation = generation
        let load = Task { [weak self] () -> UIImage? in
            guard let self, let library = await library(),
                  let data = try? await library.thumbnail(id: asset.id),
                  let image = UIImage(data: data) else { return nil }
            let side = Self.thumbnailSide * 2
            let scale = min(1, side / max(image.size.width, image.size.height, 1))
            return await image.byPreparingThumbnail(ofSize: CGSize(width: image.size.width * scale,
                                                                   height: image.size.height * scale)) ?? image
        }
        thumbnailLoads[key as String] = load
        let image = await load.value
        thumbnailLoads[key as String] = nil
        if let image, generation == self.generation { thumbnails.setObject(image, forKey: key) }
        return image
    }

    /// Forgets everything this connection read.
    func purge() {
        generation += 1
        items = []
        total = 0
        hasMore = false
        loaded = false
        page = 0
        error = nil
        folders = []
        capabilities = []
        thumbnails.removeAllObjects()
        thumbnailLoads.values.forEach { $0.cancel() }
        thumbnailLoads = [:]
    }
}

extension MediaLibraryError {
    /// What the person can do about the failure.
    var message: LocalizedStringResource {
        switch self {
        case .unauthenticated: "Sign in again to continue."
        case .forbidden: "Your account can't do this."
        case .notFound: "This is no longer available."
        case .inUse: "A playlist or Layout still uses this item. Remove it there first."
        case .invalid: "The Server refused this request."
        case .unavailable: "The Server can't be reached."
        case .unexpectedResponse: "The Server sent an answer this app doesn't understand."
        }
    }
}
