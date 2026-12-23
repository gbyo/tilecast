import SwiftUI
import TilecastCore
import UniformTypeIdentifiers

/// The native drop target over one Studio drop zone.
///
/// It exists only while Studio has armed the zone: a drag from another app
/// entered it, and Studio sent `system/media-drop-target` with the zone's
/// rect and the folder it chose. It covers that rect and nothing else, so
/// every other part of the page keeps WebKit's own drag and drop, and a
/// drop lands either here or in the page, never in both. A drop is copied
/// at once and uploaded as one media intake with the native credential.
struct MediaDropTargetOverlay: View {
    let coordinator: MediaIntakeCoordinator
    let context: NativeBridgeProtocol.Context
    @State private var isTargeted = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if coordinator.dropContext == context, let target = coordinator.dropTarget {
            let types = Self.types(for: target.request.kinds)
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(isTargeted ? Color.accentColor.opacity(0.12) : Color.clear)
                .strokeBorder(isTargeted ? Color.accentColor : .clear, lineWidth: 2)
                .contentShape(Rectangle())
                .frame(width: target.rect.width, height: target.rect.height)
                .padding(.leading, target.rect.minX)
                .padding(.top, target.rect.minY)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: isTargeted)
                .onDrop(of: types, delegate: MediaDropDelegate(coordinator: coordinator, types: types, isTargeted: $isTargeted))
                // A drag target only; VoiceOver uses Studio's Choose files.
                .accessibilityHidden(true)
        }
    }

    static func types(for kinds: [MediaIntakeKind]) -> [UTType] {
        kinds.map { $0 == .image ? UTType.image : UTType.movie }
    }
}

private struct MediaDropDelegate: DropDelegate {
    let coordinator: MediaIntakeCoordinator
    let types: [UTType]
    @Binding var isTargeted: Bool

    func validateDrop(info: DropInfo) -> Bool {
        coordinator.canAcceptDrop && info.hasItemsConforming(to: types)
    }

    func dropEntered(info: DropInfo) {
        isTargeted = true
        coordinator.dropEntered()
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .copy)
    }

    func dropExited(info: DropInfo) {
        isTargeted = false
        coordinator.dropExited()
    }

    func performDrop(info: DropInfo) -> Bool {
        isTargeted = false
        guard coordinator.canAcceptDrop else { return false }
        let providers = info.itemProviders(for: types)
        guard !providers.isEmpty else { return false }
        // Start copying every item now: another app's file is only
        // promised for the length of the drop.
        let sources = providers.map(DroppedMediaSource.init(provider:))
        guard coordinator.acceptDrop(sources) else {
            sources.forEach { $0.discard() }
            return false
        }
        return true
    }
}
