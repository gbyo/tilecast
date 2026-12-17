import SwiftUI
import TilecastCore

/// A playlist, Layout, or schedule as an action target.
struct ContentTarget: Hashable, Sendable, Identifiable {
    enum Kind: Hashable, Sendable {
        case playlist, layout, schedule
    }

    let kind: Kind
    let id: String
    let name: String
    /// The draft revision the person saw, for publish.
    var draftRevision: Int64?
    var hasUnpublishedChanges = false
    var enabled = true

    init(_ playlist: Playlist) {
        kind = .playlist
        id = playlist.id
        name = playlist.name
        draftRevision = playlist.draftRevision ?? playlist.revision
        hasUnpublishedChanges = playlist.hasUnpublishedChanges
    }

    init(_ layout: LayoutSummary) {
        kind = .layout
        id = layout.id
        name = layout.name
        draftRevision = layout.draftRevision
        hasUnpublishedChanges = layout.hasUnpublishedChanges || layout.publishedRevision == nil
    }

    init(_ layout: LayoutDetail) {
        kind = .layout
        id = layout.id
        name = layout.name
        draftRevision = layout.draftRevision
        hasUnpublishedChanges = layout.hasUnpublishedChanges || layout.publishedRevision == nil
    }

    init(_ schedule: Schedule) {
        kind = .schedule
        id = schedule.id
        name = schedule.name
        enabled = schedule.enabled
    }

    var studioPage: NativeDestinations.StudioPage {
        switch kind {
        case .playlist: .playlist(id: id)
        case .layout: .layout(id: id)
        case .schedule: .schedule(id: id)
        }
    }

    var route: NativeRoute {
        switch kind {
        case .playlist: .playlist(id: id, name: name)
        case .layout: .layout(id: id, name: name)
        case .schedule: .schedule(id: id, name: name)
        }
    }
}

/// The actions on playlists, Layouts, and schedules. Authoring stays in
/// Studio: Edit opens the Studio editor in a workspace on the native stack,
/// and the native view reads again when the person comes back.
enum ContentActions {
    struct Context {
        let stores: LibraryStores
        let open: (ContentTarget) -> Void
        /// Opens the Studio editor. Nil when the catalog has no Studio page.
        let edit: ((ContentTarget) -> Void)?
        /// After a change, with the item's fresh state where there is one.
        let changed: (ContentTarget) async -> Void
        let notice: (LocalizedStringResource) -> Void
        let failed: (ActionFailure) -> Void
    }

    static func actions(_ context: Context) -> [ResourceAction<ContentTarget>] {
        let access = context.stores.access
        func capability(_ target: ContentTarget, playlist: String, layout: String, schedule: String) -> Bool {
            switch target.kind {
            case .playlist: access.can(playlist)
            case .layout: access.can(layout)
            case .schedule: access.can(schedule)
            }
        }
        var actions: [ResourceAction<ContentTarget>] = [
            ResourceAction(id: "content.open", title: "Open", systemImage: "info.circle", section: "open",
                           inOverflowMenu: false) { targets in
                if let target = targets.first { context.open(target) }
            },
        ]
        if let edit = context.edit {
            actions.append(ResourceAction(
                id: "content.edit", title: "Edit in Studio", systemImage: "pencil", section: "open",
                shortcut: KeyboardShortcut("e", modifiers: [.command]),
                availability: { targets in
                    guard let target = targets.first else { return .hidden }
                    return capability(target, playlist: "playlist.edit", layout: "layout.edit", schedule: "schedule.edit")
                        ? .available : .hidden
                }
            ) { targets in
                if let target = targets.first { edit(target) }
            })
        }
        actions += [
            ResourceAction(
                id: "content.publish", title: "Publish", systemImage: "paperplane", section: "publish",
                confirmation: { targets in
                    .init(title: "Publish this draft?",
                          message: "Screens that play it change to this version. If your organization reviews changes, the draft is submitted for review instead.",
                          confirmLabel: "Publish", destructive: false)
                },
                availability: { targets in
                    guard let target = targets.first, target.kind != .schedule,
                          capability(target, playlist: "playlist.publish", layout: "layout.publish", schedule: "") else { return .hidden }
                    return target.hasUnpublishedChanges && target.draftRevision != nil
                        ? .available : .disabled("There are no unpublished changes.")
                }
            ) { targets in
                guard let target = targets.first, let revision = target.draftRevision,
                      let library = await context.stores.library() else { return }
                do throws(LibraryError) {
                    let outcome = switch target.kind {
                    case .layout: try await library.publishLayout(id: target.id, draftRevision: revision)
                    default: try await library.publishPlaylist(id: target.id, draftRevision: revision)
                    }
                    context.notice(outcome == .published ? "Published." : "Submitted for review.")
                } catch .conflict {
                    // Not repeated: the person checks the draft that is there now.
                    context.failed(ActionFailure("The draft changed since it was read. Check it and try again."))
                } catch {
                    context.failed(ActionFailure(error))
                }
                await context.changed(target)
            },
            ResourceAction(
                id: "content.duplicate", title: "Duplicate", systemImage: "plus.square.on.square", section: "edit",
                availability: { targets in
                    guard let target = targets.first, target.kind != .schedule,
                          capability(target, playlist: "playlist.edit", layout: "layout.edit", schedule: "") else { return .hidden }
                    return .available
                }
            ) { targets in
                guard let target = targets.first, let library = await context.stores.library() else { return }
                do throws(LibraryError) {
                    let copy: ContentTarget = switch target.kind {
                    case .layout: ContentTarget(try await library.duplicateLayout(id: target.id))
                    default: ContentTarget(try await library.duplicatePlaylist(id: target.id))
                    }
                    await context.changed(target)
                    context.open(copy)
                } catch .conflict {
                    context.failed(ActionFailure("An extension package manages this playlist. Change it through the package."))
                } catch {
                    context.failed(ActionFailure(error))
                }
            },
            ResourceAction(
                id: "schedule.enable", title: "Turn On", systemImage: "play.circle", section: "edit",
                availability: { targets in
                    guard let target = targets.first, target.kind == .schedule, !target.enabled,
                          access.can("schedule.edit") else { return .hidden }
                    return .available
                }
            ) { targets in
                await setSchedule(targets.first, enabled: true, context)
            },
            ResourceAction(
                id: "schedule.disable", title: "Turn Off", systemImage: "pause.circle", section: "edit",
                confirmation: { _ in
                    .init(title: "Turn off this schedule?",
                          message: "Its screens stop playing it and fall back to what else is scheduled for them.",
                          confirmLabel: "Turn Off", destructive: true)
                },
                availability: { targets in
                    guard let target = targets.first, target.kind == .schedule, target.enabled,
                          access.can("schedule.edit") else { return .hidden }
                    return .available
                }
            ) { targets in
                await setSchedule(targets.first, enabled: false, context)
            },
        ]
        return actions
    }

    private static func setSchedule(_ target: ContentTarget?, enabled: Bool, _ context: Context) async {
        guard let target, let library = await context.stores.library() else { return }
        do throws(LibraryError) {
            let schedule = try await library.setSchedule(id: target.id, enabled: enabled)
            context.stores.schedules.replace(schedule)
        } catch {
            context.failed(ActionFailure(error))
        }
        await context.changed(target)
    }
}
