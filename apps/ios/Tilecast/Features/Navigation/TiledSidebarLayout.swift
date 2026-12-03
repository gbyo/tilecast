import SwiftUI
import UIKit

/// Studio is drawn in a sibling above the tab container on iPad. An
/// overlapping sidebar would sit behind that WebView, particularly in
/// portrait. Ask the system to tile its sidebar and selected content instead,
/// so the measured Studio slot always leaves room for native navigation.
struct TiledSidebarLayout: UIViewRepresentable {
    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {
        view.applyLayout()
    }

    final class Probe: UIView {
        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            backgroundColor = .clear
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) is not used")
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            applyLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            applyLayout()
        }

        func applyLayout() {
            // The responder chain may be incomplete until the tab is laid out.
            guard window != nil else { return }
            var responder: UIResponder? = self
            while let current = responder {
                if let controller = current as? UIViewController,
                   let tabs = (controller as? UITabBarController) ?? controller.tabBarController {
                    if tabs.sidebar.preferredLayout != .tile {
                        tabs.sidebar.preferredLayout = .tile
                    }
                    return
                }
                responder = current.next
            }
        }
    }
}
