import SwiftUI
import UIKit

/// Studio is drawn in a sibling above the tab container on iPad. An
/// overlapping sidebar would sit behind that WebView, particularly in
/// portrait. Ask the system to tile its sidebar and selected content instead,
/// and tell the slot how much room the sidebar leaves. A tiled sidebar insets
/// the tab's content, and the slot measures the whole tab behind it.
struct TiledSidebarLayout: UIViewRepresentable {
    @Environment(StudioSlot.self) private var slot

    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {
        view.slot = slot
        view.applyLayout()
    }

    /// Fills the area that the tab controller's bar and sidebar leave for
    /// content, and reports it each time that it changes.
    private final class ContentArea: UIView {
        weak var slot: StudioSlot?

        static func install(in tabs: UITabBarController, slot: StudioSlot?) {
            if let installed = tabs.view.subviews.lazy.compactMap({ $0 as? ContentArea }).first {
                installed.slot = slot
                installed.report()
                return
            }
            let area = ContentArea()
            area.slot = slot
            area.isUserInteractionEnabled = false
            area.isAccessibilityElement = false
            area.backgroundColor = .clear
            area.translatesAutoresizingMaskIntoConstraints = false
            tabs.view.insertSubview(area, at: 0)
            let guide = tabs.contentLayoutGuide
            NSLayoutConstraint.activate([
                area.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
                area.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
                area.topAnchor.constraint(equalTo: guide.topAnchor),
                area.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
            ])
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            report()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            report()
        }

        func report() {
            // Observed state must not change while SwiftUI updates its views.
            let source = ObjectIdentifier(self)
            Task { @MainActor [weak self, weak slot] in
                guard let self, let window = self.window else {
                    slot?.removeContentArea(from: source)
                    return
                }
                slot?.reportContentArea(self.convert(self.bounds, to: window), window: window.bounds, from: source)
            }
        }
    }

    final class Probe: UIView {
        weak var slot: StudioSlot?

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
                    ContentArea.install(in: tabs, slot: slot)
                    return
                }
                responder = current.next
            }
        }
    }
}
