import CoreGraphics
import Foundation

/// The document Studio laid out for a full-page capture, in CSS pixels.
public struct CaptureLayout: Equatable, Sendable {
    /// The tallest document a capture may have: the largest PDF page that
    /// readers display reliably. Studio refuses a taller page rather than
    /// send a cut-off one.
    public static let maximumLength: Double = 14_400

    public var width: Double
    public var height: Double
    /// The part of the document that was on screen, from its top left.
    public var visibleRect: CGRect
}

/// Why Studio did not lay its page out for a capture.
public enum CaptureRefusal: String, Equatable, Sendable {
    /// The page does not offer a full-page capture. A reason this app does
    /// not know also reads as this.
    case unsupported
    case notReady = "not-ready"
    case tooLarge = "too-large"
    case busy
}

/// Studio's answer to `capture/prepare`.
public enum CapturePreparation: Equatable, Sendable {
    case ready(captureID: String, layout: CaptureLayout)
    case refused(captureID: String, reason: CaptureRefusal)

    var captureID: String {
        switch self {
        case .ready(let id, _), .refused(let id, _): id
        }
    }
}

/// A full-page screenshot of the main Studio page, as the screenshot
/// service takes it: one PDF, and where in it the screen was.
public struct FullPageDocument: Equatable, Sendable {
    public var pdf: Data
    public var pageIndex: Int
    /// The part of page `pageIndex` that was on screen, in PDF coordinates
    /// with the origin at the bottom left.
    public var visibleRect: CGRect
}

/// Full-page screenshots of the one main Studio page.
///
/// Studio decides which pages offer one and lays the page out as a single
/// document; the app draws that document with WebKit's own PDF export of
/// the existing page. No second WebView, no injected script, and no page
/// content crosses the bridge. A capture that Studio refuses, that times
/// out, that a navigation overtakes, or whose PDF does not cover the whole
/// document returns nil, so the system offers no full-page option rather
/// than an incomplete one.
@MainActor
public final class FullPageCapture {
    /// The largest PDF this app hands to the screenshot service.
    static let maximumPDFBytes = 48 * 1024 * 1024

    private weak var bridge: StudioBridge?
    private let exportPDF: @MainActor () async throws -> Data
    private let prepareTimeout: Duration
    private var waiting: (id: String, continuation: CheckedContinuation<CapturePreparation?, Never>)?
    private var timeout: Task<Void, Never>?
    private var activeCaptureID: String?
    private var invalidated = false
    public private(set) var isCapturing = false

    init(
        bridge: StudioBridge,
        prepareTimeout: Duration = .seconds(3),
        exportPDF: @escaping @MainActor () async throws -> Data
    ) {
        self.bridge = bridge
        self.prepareTimeout = prepareTimeout
        self.exportPDF = exportPDF
        bridge.onCapturePrepared = { [weak self] in self?.prepared($0) ?? false }
    }

    /// Whether the page can offer a full-page capture now.
    public var isAvailable: Bool {
        !isCapturing && bridge?.canCaptureFullPage == true
    }

    /// Takes one full-page capture, or returns nil. Cancelling the calling
    /// task ends the capture and restores Studio's layout.
    public func capture() async -> FullPageDocument? {
        guard isAvailable, let bridge else { return nil }
        isCapturing = true
        defer {
            isCapturing = false
            activeCaptureID = nil
        }
        let captureID = "cap-" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        activeCaptureID = captureID
        invalidated = false
        let generation = bridge.documentGeneration
        let route = bridge.routeGeneration

        let preparation = await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                waiting = (captureID, continuation)
                timeout = Task { [weak self, prepareTimeout] in
                    if await !bridge.sendCapturePrepare(captureID: captureID) {
                        self?.resolve(captureID, with: nil)
                        return
                    }
                    try? await Task.sleep(for: prepareTimeout)
                    self?.resolve(captureID, with: nil)
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.resolve(captureID, with: nil) }
        }

        guard case .ready(_, let layout)? = preparation, !Task.isCancelled,
              !invalidated, bridge.documentGeneration == generation, bridge.routeGeneration == route else {
            await bridge.sendCaptureEnd(captureID: captureID)
            return nil
        }
        let data = try? await exportPDF()
        // Studio restores its layout whether or not the export worked.
        await bridge.sendCaptureEnd(captureID: captureID)
        guard let data, data.count <= Self.maximumPDFBytes, !Task.isCancelled,
              !invalidated, bridge.documentGeneration == generation, bridge.routeGeneration == route else { return nil }
        return FullPagePDF.document(data, layout: layout)
    }

    /// Studio answered. Returns whether a capture was waiting for it.
    func prepared(_ preparation: CapturePreparation) -> Bool {
        if waiting?.id == preparation.captureID {
            resolve(preparation.captureID, with: preparation)
            return true
        }
        // Studio may withdraw an already prepared layout on navigation.
        if activeCaptureID == preparation.captureID, case .refused = preparation {
            invalidated = true
            return true
        }
        return false
    }

    private func resolve(_ captureID: String, with preparation: CapturePreparation?) {
        guard let waiting, waiting.id == captureID else { return }
        self.waiting = nil
        timeout?.cancel()
        timeout = nil
        waiting.continuation.resume(returning: preparation)
    }
}

/// Finds where a capture's visible rect lies in the PDF WebKit made.
enum FullPagePDF {
    /// How far the PDF's height may differ from the document's before the
    /// PDF counts as incomplete.
    static let tolerance = 0.02

    static func document(_ data: Data, layout: CaptureLayout) -> FullPageDocument? {
        guard let provider = CGDataProvider(data: data as CFData),
              let pdf = CGPDFDocument(provider), pdf.numberOfPages > 0 else { return nil }
        let boxes = (1...pdf.numberOfPages).compactMap { pdf.page(at: $0)?.getBoxRect(.cropBox) }
        guard boxes.count == pdf.numberOfPages, let first = boxes.first, first.width > 0 else { return nil }
        // WebKit draws one CSS pixel per point, but a scale keeps this
        // honest if that changes.
        let scale = first.width / layout.width
        let expected = layout.height * scale
        let total = boxes.reduce(0) { $0 + $1.height }
        guard abs(total - expected) <= max(2, expected * tolerance) else { return nil }

        let visible = layout.visibleRect
        var top = visible.minY * scale
        for (index, box) in boxes.enumerated() {
            if top < box.height || index == boxes.count - 1 {
                let height = min(visible.height * scale, box.height - min(top, box.height))
                let rect = CGRect(
                    x: box.minX + visible.minX * scale,
                    y: box.minY + max(0, box.height - top - height),
                    width: visible.width * scale,
                    height: max(0, height)
                )
                return FullPageDocument(pdf: data, pageIndex: index, visibleRect: rect)
            }
            top -= box.height
        }
        return nil
    }
}

extension StudioHost {
    /// A full-page screenshot of the main Studio page, or nil when the
    /// screen does not show that page: it is loading, signed out, or a
    /// presentation covers it. Studio decides whether the page offers one.
    public func captureFullPage() async -> FullPageDocument? {
        guard let page, findSurface == .main else { return nil }
        return await page.fullPageCapture.capture()
    }
}
