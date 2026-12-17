import SwiftUI
import TilecastOperations

/// A screen's latest screenshot at card size, from the preview coordinator,
/// with how old it is. It never asks for a capture itself: a card reports
/// its visibility and the coordinator decides.
struct ScreenThumbnailView: View {
    let preview: ScreenPreview?
    let thumbnail: ScreenPreviewCoordinator.Thumbnail?

    @State private var decoded: (revision: Int, image: UIImage)?

    /// Older than this, a screenshot is marked stale even on a connected
    /// screen: a visible card asks for a new one every minute.
    static let staleAfter: TimeInterval = 150

    var body: some View {
        Color(uiColor: .secondarySystemFill)
            .aspectRatio(16 / 9, contentMode: .fit)
            .overlay { content }
            .overlay(alignment: .bottomLeading) { caption }
            .clipShape(.rect(cornerRadius: 10))
            .task(id: thumbnail?.revision) { await decode() }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityText)
    }

    @ViewBuilder private var content: some View {
        if let decoded, decoded.revision == thumbnail?.revision, preview?.isProtected != true {
            Image(uiImage: decoded.image)
                .resizable()
                .scaledToFit()
                .saturation(isStale ? 0.4 : 1)
        } else if preview?.isProtected == true {
            placeholder("lock.fill", "Preview hidden")
        } else if preview?.captureAvailable == false, preview?.imageAvailable != true {
            placeholder("tv.slash", "No preview")
        } else {
            ProgressView().controlSize(.small)
        }
    }

    @ViewBuilder private var caption: some View {
        if thumbnail != nil, let captured = thumbnail?.capturedAt {
            HStack(spacing: 4) {
                if isStale { Image(systemName: "clock.badge.exclamationmark") }
                Text(captured, format: .relative(presentation: .named))
            }
            .font(.caption2.weight(.medium))
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(.ultraThinMaterial, in: .capsule)
            .padding(6)
        }
    }

    private func placeholder(_ symbol: String, _ text: LocalizedStringResource) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol).font(.title3)
            Text(text).font(.caption)
        }
        .foregroundStyle(.secondary)
    }

    /// The image no longer shows what the screen shows now: the Player is
    /// out of reach, or the capture is old.
    private var isStale: Bool {
        if preview?.captureAvailable == false { return true }
        guard let captured = thumbnail?.capturedAt else { return false }
        return Date.now.timeIntervalSince(captured) > Self.staleAfter
    }

    private var accessibilityText: Text {
        if thumbnail != nil, let captured = thumbnail?.capturedAt {
            let age = Text(captured, format: .relative(presentation: .named))
            return isStale ? Text("Screenshot, out of date, captured \(age)") : Text("Screenshot, captured \(age)")
        }
        if preview?.isProtected == true { return Text("Preview hidden") }
        return Text("No preview")
    }

    private func decode() async {
        guard let thumbnail else { decoded = nil; return }
        guard decoded?.revision != thumbnail.revision else { return }
        guard let image = UIImage(data: thumbnail.data) else { decoded = nil; return }
        let prepared = await image.byPreparingForDisplay() ?? image
        guard !Task.isCancelled, self.thumbnail?.revision == thumbnail.revision else { return }
        decoded = (thumbnail.revision, prepared)
    }
}

/// Tells the preview coordinator while a card is on screen. Scrolling it
/// away, leaving the screen, or closing the app ends its interest.
///
/// Appearing counts as visible. In a scroll view, scroll visibility then
/// refines it. Do not put it on a `List` row: a list reconfigures rows
/// during layout, and a row that reports each time never settles. A page
/// with one preview reports from the page with `tracksScrolling` `false`.
struct ScreenPreviewVisibility: ViewModifier {
    let screenID: String
    let previews: ScreenPreviewCoordinator
    var tracksScrolling = true

    @State private var isVisible = false

    func body(content: Content) -> some View {
        if tracksScrolling {
            content
                .onAppear { set(true) }
                .onScrollVisibilityChange(threshold: 0.25) { visible in set(visible) }
                .onDisappear { set(false) }
        } else {
            content
                .onAppear { set(true) }
                .onDisappear { set(false) }
        }
    }

    private func set(_ visible: Bool) {
        guard visible != isVisible else { return }
        isVisible = visible
        previews.setVisible(screenID, visible)
    }
}

extension View {
    func screenPreviewVisibility(_ screenID: String, in previews: ScreenPreviewCoordinator,
                                 tracksScrolling: Bool = true) -> some View {
        modifier(ScreenPreviewVisibility(screenID: screenID, previews: previews, tracksScrolling: tracksScrolling))
    }
}
