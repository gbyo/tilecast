import Foundation
import Observation

/// Screenshots for the screen previews that are on screen now: Fleet grid
/// cards, Overview cards, and the Screen detail.
///
/// It follows the live preview contract (docs/live-previews.md) for many
/// screens at once:
/// - A visible preview holds a 60-second lease that is renewed about every
///   30 seconds. The first lease, or a lease that has expired, asks for a
///   fresh capture; an ordinary renewal does not. The Server deduplicates
///   capture requests.
/// - The capture times come from the screen list, which carries each row's
///   preview state. No card reads its screen's detail.
/// - An image is read only for a visible screen whose capture time changed,
///   at grid size. Requests are bounded and never repeated for the same
///   capture.
/// - A screen that leaves the list, becomes protected, or whose image the
///   Server withholds loses its cached image at once. Access errors drop it
///   too. Nothing is written to disk.
/// - Nothing runs while no preview is visible, or while the app is in the
///   background: the caller runs `run()` only while it is active.
///
/// A periodically refreshed screenshot is not live video. Watch Live is a
/// separate Studio presentation.
@MainActor
@Observable
public final class ScreenPreviewCoordinator {
    /// A screenshot in memory, with the capture time the Server reported.
    public struct Thumbnail: Equatable, Sendable {
        public let data: Data
        public let capturedAt: Date?
        /// Changes for every new image, so a view decodes it once.
        public let revision: Int
    }

    /// The renewal interval of a visible preview's lease.
    public static let renewalInterval: TimeInterval = 30
    /// The Server's lease length. A lease older than this has expired, so
    /// the next renewal asks for a capture again.
    public static let leaseLifetime: TimeInterval = 60
    /// How often the screen list is read while previews are visible.
    public static let listInterval: TimeInterval = 10
    /// How soon after a capture request the list is read for its result.
    public static let captureSettle: TimeInterval = 6
    /// How long a failed image read waits before it is tried again.
    public static let retryInterval: TimeInterval = 15
    /// The widest image a card needs.
    public static let cardImageWidth = 480
    /// Concurrent lease renewals or image reads in one pass.
    public static let concurrency = 3
    /// How long an image stays after its last surface leaves. A surface
    /// that leaves and comes back sooner, for example a `List` row that
    /// UIKit reconfigures, keeps its image and reads nothing.
    public static let hiddenGrace: TimeInterval = 10

    /// Images for currently visible screens, by screen ID.
    public private(set) var thumbnails: [String: Thumbnail] = [:]

    @ObservationIgnored private let service: @MainActor () async -> (any OperationsService)?
    @ObservationIgnored private let refreshList: @MainActor () async -> Void
    @ObservationIgnored private let now: @MainActor () -> Date
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private var visible: [String: Int] = [:]
    @ObservationIgnored private var hiddenAt: [String: Date] = [:]
    @ObservationIgnored private var states: [String: ScreenPreview] = [:]
    @ObservationIgnored private var leasedAt: [String: Date] = [:]
    @ObservationIgnored private var failedAt: [String: Date] = [:]
    @ObservationIgnored private var loading: Set<String> = []
    @ObservationIgnored private var nextListRead: Date?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var revisions = 0
    @ObservationIgnored private var stepping = false
    @ObservationIgnored private var runner: UUID?

    public init(
        service: @escaping @MainActor () async -> (any OperationsService)?,
        refreshList: @escaping @MainActor () async -> Void,
        now: @escaping @MainActor () -> Date = { Date() },
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.service = service
        self.refreshList = refreshList
        self.now = now
        self.sleep = sleep
    }

    /// The screens whose previews are visible now.
    public var visibleScreenIDs: Set<String> { Set(visible.keys) }

    /// A preview appeared or left the visible area. Counted, so two surfaces
    /// that show one screen keep its lease until both leave.
    public func setVisible(_ screenID: String, _ isVisible: Bool) {
        if isVisible {
            visible[screenID, default: 0] += 1
            hiddenAt[screenID] = nil
        } else if let count = visible[screenID] {
            if count > 1 {
                visible[screenID] = count - 1
            } else {
                visible[screenID] = nil
                hiddenAt[screenID] = now()
            }
        }
        evictHidden()
    }

    /// Drops the images whose last surface left more than `hiddenGrace` ago.
    func evictHidden() {
        let time = now()
        for (id, at) in hiddenAt where time.timeIntervalSince(at) >= Self.hiddenGrace {
            hiddenAt[id] = nil
            dropThumbnail(id)
        }
    }

    /// The preview state of every screen the account can read, from the
    /// screen list. A screen missing from it loses its image: its access may
    /// have been withdrawn.
    public func update(_ rows: [ScreenRow]) {
        var next: [String: ScreenPreview] = [:]
        for row in rows {
            next[row.id] = row.preview ?? ScreenPreview(status: "unavailable", imageAvailable: false)
        }
        for id in Set(states.keys).union(thumbnails.keys) where next[id] == nil {
            forget(id)
        }
        states = next
        for (id, state) in next { enforce(state, for: id) }
    }

    /// One screen's preview state, from its detail. The detail is newer than
    /// the list, so it wins until the next list read.
    public func update(screenID: String, preview: ScreenPreview?) {
        let state = preview ?? ScreenPreview(status: "unavailable", imageAvailable: false)
        states[screenID] = state
        enforce(state, for: screenID)
    }

    /// The screen is gone or out of reach: forget its image and lease.
    public func forget(_ screenID: String) {
        states[screenID] = nil
        hiddenAt[screenID] = nil
        dropThumbnail(screenID)
        leasedAt[screenID] = nil
        failedAt[screenID] = nil
    }

    /// Removes an image only when there is one. Every write to `thumbnails`
    /// invalidates the views that read it, so a write that changes nothing
    /// would re-render them, and a view whose visibility report follows its
    /// layout would never settle.
    private func dropThumbnail(_ screenID: String) {
        if thumbnails[screenID] != nil { thumbnails[screenID] = nil }
    }

    /// Forgets everything: sign-out, a changed installation, or lost access.
    /// Reads in flight are dropped when they finish.
    public func purge() {
        generation += 1
        visible = [:]
        hiddenAt = [:]
        states = [:]
        thumbnails = [:]
        leasedAt = [:]
        failedAt = [:]
        loading = []
        nextListRead = nil
    }

    /// Keeps the visible previews current until the calling task is
    /// cancelled. Run it only while the app is active. Several surfaces may
    /// run it at once: one loop works and the others wait to take over.
    public func run(tick: Duration = .seconds(1)) async {
        let token = UUID()
        defer { if runner == token { runner = nil } }
        while !Task.isCancelled {
            if runner == nil { runner = token }
            if runner == token { await step() }
            do { try await sleep(tick) } catch { return }
        }
    }

    /// One pass: renew the leases that are due, read the images that are
    /// newer, and read the list when it is due. Does nothing while no
    /// preview is visible.
    func step() async {
        evictHidden()
        guard !stepping, !visible.isEmpty else { return }
        stepping = true
        defer { stepping = false }
        guard let service = await service() else { return }
        let generation = generation
        await renewDueLeases(service, generation: generation)
        guard generation == self.generation, !Task.isCancelled else { return }
        if let due = nextListRead, now() >= due {
            nextListRead = nil
            await refreshList()
        } else if nextListRead == nil {
            nextListRead = now().addingTimeInterval(Self.listInterval)
        }
        guard generation == self.generation, !Task.isCancelled else { return }
        await loadDueImages(service, generation: generation)
    }

    // MARK: Leases

    private func renewDueLeases(_ service: any OperationsService, generation: Int) async {
        let time = now()
        let due = visible.keys.sorted().filter { id in
            guard let state = states[id], state.captureAvailable != false else { return false }
            guard let leased = leasedAt[id] else { return true }
            return time.timeIntervalSince(leased) >= Self.renewalInterval
        }.prefix(Self.concurrency)
        guard !due.isEmpty else { return }
        let requests = due.map { id in
            (id, leasedAt[id].map { time.timeIntervalSince($0) >= Self.leaseLifetime } ?? true)
        }
        // Mark them first, so a failure waits for the next renewal instead
        // of repeating every pass.
        for (id, _) in requests { leasedAt[id] = time }
        let results = await withTaskGroup(of: (String, OperationsError?).self) { group in
            for (id, force) in requests {
                group.addTask {
                    do throws(OperationsError) {
                        try await service.renewPreview(screenID: id, forceCapture: force)
                        return (id, nil)
                    } catch {
                        return (id, error)
                    }
                }
            }
            var results: [(String, OperationsError?)] = []
            for await result in group { results.append(result) }
            return results
        }
        guard generation == self.generation else { return }
        for case (let id, let error?) in results where Self.isAccessDenied(error) {
            forget(id)
        }
        if requests.contains(where: \.1) {
            // A capture takes a few seconds: read the list soon after.
            let settle = time.addingTimeInterval(Self.captureSettle)
            nextListRead = min(nextListRead ?? settle, settle)
        }
    }

    // MARK: Images

    private func loadDueImages(_ service: any OperationsService, generation: Int) async {
        let time = now()
        let due = visible.keys.sorted().filter { id in
            guard !loading.contains(id), let state = states[id], state.imageAvailable, !state.isProtected else { return false }
            if let failed = failedAt[id], time.timeIntervalSince(failed) < Self.retryInterval { return false }
            guard let current = thumbnails[id] else { return true }
            return current.capturedAt != state.capturedAt
        }.prefix(max(0, Self.concurrency - loading.count))
        guard !due.isEmpty else { return }
        let requests = due.map { ($0, states[$0]?.capturedAt) }
        for (id, _) in requests { loading.insert(id) }
        let results = await withTaskGroup(of: (String, Date?, Result<PreviewImage, OperationsError>).self) { group in
            for (id, capturedAt) in requests {
                group.addTask {
                    (id, capturedAt, await Self.readImage(service, screenID: id))
                }
            }
            var results: [(String, Date?, Result<PreviewImage, OperationsError>)] = []
            for await result in group { results.append(result) }
            return results
        }
        for (id, _) in requests { loading.remove(id) }
        guard generation == self.generation else { return }
        for (id, capturedAt, result) in results {
            switch result {
            case .success(let image):
                // The state may have changed while the image was read: a
                // protected or withheld image is never stored.
                guard visible[id] != nil, let state = states[id], state.imageAvailable, !state.isProtected,
                      state.capturedAt == capturedAt else { continue }
                revisions += 1
                thumbnails[id] = Thumbnail(data: image.data, capturedAt: capturedAt, revision: revisions)
                failedAt[id] = nil
            case .failure(let error) where Self.isAccessDenied(error):
                forget(id)
            case .failure:
                failedAt[id] = time
            }
        }
    }

    /// Reads one image. An expired session is renewed once and read again.
    private nonisolated static func readImage(_ service: any OperationsService, screenID: String) async -> Result<PreviewImage, OperationsError> {
        do throws(OperationsError) {
            return .success(try await service.previewImage(screenID: screenID, maxWidth: cardImageWidth))
        } catch .conflict {
            do throws(OperationsError) {
                try await service.renewPreview(screenID: screenID, forceCapture: false)
                return .success(try await service.previewImage(screenID: screenID, maxWidth: cardImageWidth))
            } catch {
                return .failure(error)
            }
        } catch {
            return .failure(error)
        }
    }

    // MARK: Rules

    /// Drops an image the Server no longer serves: protected content, an
    /// unknown or sensitive failure, or no image at all. Fails closed.
    private func enforce(_ state: ScreenPreview, for id: String) {
        if !state.imageAvailable || state.isProtected { dropThumbnail(id) }
    }

    private nonisolated static func isAccessDenied(_ error: OperationsError) -> Bool {
        error == .unauthenticated || error == .forbidden || error == .notFound
    }
}
