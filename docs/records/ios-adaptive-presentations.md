# iOS adaptive presentations qualification

Status: **not qualified.** No physical iPhone or iPad check was done. The
simulator UI tests were not run. Do not describe these presentations as
qualified until the checks in [Device checklist](#device-checklist) pass on a
physical iPhone and a physical iPad.

This record covers the stacked pull requests #2331 to #2336 (December 2026).
The contracts are [iOS app](../ios-app.md), the
[native presentation ADR](../adr/ios-native-presentations.md), and the
[presentation inventory](../ios-presentation-inventory.md).

## Changes in the stack

| Pull request | Change                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #2331        | The `presentationWorkflows` capability: bounded input, one typed result, the `presentation/ended` outcome, and the primary and Cancel header. The playlist picker sheet. |
| #2332        | Plain confirmations show as native alerts through `useConfirm`.                                                                                                          |
| #2333        | `AdaptiveWorkflow` is the one adaptive frame for shared workflow forms.                                                                                                  |
| #2334        | The content picker and the data source picker sheets. Studio receives the native Cancel action.                                                                          |
| #2335        | The remaining command menus use `ActionMenuButton` and its touch drawer.                                                                                                 |
| #2336        | A UI test for a result picker against the fixture Studio server, and this record.                                                                                        |

## Evidence

Each pull request names the exact checks that ran on its own commit. In
summary:

- The dashboard Vitest suite ran in full on each pull request. It includes the
  bridge protocol fixtures, the result registry, the open-for-result hook, and
  the native picker tests that use a fake host (`src/test/nativeResultHost.tsx`).
- `swift test` in `apps/ios/TilecastKit` ran on #2331 and #2336. It covers the
  protocol decoder, the presentation coordinator queue, the readiness
  timeout, and the result relay.
- `xcodebuild build-for-testing` for the generic iOS Simulator ran on #2336.
  It compiles the app, `TilecastHostTests`, and `TilecastUITests`.
- `apps/ios/scripts/check-architecture.sh` ran on #2331 and #2336.

These did not run:

- `TilecastHostTests` and `TilecastUITests`, including the new result picker
  tests. The only installed simulator runtime, iOS 27.1, refuses to create
  an iPhone or iPad device on the development Mac (`simctl` error 403,
  "Incompatible device"). Run them in CI or on a Mac that can create a
  device.
- Any check on a physical device.
- The public docs build.

## Device checklist

Do each check on a physical iPhone and a physical iPad, in light and dark
appearance. Record the device, the iOS version, the app build, and the Server
commit in the pull request that qualifies the stack.

| Surface                                                      | Checks                                                                                                                                                                                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Playlist picker (Layout editor, Campaigns, Fleet, Schedules) | The sheet opens once. The search field and the keyboard do not hide the list. Choose applies the playlist on the main page. Cancel and a swipe down change nothing. A removed playlist shows the "no longer available" message. |
| Content picker (Layout editor, Quick Present, Widget media)  | Upload from Photos and Files in the sheet. A swipe down is refused while an upload runs, and Cancel asks first. Add returns the selection. Create Widget closes the sheet and opens the Widget flow on the main page.           |
| Data source picker                                           | The compact sheet lists only the sources the field accepts. "No source" and Connect work. The sheet does not refetch the main page when it closes.                                                                              |
| Native confirmations                                         | A plain confirmation shows a native alert. The destructive button has the destructive style. Cancel changes nothing. An alert over a sheet shows above the sheet.                                                               |
| `AdaptiveWorkflow`                                           | The Player update deployment opens in a native sheet. At phone width, the package review and Add custom repository open as a bottom drawer above the keyboard and the home indicator.                                           |
| Action drawers                                               | Each menu that #2335 moved opens a drawer on an iPhone. On an iPad with a trackpad, it opens an anchored menu. Each command runs once.                                                                                          |
| Busy and queue                                               | Open a picker while another sheet closes. The second sheet opens after the first one has gone, and Studio does not show a web dialog behind it.                                                                                 |
| Accessibility                                                | VoiceOver reads the sheet title, the Cancel control, and the primary action label. Focus moves into the sheet and back to the trigger. Use the largest Dynamic Type size and a right-to-left language.                          |

## Compatibility

Studio and the app negotiate `presentationWorkflows`. An older app does not
announce it, so Studio shows its web dialogs. An older Studio does not
announce it, so the app refuses input and results, and it sends no result
value. The browser keeps the web dialogs.

## Decisions that differ from the plan

- The playlist editor keeps the web content picker and the web playlist
  picker, because it keeps the picker open while an add runs. Screen playback
  keeps the web playlist picker, because it shows compatibility guidance.
- A busy host is reported as an error reply with reason `busy`, not as a
  separate message.
- The deployment cancel, the release purge, and the Screens command dialogs
  stay web dialogs, because they stay open with a pending or error state.
- `DataSourceCreateFlow` keeps its own frames, because each step draws its
  own heading, Back, and Close controls.
- The content picker is not read-only, because it can upload. The main page
  refetches when it closes.
- A data source field with more than 300 sources keeps the web dialog,
  because the input limit is 16 KiB.
- The Layout editor menus stay `DropdownMenu`, because they edit the page
  draft.
