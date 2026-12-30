import SwiftUI
import UIKit
import WebKit

/// Tells Studio's web view how much of its bottom edge the tab bar covers.
///
/// The bottom safe area alone is not enough. On an iPhone in landscape, WebKit
/// adds it to the scroll inset but not to the page's viewport, so an element
/// that Studio fixes to the bottom of the page sits under the tab bar.
/// `WKWebView.obscuredContentInsets` covers both orientations. SwiftUI's
/// `WebView` has no modifier for it, so this adapter, placed behind that view,
/// finds the UIKit web view next to it.
struct ObscuredWebViewInset: UIViewRepresentable {
    var bottom: CGFloat

    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {
        view.bottom = bottom
    }

    final class Probe: UIView {
        var bottom: CGFloat = 0 {
            didSet { if bottom != oldValue { apply() } }
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            backgroundColor = .clear
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) is not used")
        }

        // The web view can join the window after this view does, and it is
        // new when the server changes. Both lay this view out again.
        override func didMoveToWindow() {
            super.didMoveToWindow()
            apply()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            apply()
        }

        private func apply() {
            // After SwiftUI has placed the web view.
            Task { @MainActor [weak self] in
                guard let self, let webView = self.nearestWebView() else { return }
                if webView.obscuredContentInsets.bottom != self.bottom {
                    webView.obscuredContentInsets.bottom = self.bottom
                }
            }
        }

        /// The first web view below the closest ancestor that has one.
        private func nearestWebView() -> WKWebView? {
            var ancestor = superview
            while let view = ancestor {
                if let webView = Self.find(in: view) { return webView }
                ancestor = view.superview
            }
            return nil
        }

        private static func find(in view: UIView) -> WKWebView? {
            if let webView = view as? WKWebView { return webView }
            for subview in view.subviews {
                if let webView = find(in: subview) { return webView }
            }
            return nil
        }
    }
}
