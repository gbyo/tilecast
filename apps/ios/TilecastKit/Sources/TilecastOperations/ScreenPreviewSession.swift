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

    @ObservationIgnored private let service: any OperationsService
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void

    public init(
        screenID: String,
        service: any OperationsService,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.screenID = screenID
        self.service = service
        self.sleep = sleep
    }

    /// Whether the screen's content is protected, so no image is shown.
    public var isProtected: Bool {
        metadata?.protected == true || metadata?.failureStatus?.hasPrefix("sensitive_") == true
    }

    /// Whether the image is older than `freshness` at `now`.
    public func isStale(at now: Date) -> Bool {
        guard let capturedAt else { return true }
        return now.timeIntervalSince(capturedAt) > Self.freshness
    }

    /// Holds the preview session and follows new captures until the
    /// calling task is cancelled, for example when the viewer closes.
    public func run() async {
        await renew(forceCapture: true)
        var sinceRenewal: Duration = .zero
        while !Task.isCancelled {
            await reload()
            do { try await sleep(Self.pollInterval) } catch { return }
            sinceRenewal += Self.pollInterval
            if sinceRenewal >= Self.leaseInterval {
                sinceRenewal = .zero
                await renew(forceCapture: false)
            }
        }
    }

    /// Asks the Player for a new image. The next read shows it.
    public func refresh() async {
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        refreshError = nil
        do {
            try await service.renewPreview(screenID: screenID, forceCapture: true)
        } catch {
            guard !Task.isCancelled else { return }
            refreshError = error
            return
        }
        await reload()
    }

    /// Reads the screen's preview metadata, and the image when a newer one
    /// exists.
    public func reload() async {
        let detail: ScreenDetail
        do {
            detail = try await service.screen(id: screenID)
        } catch {
            guard !Task.isCancelled else { return }
            loadError = error
            return
        }
        guard !Task.isCancelled else { return }
        name = detail.name
        status = detail.status
        metadata = detail.preview
        loadError = nil
        guard let preview = detail.preview, preview.imageAvailable, !isProtected else {
            if imageData != nil { replaceImage(nil, capturedAt: nil) }
            return
        }
        guard imageData == nil || preview.capturedAt != capturedAt else { return }
        await loadImage(capturedAt: preview.capturedAt, retryingExpiredSession: true)
    }

    private func loadImage(capturedAt: Date?, retryingExpiredSession: Bool) async {
        do {
            let image = try await service.previewImage(screenID: screenID, maxWidth: Self.imageWidth)
            guard !Task.isCancelled else { return }
            replaceImage(image.data, capturedAt: capturedAt ?? image.capturedAt)
        } catch .conflict where retryingExpiredSession {
            // The session expired between reads: renew it once and retry.
            await renew(forceCapture: false)
            await loadImage(capturedAt: capturedAt, retryingExpiredSession: false)
        } catch {
            guard !Task.isCancelled else { return }
            loadError = error
        }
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
            guard !Task.isCancelled else { return }
            loadError = error
        }
    }
}
