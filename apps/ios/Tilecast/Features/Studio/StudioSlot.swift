import SwiftUI
import TilecastCore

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
    /// What an iPad's tab bar and sidebar leave for content.
    private var contentArea: CGRect?
    private var contentAreaWindow: CGRect?
    @ObservationIgnored private var contentAreaSource: ObjectIdentifier?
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
        tabBarFrame = frame
        tabBarWindow = window
        tabContentFrame = contentFrame
        tabContentSafeBottom = contentSafeBottom
    }

    /// A tiled sidebar insets the tab's content but not the measured slot,
    /// which keeps the whole width of the tab. Studio is above the tabs, so
    /// without this it covers the open sidebar and takes its touches.
    func reportContentArea(_ area: CGRect, window: CGRect, from source: ObjectIdentifier) {
        contentAreaSource = source
        guard contentArea != area || contentAreaWindow != window else { return }
        contentArea = area
        contentAreaWindow = window
    }

    /// The tabs are gone, for example after sign-out, and the fallback chrome
    /// has no sidebar. New tabs can report before the old ones leave.
    func removeContentArea(from source: ObjectIdentifier) {
        guard contentAreaSource == source else { return }
        contentAreaSource = nil
        contentArea = nil
        contentAreaWindow = nil
    }

    func layout(in container: CGRect) -> (frame: CGRect, coveredBottom: CGFloat) {
        var result = frame ?? lastFrame
        var covered = coveredBottom
        if !extendsBelowTabBar,
           let area = contentArea, let window = contentAreaWindow,
           abs(window.width - container.width) < 2,
           abs(window.height - container.height) < 2 {
            // As below, an old measurement during rotation does not count.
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
                StudioPageView(page: page)
                    .id(ObjectIdentifier(page))
                    .safeAreaPadding(.bottom, layout.coveredBottom)
                    .background { ObscuredWebViewInset(bottom: layout.coveredBottom) }
                    .frame(width: frame.width, height: frame.height)
                    .offset(x: frame.minX - origin.x, y: frame.minY - origin.y)
                    .opacity(visible ? 1 : 0)
                    .allowsHitTesting(visible)
                    .accessibilityHidden(!visible)
            }
        }
        .ignoresSafeArea()
    }
}
