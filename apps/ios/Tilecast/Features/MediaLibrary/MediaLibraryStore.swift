import ImageIO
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
    private(set) var error: LibraryError?
    private(set) var folders: [MediaFolder] = []
    let access: AccountAccess

    /// What the library shows. Changing it reads the first page again.
    var query = MediaQuery() {
        didSet { if query != oldValue { Task { await reload() } } }
    }

    /// How often a visible library reads again while an item is processing.
    static let processingInterval: Duration = .seconds(3)
    /// The longest side of a decoded thumbnail, in points.
    static let thumbnailSide: CGFloat = 320
    /// Thumbnail requests in flight at once.
    static let thumbnailConcurrency = 4
    /// How long a visible thumbnail that failed waits before it is read again.
    static let thumbnailRetryInterval: Duration = .seconds(20)

    @ObservationIgnored private let session: @MainActor () async -> NativeAuthSession?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var page = 0
    @ObservationIgnored private let thumbnails = NSCache<NSString, UIImage>()
    @ObservationIgnored private var thumbnailLoads: [String: Task<Thumbnail, Never>] = [:]
    /// Bumped only when the connection's reads are purged. A new query does
    /// not invalidate a thumbnail: the image belongs to the item.
    @ObservationIgnored private var connection = 0
    @ObservationIgnored private let thumbnailSlots = AsyncLimiter(limit: MediaLibraryStore.thumbnailConcurrency)

    init(session: @escaping @MainActor () async -> NativeAuthSession?, access: AccountAccess) {
        self.session = session
        self.access = access
        thumbnails.countLimit = 400
    }

    private func library() async -> MediaLibrary? {
        await session().map { MediaLibrary(session: $0) }
    }

    func can(_ capability: String) -> Bool { access.can(capability) }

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
        guard let session = await session() else {
            if generation == self.generation { error = .unauthenticated }
            return
        }
        let library = MediaLibrary(session: session)
        Task { [access] in await access.refresh(session) }
        do {
            async let first = library.list(query)
            async let folders = try? library.folders()
            let (page, folderList) = try await (first, folders)
            guard generation == self.generation else { return }
            items = page.items
            total = page.total
            hasMore = page.hasMore
            self.page = page.page
            if let folderList { self.folders = folderList }
            error = nil
            loaded = true
        } catch {
            guard generation == self.generation else { return }
            self.error = error as? LibraryError ?? .unavailable
        }
    }

    func loadMore() async {
        guard hasMore, !isLoading, let library = await library() else { return }
        let generation = generation
        isLoading = true
        defer { if generation == self.generation { isLoading = false } }
        do throws(LibraryError) {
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

    func asset(_ id: String) async throws(LibraryError) -> MediaAsset {
        guard let library = await library() else { throw .unauthenticated }
        let asset = try await library.asset(id: id)
        replace(asset)
        return asset
    }

    func rename(_ id: String, name: String, description: String) async throws(LibraryError) -> MediaAsset {
        guard let library = await library() else { throw .unauthenticated }
        let asset = try await library.rename(id: id, name: name, description: description)
        replace(asset)
        return asset
    }

    func archive(_ ids: [String]) async throws(LibraryError) {
        guard let library = await library() else { throw .unauthenticated }
        _ = try await library.archive(ids: ids)
        await reload()
    }

    func restore(_ ids: [String]) async throws(LibraryError) {
        guard let library = await library() else { throw .unauthenticated }
        _ = try await library.restore(ids: ids)
        await reload()
    }

    func retry(_ id: String) async throws(LibraryError) {
        guard let library = await library() else { throw .unauthenticated }
        replace(try await library.retry(id: id))
    }

    private func replace(_ asset: MediaAsset) {
        guard let index = items.firstIndex(where: { $0.id == asset.id }) else { return }
        items[index] = asset
    }

    // MARK: Thumbnails

    /// What a thumbnail read found.
    enum Thumbnail {
        case image(UIImage)
        /// The Server has no thumbnail for the item.
        case none
        /// The account can no longer read the item.
        case forbidden
        /// The read failed; it can be tried again.
        case failed
    }

    private func key(_ asset: MediaAsset) -> NSString {
        "\(asset.id)|\(asset.updatedAt.timeIntervalSince1970)" as NSString
    }

    func cachedThumbnail(_ asset: MediaAsset) -> UIImage? {
        thumbnails.object(forKey: key(asset))
    }

    /// Whether the Server says the item has a thumbnail to read. Nothing is
    /// requested for an item without one.
    static func hasThumbnail(_ asset: MediaAsset) -> Bool {
        asset.thumbnailUrl != nil
    }

    /// The item's thumbnail, downsampled to a small size. Concurrent callers
    /// for one item share one request, and only a few requests run at once.
    /// Images stay in memory.
    func thumbnail(_ asset: MediaAsset) async -> Thumbnail {
        guard Self.hasThumbnail(asset) else { return .none }
        let key = key(asset)
        if let image = thumbnails.object(forKey: key) { return .image(image) }
        if let load = thumbnailLoads[key as String] { return await load.value }
        let connection = connection
        let slots = thumbnailSlots
        let load = Task { [weak self] () -> Thumbnail in
            await slots.acquire()
            defer { slots.release() }
            guard !Task.isCancelled, let library = await self?.library() else { return .failed }
            let data: Data
            do throws(LibraryError) {
                data = try await library.thumbnail(id: asset.id)
            } catch .notFound {
                return .none
            } catch .forbidden, .unauthenticated {
                return .forbidden
            } catch {
                return .failed
            }
            let side = Self.thumbnailSide * 3
            let image = await Task.detached(priority: .utility) { Self.downsample(data, maxPixelSize: side) }.value
            return image.map(Thumbnail.image) ?? .failed
        }
        thumbnailLoads[key as String] = load
        let result = await load.value
        // A purge while the read was in flight drops its answer.
        guard connection == self.connection else { return .failed }
        thumbnailLoads[key as String] = nil
        if case .image(let image) = result { thumbnails.setObject(image, forKey: key) }
        return result
    }

    /// Decodes no more pixels than the thumbnail shows.
    nonisolated static func downsample(_ data: Data, maxPixelSize: CGFloat) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            return nil
        }
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ] as CFDictionary
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options).map { UIImage(cgImage: $0) }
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
        connection += 1
        thumbnails.removeAllObjects()
        thumbnailLoads.values.forEach { $0.cancel() }
        thumbnailLoads = [:]
    }
}

/// Lets a fixed number of tasks run at once; the rest wait in order.
@MainActor
final class AsyncLimiter {
    private let limit: Int
    private var active = 0
    private var waiting: [CheckedContinuation<Void, Never>] = []

    init(limit: Int) { self.limit = limit }

    func acquire() async {
        if active < limit {
            active += 1
            return
        }
        // The releasing task hands its slot to the first waiter.
        await withCheckedContinuation { waiting.append($0) }
    }

    func release() {
        if waiting.isEmpty {
            active -= 1
        } else {
            waiting.removeFirst().resume()
        }
    }
}
