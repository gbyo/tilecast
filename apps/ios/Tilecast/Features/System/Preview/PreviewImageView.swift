import SwiftUI
import UIKit
import VisionKit

/// A screen's preview image with zoom, pan, and Live Text.
///
/// Text is recognized on demand, only while `liveText` is on, and only on
/// the device. Starting with a new image or turning Live Text off cancels
/// recognition that is still running. The interaction offers text
/// selection alone: recognized links, data, and QR codes are never acted
/// on, and nothing recognized is stored or sent anywhere.
struct PreviewImageView: UIViewRepresentable {
    let image: UIImage
    /// Changes whenever the image does.
    let revision: Int
    let liveText: Bool
    let accessibilityLabel: String
    /// Recognition finished: whether it found text.
    var onAnalysis: (Bool?) -> Void = { _ in }

    static var isLiveTextSupported: Bool { ImageAnalyzer.isSupported }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIScrollView {
        let scrollView = LayoutScrollView()
        scrollView.onLayout = { [weak coordinator = context.coordinator] view in
            coordinator?.layout(in: view, resetZoom: false)
        }
        scrollView.minimumZoomScale = 1
        scrollView.maximumZoomScale = 6
        scrollView.bouncesZoom = true
        scrollView.showsHorizontalScrollIndicator = false
        scrollView.showsVerticalScrollIndicator = false
        scrollView.delegate = context.coordinator
        scrollView.contentInsetAdjustmentBehavior = .never

        let imageView = context.coordinator.imageView
        imageView.contentMode = .scaleAspectFit
        imageView.isUserInteractionEnabled = true
        imageView.isAccessibilityElement = true
        imageView.accessibilityTraits = .image
        scrollView.addSubview(imageView)

        let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.toggleZoom(_:)))
        doubleTap.numberOfTapsRequired = 2
        scrollView.addGestureRecognizer(doubleTap)
        context.coordinator.scrollView = scrollView

        if Self.isLiveTextSupported {
            let interaction = ImageAnalysisInteraction()
            interaction.preferredInteractionTypes = []
            interaction.allowLongPressForDataDetectorsInTextMode = false
            // No Live Text button or quick actions: the viewer's toolbar
            // turns Live Text on, and nothing recognized is acted on.
            interaction.isSupplementaryInterfaceHidden = true
            interaction.delegate = context.coordinator
            imageView.addInteraction(interaction)
            context.coordinator.interaction = interaction
        }
        return scrollView
    }

    func updateUIView(_ scrollView: UIScrollView, context: Context) {
        let coordinator = context.coordinator
        coordinator.onAnalysis = onAnalysis
        coordinator.imageView.accessibilityLabel = accessibilityLabel
        if coordinator.revision != revision {
            coordinator.revision = revision
            coordinator.imageView.image = image
            coordinator.resetAnalysis()
            coordinator.layout(in: scrollView, resetZoom: true)
        } else {
            coordinator.layout(in: scrollView, resetZoom: false)
        }
        coordinator.setLiveText(liveText, image: image)
    }

    static func dismantleUIView(_ scrollView: UIScrollView, coordinator: Coordinator) {
        coordinator.resetAnalysis()
    }

    private final class LayoutScrollView: UIScrollView {
        var onLayout: ((UIScrollView) -> Void)?

        override func layoutSubviews() {
            super.layoutSubviews()
            onLayout?(self)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UIScrollViewDelegate, ImageAnalysisInteractionDelegate {
        let imageView = UIImageView()
        weak var scrollView: UIScrollView?
        var interaction: ImageAnalysisInteraction?
        var revision = -1
        var onAnalysis: (Bool?) -> Void = { _ in }
        private var liveText = false
        private var analysis: Task<Void, Never>?
        private var analyzedRevision: Int?
        private lazy var analyzer = ImageAnalyzer()
        private var lastBounds: CGSize = .zero

        func layout(in scrollView: UIScrollView, resetZoom: Bool) {
            let bounds = scrollView.bounds.size
            guard bounds.width > 0, bounds.height > 0 else { return }
            guard resetZoom || bounds != lastBounds else { return }
            lastBounds = bounds
            scrollView.setZoomScale(1, animated: false)
            imageView.frame = CGRect(origin: .zero, size: bounds)
            scrollView.contentSize = bounds
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

        @objc func toggleZoom(_ gesture: UITapGestureRecognizer) {
            guard let scrollView else { return }
            let animated = !UIAccessibility.isReduceMotionEnabled
            if scrollView.zoomScale > 1 {
                scrollView.setZoomScale(1, animated: animated)
            } else {
                let point = gesture.location(in: imageView)
                let size = CGSize(width: scrollView.bounds.width / 3, height: scrollView.bounds.height / 3)
                scrollView.zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: animated)
            }
        }

        func setLiveText(_ enabled: Bool, image: UIImage) {
            guard let interaction else { return }
            liveText = enabled
            interaction.preferredInteractionTypes = enabled ? [.textSelection] : []
            guard enabled else {
                analysis?.cancel()
                analysis = nil
                return
            }
            guard analyzedRevision != revision, analysis == nil else { return }
            let revision = revision
            analysis = Task { [weak self, analyzer] in
                let configuration = ImageAnalyzer.Configuration([.text])
                let result = try? await analyzer.analyze(image, configuration: configuration)
                guard let self, !Task.isCancelled, self.revision == revision, self.liveText else { return }
                self.analysis = nil
                self.analyzedRevision = revision
                interaction.analysis = result
                interaction.preferredInteractionTypes = [.textSelection]
                self.onAnalysis(result.map { $0.hasResults(for: .text) })
            }
        }

        /// Forgets the analysis of the previous image.
        func resetAnalysis() {
            analysis?.cancel()
            analysis = nil
            analyzedRevision = nil
            interaction?.analysis = nil
            interaction?.selectableItemsHighlighted = false
        }

        nonisolated func interaction(_ interaction: ImageAnalysisInteraction, shouldBeginAt point: CGPoint, for interactionType: ImageAnalysisInteraction.InteractionTypes) -> Bool {
            // Only text selection, never data detectors or codes.
            interactionType == .textSelection
        }
    }
}
