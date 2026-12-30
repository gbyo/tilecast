import SwiftUI
import UIKit

/// Studio is drawn in a sibling above the tab container on iPad. An
/// overlapping sidebar would sit behind that WebView, particularly in
/// portrait. Ask the system to tile its sidebar and selected content instead,
/// so the measured Studio slot always leaves room for native navigation.
struct TiledSidebarLayout: UIViewRepresentable {
    @Environment(StudioSlot.self) private var slot

    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {
        view.slot = slot
        view.applyLayout()
    }

    /// Fills the area that the tab controller's bar and sidebar leave for
    /// content, and reports it each time that it changes.
    final class ContentArea: UIView {
        weak var slot: StudioSlot?

        static func install(in tabs: UITabBarController, slot: StudioSlot?) {
            let known = tabs.view.subviews.compactMap { $0 as? ContentArea }.first
            let area = known ?? ContentArea()
            area.slot = slot
            guard known == nil else { return area.report() }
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

        override func layoutSubviews() {
            super.layoutSubviews()
            report()
        }

        func report() {
            // After SwiftUI has finished its update.
            Task { @MainActor [weak self] in
                guard let self, let window = self.window else { return }
                self.slot?.reportContentArea(self.convert(self.bounds, to: window), window: window.bounds)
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
                    print("DIAGPROBE \(tabs.sidebar.preferredLayout.rawValue) hidden=\(tabs.sidebar.isHidden)")
                    return
                }
                responder = current.next
            }
        }
    }
}
