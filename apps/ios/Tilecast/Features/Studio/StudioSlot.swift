import SwiftUI
import TilecastCore
import WebKit

/// Where the one Studio web view appears.
///
/// A `WebPage` can be shown by only one `WebView`, and SwiftUI may build a
/// new view before it removes an old one, for example when a tab changes.
/// So the shell creates exactly one `WebView` for the page's whole life, at
/// its root, and never moves it between containers. Each layout (the
/// fallback chrome, a compact More tab, or an adaptive destination tab)
/// marks where Studio belongs with a `StudioSlotView`, and the root places
/// the web view over the active slot.
@MainActor
@Observable
final class StudioSlot {
    /// The active slot, in global coordinates. Nil hides Studio, for
    /// example while the More list covers it.
    private(set) var frame: CGRect?
    /// The last known frame, so a hidden web view keeps its size and does
    /// not relayout Studio.
    private(set) var lastFrame: CGRect = .zero
    /// How much of the slot's bottom edge floating chrome (the tab bar)
    /// covers. Studio is drawn beneath it, so the web view treats this
    /// height as a bottom safe area: content can scroll under the bar and
    /// still stop above it.
    private(set) var coveredBottom: CGFloat = 0
    private var extendsBelowTabBar = false
    private var tabBarFrame: CGRect?
    private var tabBarWindow: CGRect?
    private var tabContentFrame: CGRect?
    private var tabContentSafeBottom: CGFloat = 0
    /// What the iPad sidebar leaves for content, in window coordinates.
    private var contentArea: CGRect?
    private var contentWindow: CGRect?
    @ObservationIgnored private var owner: UUID?

    func show(_ frame: CGRect, coveredBottom: CGFloat, extendsBelowTabBar: Bool, for slot: UUID) {
        owner = slot
        self.frame = frame
        lastFrame = frame
        self.coveredBottom = coveredBottom
        self.extendsBelowTabBar = extendsBelowTabBar
    }

    /// SwiftUI can report a zero bottom inset for a NavigationStack inside
    /// the floating TabView (notably in landscape). Use the actual UIKit
    /// tab bar bounds as an additional source of obstruction geometry.
    func reportTabBar(frame: CGRect, window: CGRect, contentFrame: CGRect?, contentSafeBottom: CGFloat) {
        guard tabBarFrame != frame || tabBarWindow != window ||
                tabContentFrame != contentFrame || tabContentSafeBottom != contentSafeBottom else { return }
        reports += 1
        tabBarFrame = frame
        tabBarWindow = window
        tabContentFrame = contentFrame
        tabContentSafeBottom = contentSafeBottom
    }

    func reportContentArea(_ area: CGRect, window: CGRect) {
        guard contentArea != area || contentWindow != window else { return }
        contentArea = area
        contentWindow = window
    }

    func layout(in container: CGRect) -> (frame: CGRect, coveredBottom: CGFloat) {
        var result = frame ?? lastFrame
        var covered = coveredBottom
        if !extendsBelowTabBar,
           let area = contentArea, area.width > 0, let window = contentWindow,
           abs(window.width - container.width) < 2,
           abs(window.height - container.height) < 2 {
            let left = max(result.minX, container.minX + area.minX - window.minX)
            let right = min(result.maxX, container.minX + area.maxX - window.minX)
            if left < right {
                result.origin.x = left
                result.size.width = right - left
            }
        }
        if extendsBelowTabBar,
           let window = tabBarWindow,
           abs(window.width - container.width) < 2,
           abs(window.height - container.height) < 2 {
            // Reject an old measurement during rotation or a bar elsewhere
            // in the window. Global SwiftUI coordinates and UIWindow bounds
            // may have different origins.
            var obstructions: [CGRect] = []
            if let bar = tabBarFrame, !bar.isEmpty {
                obstructions.append(bar)
            }
            if let content = tabContentFrame,
               content.maxY - tabContentSafeBottom < window.maxY {
                obstructions.append(CGRect(
                    x: content.minX, y: content.maxY - tabContentSafeBottom,
                    width: content.width, height: window.maxY - content.maxY + tabContentSafeBottom
                ))
            }
            for obstruction in obstructions {
                let top = container.minY + obstruction.minY - window.minY
                let left = container.minX + obstruction.minX - window.minX
                let right = left + obstruction.width
                if top >= result.minY, top < container.maxY,
                   left < result.maxX, right > result.minX {
                    result.size.height = max(result.height, container.maxY - result.minY)
                    covered = max(covered, result.maxY - top)
                }
            }
        }
        return (result, min(max(0, covered), result.height))
    }

    @ObservationIgnored var reports = 0
    var webInfo = ""
    func diag(_ container: CGRect) -> String {
        let l = layout(in: container)
        return "container=\(container) slot=\(String(describing: frame)) covered=\(coveredBottom) extends=\(extendsBelowTabBar) bar=\(String(describing: tabBarFrame)) win=\(String(describing: tabBarWindow)) content=\(String(describing: tabContentFrame)) safe=\(tabContentSafeBottom) area=\(String(describing: contentArea)) layout=\(l.frame) lc=\(l.coveredBottom) reports=\(reports)"
    }

    func hide(for slot: UUID) {
        guard owner == slot else { return }
        owner = nil
        frame = nil
    }
}

nonisolated private struct SlotMeasure: Equatable, Sendable {
    var frame: CGRect
    var coveredBottom: CGFloat
    var extendsBelowTabBar: Bool
}

/// Marks where Studio appears in a layout. Show at most one at a time.
struct StudioSlotView: View {
    /// Extend beneath floating tab chrome only when the WebView is layered
    /// behind that chrome. Tilecast uses this on iPhone; iPad keeps Studio
    /// inside the system content slot so its tab bar/sidebar owns hit testing.
    var extendsBelowTabBar = false
    @Environment(StudioSlot.self) private var slot
    @State private var id = UUID()
    @State private var isVisible = false
    @State private var measurement: SlotMeasure?

    private func show(_ measure: SlotMeasure) {
        slot.show(
            measure.frame,
            coveredBottom: measure.coveredBottom,
            extendsBelowTabBar: measure.extendsBelowTabBar,
            for: id
        )
    }

    var body: some View {
        Color.clear
            // WKWebView handles the keyboard itself, as it does in Safari.
            .ignoresSafeArea(.keyboard)
            .onGeometryChange(for: SlotMeasure.self) {
                let covered = extendsBelowTabBar ? $0.safeAreaInsets.bottom : 0
                var frame = $0.frame(in: .global)
                frame.size.height += covered
                return SlotMeasure(frame: frame, coveredBottom: covered, extendsBelowTabBar: extendsBelowTabBar)
            } action: { measure in
                measurement = measure
                if isVisible { show(measure) }
            }
            .onAppear {
                isVisible = true
                if let measurement { show(measurement) }
            }
            .onDisappear {
                isVisible = false
                slot.hide(for: id)
            }
    }
}

/// The one Studio web view, placed over the active slot.
struct StudioOverlay: View {
    @Environment(StudioHost.self) private var host
    @Environment(StudioSlot.self) private var slot

    var body: some View {
        GeometryReader { proxy in
            if let page = host.page {
                let container = proxy.frame(in: .global)
                let origin = container.origin
                let layout = slot.layout(in: container)
                let frame = layout.frame
                let visible = slot.frame != nil
                let v = UserDefaults.standard.integer(forKey: "DiagVariant")
                let c = layout.coveredBottom
                let x = frame.minX - origin.x
                let y = frame.minY - origin.y
                Group {
                    switch v {
                    case 1:
                        StudioPageView(page: page)
                            .safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: c) }
                            .frame(width: frame.width, height: frame.height).offset(x: x, y: y)
                    case 2:
                        StudioPageView(page: page)
                            .safeAreaPadding(EdgeInsets(top: 0, leading: x, bottom: c, trailing: max(0, container.width - x - frame.width)))
                            .frame(width: container.width, height: frame.height).offset(x: 0, y: y)
                    case 3:
                        StudioPageView(page: page).safeAreaPadding(.bottom, c)
                            .frame(width: frame.width, height: frame.height)
                            .position(x: x + frame.width / 2, y: y + frame.height / 2)
                    case 4:
                        StudioPageView(page: page).safeAreaPadding(.bottom, c)
                            .frame(width: max(0, frame.width - 2), height: frame.height).offset(x: x + 1, y: y)
                    case 5:
                        StudioPageView(page: page).safeAreaPadding(.bottom, c + 1)
                            .frame(width: frame.width, height: frame.height).offset(x: x, y: y)
                    case 6:
                        StudioPageView(page: page).ignoresSafeArea(.container, edges: .horizontal).safeAreaPadding(.bottom, c)
                            .frame(width: frame.width, height: frame.height).offset(x: x, y: y)
                    case 13:
                        StudioPageView(page: page).contentMargins(.bottom, c, for: .scrollContent)
                            .frame(width: frame.width, height: frame.height).offset(x: x, y: y)
                    case 14:
                        StudioPageView(page: page).frame(width: frame.width, height: max(0, frame.height - c)).offset(x: x, y: y)
                    case 7:
                        StudioPageView(page: page).safeAreaPadding(.bottom, c)
                            .frame(width: container.width, height: frame.height).offset(x: 0, y: y)
                    default:
                        StudioPageView(page: page).safeAreaPadding(.bottom, c)
                            .frame(width: frame.width, height: frame.height).offset(x: x, y: y)
                    }
                }
                    .background { WebProbe(variant: v, covered: c) }
                    .id(ObjectIdentifier(page))
                    .opacity(visible ? 1 : 0)
                    .allowsHitTesting(visible)
                    .accessibilityHidden(!visible)
            }
        }
        .ignoresSafeArea()
        .overlay(alignment: .topLeading) {
            GeometryReader { proxy in
                Text(verbatim: slot.diag(proxy.frame(in: .global)) + " ### " + slot.webInfo).font(.system(size: 2)).frame(width: 60, height: 10)
                    .accessibilityIdentifier("diag").allowsHitTesting(false)
            }.ignoresSafeArea()
        }
    }
}


struct WebProbe: UIViewRepresentable {
    let variant: Int
    let covered: CGFloat
    @Environment(StudioSlot.self) private var slot
    func makeUIView(context: Context) -> P { let p = P(); p.slot = slot; p.variant = variant; p.start(); return p }
    func updateUIView(_ v: P, context: Context) { v.covered = covered }
    final class P: UIView {
        weak var slot: StudioSlot?
        var variant = 0
        var covered: CGFloat = 0
        func find(_ v: UIView) -> WKWebView? {
            if let w = v as? WKWebView { return w }
            for s in v.subviews { if let w = find(s) { return w } }
            return nil
        }
        func start() {
            Task { @MainActor [weak self] in
                while let self {
                    if let window = self.window, let web = self.find(window) {
                        let scroll = web.scrollView
                        let set = Selector(("setObscuredContentInsets:"))
                        switch self.variant {
                        case 10:
                            if web.responds(to: set) {
                                web.setValue(NSValue(uiEdgeInsets: UIEdgeInsets(top: 0, left: 0, bottom: self.covered, right: 0)), forKey: "obscuredContentInsets")
                            }
                        case 11: scroll.contentInset.bottom = self.covered
                        case 12: scroll.contentInsetAdjustmentBehavior = .always
                        default: break
                        }
                        var chain: [String] = []
                        var up: UIView? = web
                        while let v = up, chain.count < 9 { chain.append("\(type(of: v)):\(v.safeAreaInsets.bottom)/\(v.safeAreaInsets.left):\(v.frame)"); up = v.superview }
                        self.slot?.webInfo = "behavior=\(scroll.contentInsetAdjustmentBehavior.rawValue) adj=\(scroll.adjustedContentInset) ci=\(scroll.contentInset) size=\(scroll.contentSize) off=\(scroll.contentOffset) bounds=\(web.bounds) win=\(web.convert(web.bounds, to: nil)) obscuredAPI=\(web.responds(to: set)) obs=\(web.responds(to: set) ? String(describing: web.value(forKey: "obscuredContentInsets")) : "") min=\(web.minimumViewportInset) max=\(web.maximumViewportInset) chain=\(chain)"
                    }
                    try? await Task.sleep(for: .seconds(1))
                }
            }
        }
    }
}
