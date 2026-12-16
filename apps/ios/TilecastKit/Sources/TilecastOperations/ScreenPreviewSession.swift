import Foundation
import Observation

/// The latest still image of one screen, for the phone and iPad viewer.
///
/// It follows the same lease policy as Studio's preview cards: the first
/// renewal asks for a fresh capture, later renewals only keep the session
/// alive, and the Server owns capture deduplication. It reads the screen's
/// preview metadata through the shared operations service and loads an
/// image only when a newer capture exists. Images stay in memory: nothing
/// is written to disk, and a screen whose content is protected shows none.
/// The Watch keeps its own smaller viewer.
@MainActor
@Observable
public final class ScreenPreviewSession {
    /// How old a capture may be before the viewer calls it out of date.
    public static let freshness: TimeInterval = 45
    /// The widest preview the Server makes.
    public static let imageWidth = 960

    static let leaseInterval: Duration = .seconds(30)
    static let pollInterval: Duration = .seconds(5)

    public let screenID: String
    public private(set) var name: String?
    public private(set) var status: String?
    public private(set) var metadata: ScreenPreview?
    public private(set) var imageData: Data?
    public private(set) var capturedAt: Date?
    /// Changes whenever the image changes, so work on an older image, such
    /// as text recognition, can be cancelled.
    public private(set) var imageRevision = 0
    public private(set) var loadError: OperationsError?
    public private(set) var isRefreshing = false
    public private(set) var refreshError: OperationsError?
    /// The Studio presentations the Server offers for the screen, such as
    /// Watch Live, from the last detail read.
    public private(set) var presentations: [ResourcePresentation] = []

    @ObservationIgnored private let service: any OperationsService
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private var readGeneration = 0
    @ObservationIgnored private var closed = false
    @ObservationIgnored private let leaseSleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private let imageWidth: Int
    /// Polls since the last full detail read. The detail carries the name,
    /// status, and presentations; the polls between read only the preview.
    @ObservationIgnored private var pollsSinceDetail = 0
    /// How many polls read only the preview before the detail is read again.
    static let detailEvery = 6

    public init(
        screenID: String,
        service: any OperationsService,
        imageWidth: Int = ScreenPreviewSession.imageWidth,
        leaseSleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.screenID = screenID
        self.service = service
        self.imageWidth = imageWidth
        self.sleep = sleep
        self.leaseSleep = leaseSleep
    }

    /// Whether the screen's content is protected, so no image is shown.
    public var isProtected: Bool {
        metadata?.isProtected == true
    }

    /// The presentation with this id, when the Server offers it.
    public func presentation(_ id: String) -> ResourcePresentation? {
        presentations.first { $0.id == id }
    }

    /// Whether the image is older than `freshness` at `now`.
    public func isStale(at now: Date) -> Bool {
        guard let capturedAt else { return true }
        return now.timeIntervalSince(capturedAt) > Self.freshness
    }

    /// Holds the preview session and follows new captures until the
    /// calling task is cancelled, for example when the viewer closes.
    public func run() async {
        guard !closed else { return }
        // Renewal runs independently of metadata and image downloads, which
        // may take longer than a poll interval.
        await renew(forceCapture: true)
        let lease = Task {
            while !Task.isCancelled && !closed {
                do { try await leaseSleep(Self.leaseInterval) } catch { return }
                guard !Task.isCancelled, !closed else { return }
                await renew(forceCapture: false)
            }
        }
        defer { lease.cancel() }
        while !Task.isCancelled && !closed {
            await reload()
            do { try await sleep(Self.pollInterval) } catch { return }
        }
    }

    /// Asks the Player for a new image. The next read shows it.
    public func refresh() async {
        guard !closed, !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        refreshError = nil
        do {
            try await service.renewPreview(screenID: screenID, forceCapture: true)
        } catch {
            guard !Task.isCancelled, !closed else { return }
            refreshError = error
            if isAccessDenied(error) { close() }
            return
        }
        await reload()
    }

    /// Reads the screen's preview metadata, and the image when a newer one
    /// exists. The first read, and every `detailEvery` read after it, reads
    /// the whole screen detail; the others read only the preview metadata.
    public func reload() async {
        guard !closed, !Task.isCancelled else { return }
        readGeneration += 1
        let generation = readGeneration
        let readsDetail = name == nil || pollsSinceDetail >= Self.detailEvery
        let preview: ScreenPreview?
        do {
            if readsDetail {
                let detail = try await service.screen(id: screenID)
                guard isCurrent(generation) else { return }
                name = detail.name
                status = detail.status
                presentations = detail.presentations ?? []
                preview = detail.preview
                pollsSinceDetail = 0
            } else {
                let state = try await service.previewState(screenID: screenID)
                guard isCurrent(generation) else { return }
                // The poll has no capture availability; keep the detail's.
                var merged = state
                merged.captureAvailable = metadata?.captureAvailable
                merged.captureReason = metadata?.captureReason
                preview = merged
                pollsSinceDetail += 1
            }
        } catch {
            guard isCurrent(generation) else { return }
            loadError = error
            if isAccessDenied(error) { close() }
            return
        }
        metadata = preview
        loadError = nil
        guard let preview, preview.imageAvailable, !isProtected else {
            if imageData != nil { replaceImage(nil, capturedAt: nil) }
            return
        }
        guard imageData == nil || preview.capturedAt != capturedAt else { return }
        await loadImage(capturedAt: preview.capturedAt, retryingExpiredSession: true, generation: generation)
    }

    private func loadImage(capturedAt: Date?, retryingExpiredSession: Bool, generation: Int) async {
        guard isCurrent(generation), !isProtected else { return }
        do {
            let image = try await service.previewImage(screenID: screenID, maxWidth: imageWidth)
            guard isCurrent(generation), !isProtected else { return }
            replaceImage(image.data, capturedAt: capturedAt ?? image.capturedAt)
        } catch .conflict where retryingExpiredSession {
            // The session expired between reads: renew it once and retry.
            guard isCurrent(generation), !isProtected else { return }
            await renew(forceCapture: false)
            await loadImage(capturedAt: capturedAt, retryingExpiredSession: false, generation: generation)
        } catch {
            guard isCurrent(generation) else { return }
            loadError = error
            if isAccessDenied(error) { close() }
        }
    }

    /// Ends the session and invalidates every in-flight read.
    public func close() {
        closed = true
        readGeneration += 1
        metadata = nil
        presentations = []
        replaceImage(nil, capturedAt: nil)
    }

    private func isCurrent(_ generation: Int) -> Bool {
        !closed && !Task.isCancelled && generation == readGeneration
    }

    private func isAccessDenied(_ error: OperationsError) -> Bool {
        error == .unauthenticated || error == .forbidden || error == .notFound
    }

    private func replaceImage(_ data: Data?, capturedAt: Date?) {
        imageData = data
        self.capturedAt = capturedAt
        imageRevision += 1
    }

    private func renew(forceCapture: Bool) async {
        do {
            try await service.renewPreview(screenID: screenID, forceCapture: forceCapture)
        } catch {
            guard !Task.isCancelled, !closed else { return }
            loadError = error
            if isAccessDenied(error) { close() }
        }
    }
}
