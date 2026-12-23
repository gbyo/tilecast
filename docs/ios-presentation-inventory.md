# iOS presentation inventory

This inventory lists the Studio popup surfaces and the presentation that each
one uses in the iOS app. It supports [Native presentations](ios-app.md#native-presentations).
Paths are relative to `apps/dashboard/src` unless they start with `plugins/`.

Update this file when you add, move, or remove a Studio dialog, drawer, sheet,
popover, or menu. A browser always keeps the web surface. The categories below
apply to the iOS app only.

## Categories

| Category             | iOS behavior                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| Native sheet         | A route below `/__native/modal`. The main page opens it by identifier. The sheet saves on its own.       |
| Result picker        | A route that returns a typed result to the main page with `presentation/complete`.                       |
| Native alert         | `useConfirm` with a plain-text body. The app shows a native alert.                                       |
| Confirmation to move | A local `AlertDialog` or `Dialog` that only confirms. It must move to `useConfirm`.                      |
| Action menu          | `ActionMenu`. On a phone with a coarse pointer, the iOS app shows a native sheet and a browser a Drawer. |
| Contextual           | A popover, filter panel, or menu attached to a control. It stays in the page.                            |
| Page draft           | The surface edits unsaved state of the page beneath. It stays in the page.                               |
| Secret               | The surface shows or accepts a password, a recovery code, or a one-time link. It stays local.            |
| Frame to consolidate | A second adaptive Dialog and Drawer frame. It must move to `WorkflowDialog`.                             |

A secret surface must never use presentation input or results. The bridge does
not carry credentials, and a second page must not show a secret that the first
page asked for.

## Native sheets

| Surface                                               | Route                                                                                                    |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Live Stream                                           | `live-stream/:screenId`                                                                                  |
| Layout and playlist previews                          | `layout-preview/:id`, `playlist-preview/:id`                                                             |
| Media asset details                                   | `asset/:id`                                                                                              |
| Activity incident details                             | `activity-incident/:id`                                                                                  |
| Update deployment status                              | `update-deployment/:id`                                                                                  |
| Pair Screen and Add Screen                            | `pair-screen`, `pair-screen/:requestId`, `add-screen`                                                    |
| Playlist create, details, history, and item inspector | `playlist-create`, `playlist-details/:id/:tab?`, `playlist-history/:id`, `playlist-item/:id/:itemId`     |
| Display Group create, edit, and Add Screens           | `display-group-create`, `display-group-edit/:id`, `display-group-add-screens/:id`                        |
| Quick Present and AirPlay                             | `quick-present/:targetType/:id`, `airplay/:targetType/:id`                                               |
| Media folders, collections, and tags                  | `media-organizer-create/:kind`, `media-organizer-manage`                                                 |
| Plugin repository and package review                  | `plugin-repository-add`, `package-review/:mode/:id`                                                      |
| Fonts                                                 | `font-google`, `font-upload`                                                                             |
| Roles                                                 | `role/:mode/:key?`                                                                                       |
| Player release and deployment workflows               | `player-deploy/:family/:releaseId?/:screenId?`, `player-release-source`, `player-release-upload/:family` |

Playlist details, history, and the item inspector open natively only when the
playlist editor has no unsaved changes or pending writes.

## Result pickers

| Surface            | Route                | Result                  | Callers that use it                                                                    |
| ------------------ | -------------------- | ----------------------- | -------------------------------------------------------------------------------------- |
| `PlaylistPicker`   | `playlist-picker`    | `playlist-selection`    | Layout editor, Campaigns, Fleet bulk, Quick Present, Schedules, hosted playlist fields |
| `ContentPicker`    | `content-picker`     | `content-selection`     | Layout editor, Quick Present, Widget media fields, definition media fields             |
| `DataSourcePicker` | `data-source-picker` | `data-source-selection` | Layout bindings, definition data fields                                                |
| `ActionMenuButton` | `action-menu`        | `action-selection`      | Every `ActionMenuButton` on a phone with a coarse pointer                              |

A result picker uses the native sheet only for a caller that needs the
selection alone. These callers keep the web dialog:

- `PlaylistEditor`, which keeps the picker open with `confirming` and `confirmError` while it adds the Layout.
- `ScreenPlaybackCard`, which shows Player compatibility guidance and takes package playlists by identity.
- A `DataSourcePicker` whose field offers more than 300 sources, because the ids do not fit the input.
- A picker that opens inside a native sheet. The presentation page does not open a second sheet.

`ContentPicker` sets `selectionOnly` for a native sheet. The sheet can upload
media, so it is not read-only and the main page refetches when it ends. Create
Widget and Connect data return to the main page, which runs them.

Not yet result pickers: the selection steps of Organize selection in the media
library.

## Native alerts and confirmations to move

`useConfirm` already gives a native alert in media library actions, Mosaic,
Pair Screen repair and replace, Display Group delete, notification webhooks,
settings operations and diagnostics, integration tokens, plugin connections,
consents, webhook tokens, parked deliveries, hosted instances, Browser Player
recovery links, and the unsaved-change guards of Settings, Schedules,
`PlaylistEditor`, and Forms.

These confirmations moved to `useConfirm`: Layout delete, data source delete,
schedule delete, campaign archive, Player policy reset, package roll back and
removal, playlist delete and item removal in `PlaylistEditor` and
`PlaylistItemInspector`, media folder, collection, and tag delete, and the
Display Group discard prompts (`screens/groups/useDiscardChanges.tsx`).

These stay local dialogs, because they stay open while the action runs and show
its error:

- `settings/player-updates/UpdateDeploymentDetail.tsx`: cancel deployment.
- `settings/player-updates/ReleaseLibraryParts.tsx`: purge release.
- `pages/ScreensPage.tsx`: screen archive, restart, screen commands, and the takeover confirmation.

`DeleteWidgetDialog`, `PluginActionsMenu` removal blockers, and the backup
restore plan show structured content. They stay dialogs or become sheets.

## Action menus

`components/studio/ActionMenu.tsx` gives row and header menus a Drawer on a
phone with a coarse pointer. In the iOS app, `ActionMenuButton` opens the menu
in a compact native sheet instead, which also covers the tab bar. The sheet
gets the labels, icons, and identifiers of the commands, and it returns the
chosen identifier as an `action-selection` result. The main page runs the
command only if its current menu still offers it enabled. The Drawer stays for
a browser, for an app without `presentationWorkflows`, and for a menu in a page
that is already in a sheet. Context menus open on a pointer only, so each one
also has an `ActionMenu` button. Users: screen fleet rows, Display Group
headers and lists, widget cards and lists, playlist timeline items, schedule
rows, Layout library, playlist library, data sources, the media library, the
schedule editor header, and Forms field menus.

These command menus also use `ActionMenuButton`:

- Playlist editor: the header menu and the arrow of the Add split button.
- Campaign editor: the archive menu.
- Media library: Organize, and the More menu of the archive selection bar.
- Screen detail: the maintenance More menu.
- Screen playback: the default content menu.
- Settings: backup rows, the Player updates toolbar, and release rows.

The Layout editor shape and arrange menus stay `DropdownMenu`. They are page
drafts (see below). Sort and view menus hold radio choices, not commands, so
they also stay `DropdownMenu`.

## Contextual surfaces

These stay in the page: `DateInput`, `PlayerCompatibilityHelp`, playback
calendar blocks, widget preview controls, notifications, the command palette,
sort and view menus, `NavUser`, the editor header slot, and the filter panels
(`FilterBar`, `MediaFilters`, `ScheduleFilters`, `FleetFilters`, the Activity
proof filters, and the `ContentPicker` toolbar).

## Page drafts

These edit state of the page beneath, so they stay in the page:

- Layout editor menus, popovers, inspector, layers, rename, and history.
- Schedule outcome review.
- Widget editor details, usage, and diagnostics panels.
- Forms field inspector, response review, and record transition notes.
- Content Review and Content Submission review sheets.
- Screen detail panel and Dependency Explorer inspector.
- `ContentPicker` in the playlist editor, which stays open when an add fails.

## Secrets

These stay local in the page that asked:

- `pages/SecurityPage.tsx`: password dialogs and recovery codes.
- `pages/ScreensPage.tsx`: the takeover password step.
- `settings/system/SystemUpdates.tsx`: the install password.
- `screens/browser/BrowserPlayerControls.tsx`: the one-time recovery link.
- `pages/UsersPage.tsx`: the initial password of a new user.
- `settings/PresentationNetworksPanel.tsx`: write-only network secrets.

## Adaptive frames

`native-presentation/AdaptiveWorkflow.tsx` is the one adaptive frame. It shows
a workflow embedded in a native presentation, as a bottom drawer at phone
width, and otherwise as a dialog, a wide dialog, or a side sheet. The package
review, Add custom repository, the Player update deployment, the release
details, and the deployment details use it.

`content/DataSourceCreateFlow.tsx` keeps its own frames. Each step draws its
own heading, Back, and Close controls, so the shared header would show them
twice.

## Device verification

Simulator and browser tests do not qualify a presentation. Each new native
sheet and result picker needs a check on a physical iPhone and iPad. Check
dismissal, the keyboard, VoiceOver, Dynamic Type, and the result on the main
page. Record the check in the pull request.

[iOS adaptive presentations qualification](records/ios-adaptive-presentations.md)
holds the checklist for the current presentations and the status of each
check.
