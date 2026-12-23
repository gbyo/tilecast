import SwiftUI
import TilecastCore
import UIKit

/// The screenshot editor's Full Page option for the Studio pages that offer
/// one: Fleet, a Screen, Activity, Diagnostics, and Player updates.
///
/// The system asks the scene's screenshot service for a PDF after the
/// person takes a screenshot. Studio lays the page out as one document and
/// WebKit draws it from the existing page, so the PDF is the page itself,
/// with selectable text. Any other page, a page under a presentation, or a
/// capture that fails answers nil, and the editor offers only the screen.
struct FullPageScreenshots: ViewModifier {
    @Environment(StudioHost.self) private var host

    func body(content: Content) -> some View {
        content.background(ScreenshotServiceInstaller(host: host).accessibilityHidden(true))
    }
}

/// Sets the scene's screenshot service delegate once the view is in a
/// window. The service holds its delegate weakly; SwiftUI keeps the
/// coordinator alive for as long as the view.
private struct ScreenshotServiceInstaller: UIViewRepresentable {
    let host: StudioHost

    func makeCoordinator() -> FullPageScreenshotProvider {
        FullPageScreenshotProvider(host: host)
    }

    func makeUIView(context: Context) -> SceneProbe {
        let view = SceneProbe()
        view.provider = context.coordinator
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: SceneProbe, context: Context) {
        context.coordinator.host = host
    }

    final class SceneProbe: UIView {
        weak var provider: FullPageScreenshotProvider?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let provider, let service = window?.windowScene?.screenshotService else { return }
            service.delegate = provider
        }
    }
}

@MainActor
final class FullPageScreenshotProvider: NSObject, UIScreenshotServiceDelegate {
    var host: StudioHost
    private var capture: Task<Void, Never>?
    private let captureDocument: @MainActor (StudioHost) async -> FullPageDocument?

    init(
        host: StudioHost,
        captureDocument: @escaping @MainActor (StudioHost) async -> FullPageDocument? = { await $0.captureFullPage() }
    ) {
        self.host = host
        self.captureDocument = captureDocument
    }

    func screenshotService(
        _ screenshotService: UIScreenshotService,
        generatePDFRepresentationWithCompletion completionHandler: @escaping (Data?, Int, CGRect) -> Void
    ) {
        generatePDF(in: screenshotService.windowScene, completionHandler: completionHandler)
    }

    // Keep the scene-based entry point independent of the system screenshot
    // editor so the app-hosted tests can exercise it on a simulator.
    func generatePDF(
        in scene: UIWindowScene?,
        completionHandler: @escaping (Data?, Int, CGRect) -> Void
    ) {
        // A new screenshot supersedes one still being drawn.
        capture?.cancel()
        // A sheet, alert, Quick Look, or the preview viewer covers the page:
        // a full page of what is underneath would not be what the person
        // took a screenshot of, so only the screen is offered.
        if scene?.windows.contains(where: { $0.isKeyWindow && $0.rootViewController?.presentedViewController != nil }) == true {
            completionHandler(nil, 0, .zero)
            return
        }
        let host = host
        let captureDocument = captureDocument
        capture = Task {
            let document = await captureDocument(host)
            completionHandler(document?.pdf, document?.pageIndex ?? 0, document?.visibleRect ?? .zero)
        }
    }
}
