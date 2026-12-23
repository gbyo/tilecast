# Tilecast native bridge schema

This package is the language-neutral contract between Tilecast Studio and a native host application, such as the Tilecast iOS app. It contains JSON only. Studio (TypeScript) and the iOS app (Swift) each validate against the same fixtures, so neither implementation is the normative protocol.

- `schema-v1.json` is the JSON Schema (draft 2020-12) for protocol version 1.
- `fixtures/messages-v1.json` is the shared corpus. Every implementation decodes each case and must reach the listed outcome.
- `icon-tokens.json` lists the semantic navigation icon tokens that hosts recognize.

Read `docs/ios-app.md` for the architecture this protocol serves.

## Transport

Studio calls the native host through one WebKit script message handler named `tilecastNative`:

```js
const reply =
  await window.webkit.messageHandlers.tilecastNative.postMessage(message);
```

Every message receives one reply. The native host sends a message to Studio by calling the single receiver function `window.tilecastNativeReceiver(message)`. The receiver returns `true` when it accepts the message. The host passes the message as a function argument and never builds script source from message content.

A host registers the handler only on its privileged Studio pages: the main page and the presentation page. Each bridge has a context, `main` or `presentation`, and refuses the other context's messages with `forbidden`. It refuses a message from a subframe, from a content world other than the page, or from any origin other than the configured Tilecast server.

## Envelope

```json
{ "version": 1, "id": "optional", "type": "navigation/state", "payload": {} }
```

- `version` is an integer. A receiver checks it first, and refuses a version it does not implement before it reads anything else.
- `type` names the message. An unknown type in a valid envelope is not an error: the receiver ignores it, and a native host replies `unknown_type`.
- `payload` is always an object.
- The envelope has no other properties. Payloads may gain optional properties in version 1. A receiver ignores properties it does not know.

A reply is `{ "version": 1, "ok": true, "payload": {} }` or `{ "version": 1, "ok": false, "error": { "code": "malformed" } }`. It echoes `id` when the message had one. Error codes are `malformed`, `unknown_type`, `unsupported_version` (with `supportedVersions`), `forbidden`, and `unavailable`.

## Version 1 messages

| Type                 | Direction        | Purpose                                                                |
| -------------------- | ---------------- | ---------------------------------------------------------------------- |
| `config/get`         | Studio to native | Ask for the host's protocol version and capabilities                   |
| `frontend/ready`     | Studio to native | Studio finished its host integration. Idempotent                       |
| `navigation/catalog` | Studio to native | A complete, localized snapshot of navigation destinations              |
| `navigation/state`   | Studio to native | The destination Studio resolved for the current location, and the path |
| `navigation/request` | native to Studio | Ask Studio to open a destination by its opaque identifier              |

The `config/get` reply payload is `{ "protocolVersion": 1, "capabilities": { "nativeNavigation": true } }`. A capability that is absent or not `true` is unavailable.

Destination and group identifiers are opaque. Only Studio knows what they mean. A native host never receives or derives a Studio path for routine navigation: it sends the identifier, and Studio resolves it with React Router. `navigation/state.path` is the location path without its query string, for diagnostics only. `activeDestinationId` is authoritative for native selection. A catalog with no groups means native navigation is not available now, for example on the sign-in page.

After Studio handles a `navigation/request`, it sends `navigation/state` even when the location did not change, for example because an unsaved-changes prompt stopped the navigation. The host uses that message to reconcile its selection.

### Resource context

A host that offers `resourceContext` (main page only) receives `navigation/state.resource`: the Studio resource the page shows, as `{ "type": "screen", "id": "…", "title": "Lobby north" }`. `null` means the page shows no resource to this account: it has none, or the Server refused or failed Studio's read. An absent `resource` means not known yet, for example while that read is pending, so a host never treats a slow read as a removed resource. The host uses it for system integrations such as Handoff, Quick Notes, and on-device search. It never selects navigation from it.

- Studio sends a resource only after its own authorized read of it returned, and sends `null` when that read fails. The resource is a name for the page, not an authorization: a host that opens it again goes through Studio and the Server.
- `type` is Studio's open resource vocabulary (`screen`, `screen-group`, `playlist`, `layout`, `schedule`, `data-source`, `widget`, `campaign`). A host ignores a type it does not integrate. `id` is unique within one installation only, so a host qualifies it with the installation before it stores or publishes it.
- The resource belongs to the path in the same message. A host refuses, as `malformed`, a resource without a path, an `id` that is not one whole path segment, a property the contract does not list, or a title that contains a Tilecast credential prefix. Studio applies the same rules and leaves out a resource that would fail them, so a bad resource never costs the host its navigation state.
- A same-location resource refresh is marked `resourceOnly: true`. It updates the resource without acknowledging pending native navigation. Actual route changes and explicit acknowledgements omit that flag, including when a request leaves the location unchanged.
- It carries no resource contents, HTML, URL, or credential.

### Full-page capture

A host that offers `fullPageCapture` (main page only) may ask a Studio that reported `fullPageCapture` in `frontend/ready` to lay its page out for a full-page screenshot. The host draws the document itself; no page content crosses the bridge.

| Type               | Direction        | Payload                                                                         |
| ------------------ | ---------------- | ------------------------------------------------------------------------------- |
| `capture/prepare`  | native to Studio | `captureId`                                                                     |
| `capture/prepared` | Studio to native | `captureId`, `outcome`, and either `width`, `height`, `visibleRect` or `reason` |
| `capture/end`      | native to Studio | `captureId`                                                                     |

- `ready` means the whole document now lays out in one flow, with no clipped scroll container, until `capture/end`. Sizes are CSS pixels; `visibleRect` is the part that was on screen, from the document's top left, and lies inside the document. No size exceeds 14400.
- `refused` carries a reason token: `unsupported`, `not-ready`, `too-large`, or `busy`. A host reads an unknown reason as `unsupported`.
- The host replies `ok` to `capture/prepared` only while that capture waits for it. It sends `capture/end` for every capture it began, even one Studio refused. Studio restores its layout on its own after a short time, so a host that goes away never leaves the page expanded.
- Studio decides which pages offer a capture. A page that may show a secret never does.

### Media drop targets

A host that offers `nativeMediaDrop`, alongside `nativeMediaIntake`, takes media that a person drags in from another app onto a Studio drop zone. When a drag that carries files from outside the page enters the zone, Studio sends `system/media-drop-target` with an opaque `requestId`, media kind hints, the optional `folderId` it chose, and `rect`: the zone's visible part in CSS pixels from the viewport's top left (no side over 8192). It sends nothing while `system/media-intake-status` reports the host unavailable.

- The host replies `ok` when it placed its own drop target over that rect. The drop then lands on the host's target, not the page, and the host uploads the items as one media intake for `requestId` into `folderId`. A drop delivered to the page itself uses the browser uploader; a stale acknowledgement cannot suppress it.
- The host removes the target when the drag leaves it, when the drag ends, or after a few seconds without the drag reaching it. Studio arms it again on the next `dragenter` with a fresh request ID.
- The result arrives as `system/media-intake-completed` for that `requestId`. An abandoned target reports `cancelled` with `uploadedCount: 0` while the originating document is still current; an accepted drop reports only its eventual intake result.
- No file data, path, or credential crosses the bridge, and `folderId` is a UUID or absent, never a path or a name.

The alert messages (`alert/present`, `alert/cancel`, and `alert/action`) need the `nativeAlerts` capability on both sides. Either page can present an alert, and the host reports the choice to the page that asked.

`navigation/chrome` tells the host when the page is a drill-in, with a title and the name of the page back leads to. The host then shows a native navigation bar, and its back button sends `navigation/back`. Neither message carries a path. A host that answers `unknown_type` to `navigation/chrome` leaves Studio with its own breadcrumbs.

The presentation messages (`presentation/*` and `navigation/open-path`) need the `nativePresentations` capability on both sides. Presentation paths are in the reserved `/__native/modal` tree. A host knows only that root. See `docs/ios-app.md`.

Result-bearing presentations need the `presentationWorkflows` capability on both sides:

- `presentation/open` may carry `input`, a JSON object of at most 16384 UTF-8 bytes, and `result`, a result type token. The host relays both unchanged in `presentation/show`. A host refuses them from a Studio that did not report the capability.
- `presentation/complete` is a presentation-page message with `presentationId` and `value`, a JSON object of at most 32768 UTF-8 bytes. The host accepts one result, and only for the active presentation that asked for a result and whose content is ready. Then the host dismisses the sheet.
- `presentation/ended` carries `outcome`: `completed`, `cancelled`, or `failed`. Only `completed` carries `resultType` and `value`. Studio reads an unknown outcome as `cancelled`.
- A header action with `role: "primary"` is the confirming action of the step. Header `navigation: "cancel"` dismisses a dismissible presentation. Otherwise the host reports the action id `cancel`, so Studio can ask before it discards changes.
- An error reply may carry a `reason` token. `busy` means that another presentation shows or is leaving. Studio then shows nothing of its own.

Input and results carry identifiers and options only. They never carry a credential, a password, a secret, a session value, or script. Both sides validate the shape, and Studio validates each value against the schema for its result type.

## System messages

Studio and the host negotiate a capability for each system feature.

| Type                            | Direction        | Pages              | Purpose                                                   |
| ------------------------------- | ---------------- | ------------------ | --------------------------------------------------------- |
| `system/haptic`                 | Studio to native | main, presentation | Standard system feedback for a semantic `feedback` value  |
| `system/share`                  | Studio to native | main, presentation | The system share sheet for `title`, `text`, and `url`     |
| `system/media-intake-status`    | Studio to native | main, presentation | Reply payload `{ "available": boolean }`                  |
| `system/media-intake`           | Studio to native | main, presentation | Choose media with system pickers. The host uploads it     |
| `system/media-intake-completed` | native to Studio | main, presentation | `requestId`, `outcome`, and `uploadedCount`. No file data |
| `system/file-export`            | Studio to native | main, presentation | Start, append, finish or cancel a bounded file export     |

The host offers `systemShare`, `systemHaptics`, `nativeMediaIntake`, `systemFileExport`, and `deepLinks` in the `config/get` reply. Studio reports `nativeMediaIntake` and `deepLinks` in `frontend/ready`, because it must handle the host's messages for them. A deep link reaches Studio as `navigation/open-path`.

- The `feedback` vocabulary is `selection`, `success`, `warning`, `error`, `start`, and `stop`. A host accepts a well-formed value that it does not know and performs nothing.
- A `url` in `system/share` is an absolute `http` or `https` URL without user information. A host refuses a URL, a title, or text that carries a credential, and a URL whose query or fragment names one.
- The bridge does not expose native credentials, cookies, CSRF or OAuth tokens, or native file paths. The explicit `system/file-export` integration alone carries user-requested export bytes, in acknowledged base64 chunks (256 KiB decoded per chunk, 8 GiB per file). It uses an opaque request id and a filename only. The host owns staging, cancellation, and sharing; a filename must be at most 200 UTF-8 bytes and cannot contain a path separator, control character, or leading dot.
- Toolbar actions and menu items may set `disabled` or `busy`. Absent values mean false; a disabled or busy action must not dispatch.

The `deepLinkPaths` list in the fixtures holds the paths that a deep link may and may not open. Both Studio and the host run it.

## Icons

`icon` is advisory. A host maps the tokens in `icon-tokens.json` to its own symbols and shows a generic icon for any other token. Studio can use a new token without a host release.

## Compatibility

- Add an optional payload property, a message type, or an icon token in version 1.
- Removing a property, changing its meaning, or making it required needs version 2.
- Changing this package selects the dashboard and iOS CI jobs.
