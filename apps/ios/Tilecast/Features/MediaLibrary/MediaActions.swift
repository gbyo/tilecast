import SwiftUI
import TilecastCore

/// A media library item as an action target.
struct MediaTarget: Hashable, Sendable, Identifiable {
    let id: String
    let name: String
    let isWidget: Bool
    let isArchived: Bool
    let failed: Bool

    init(_ asset: MediaAsset) {
        id = asset.id
        name = asset.name
        isWidget = asset._type == .widget
        isArchived = asset.archivedAt != nil
        failed = asset.processingStatus == .failed
    }
}

/// The actions on media library items, defined once for the grid, the
/// list, the detail view, and keyboard commands.
enum MediaActions {
    struct Context {
        let store: MediaLibraryStore
        let open: (MediaTarget) -> Void
        let rename: (MediaTarget) -> Void
        let openInStudio: (MediaTarget) -> Void
        let studioAvailable: Bool
        let failed: (ActionFailure) -> Void
    }

    static func actions(_ context: Context) -> [ResourceAction<MediaTarget>] {
        let store = context.store
        func allowed(_ targets: [MediaTarget], _ media: String, _ widget: String) -> Bool {
            targets.allSatisfy { store.can($0.isWidget ? widget : media) }
        }
        return [
            ResourceAction(id: "media.open", title: "Open", systemImage: "info.circle", section: "open",
                           inOverflowMenu: false) { targets in
                if let target = targets.first { context.open(target) }
            },
            ResourceAction(id: "media.rename", title: "Rename…", systemImage: "pencil", section: "edit",
                           shortcut: KeyboardShortcut("r", modifiers: [.command, .shift]),
                           availability: { targets in
                               allowed(targets, "media.edit", "widget.edit") ? .available : .hidden
                           }) { targets in
                if let target = targets.first { context.rename(target) }
            },
            ResourceAction(id: "media.retry", title: "Retry Processing", systemImage: "arrow.clockwise", section: "edit",
                           availability: { targets in
                               guard targets.first?.failed == true, !targets[0].isWidget, store.can("media.edit") else { return .hidden }
                               return .available
                           }) { targets in
                guard let target = targets.first else { return }
                do throws(LibraryError) { try await store.retry(target.id) } catch { context.failed(ActionFailure(error)) }
            },
            ResourceAction(id: "media.archive", title: "Archive", systemImage: "archivebox", section: "archive",
                           selection: .any,
                           confirmation: { targets in
                               .init(title: targets.count == 1 ? "Move this item to the archive?" : "Move the selected items to the archive?",
                                     message: "Archived items stay available until you restore or permanently delete them.",
                                     confirmLabel: "Move to Archive", destructive: false)
                           },
                           availability: { targets in
                               guard targets.allSatisfy({ !$0.isArchived }), allowed(targets, "media.archive", "widget.delete") else { return .hidden }
                               return .available
                           }) { targets in
                do throws(LibraryError) {
                    try await store.archive(targets.map(\.id))
                } catch .conflict {
                    context.failed(ActionFailure("A playlist or Layout still uses this item. Remove it there first."))
                } catch {
                    context.failed(ActionFailure(error))
                }
            },
            ResourceAction(id: "media.restore", title: "Restore", systemImage: "arrow.uturn.backward", section: "archive",
                           selection: .any,
                           availability: { targets in
                               guard targets.allSatisfy(\.isArchived), allowed(targets, "media.archive", "widget.delete") else { return .hidden }
                               return .available
                           }) { targets in
                do throws(LibraryError) { try await store.restore(targets.map(\.id)) } catch { context.failed(ActionFailure(error)) }
            },
            ResourceAction(id: "media.studio", title: "Open in Studio", systemImage: "safari", section: "studio",
                           availability: { _ in context.studioAvailable ? .available : .hidden }) { targets in
                if let target = targets.first { context.openInStudio(target) }
            },
        ]
    }
}
