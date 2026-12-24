# Android Widget schema 3 qualification

Tilecast 1.7 adds component presentation schema 3 to the Android Player for
built-in Widgets. Schema 3 adds the `empty` policy (`render` or
`skip-eligible`). See [Widgets V2](../widgets-v2.md#version-terms) for the
version terms.

The Android Player does not have its own Widget renderer or playback state
machine. The shared Player Runtime decides when an empty Widget is skipped.
Player Core records the `widget-empty` evidence as `empty_content` Activity.
The Android host only reports the schemas and checks them at activation.

## What changed on Android

- The Android ready report and packaged profile take schemas 2 and 3 from the
  Widget contract that `widgetctl generate` writes. The renderer profile keeps
  only the baseline schema 1. A drift test on each host fails when a host
  reports other schemas than the generated contract.
- Activation refused schema 3 Widgets before this change. The reason was a
  limit from the time when the Kotlin Player did playback. The shared Runtime
  now owns the empty policy, so the limit was removed.
- The external Widget frame ABI (`widget.external-runtime@2`) has its own gate,
  `externalWidgetRuntime.qualified` in `apps/player-android/renderer-profile.json`.
  The production WebView channel, Kotlin ready report and native profile
  use this gate. The default WebView has no grant interceptor and always
  reports no frame support. Schema 3 does not enable external Widgets.

## Coverage

- Server tests check that a Player with schemas 1, 2 and 3 and no
  `widget.external-runtime` gets built-in schema 3 components with
  `skip-eligible`. A Player with schemas 1 and 2 gets the compatibility
  output. A Player without the frame ABI gets no executable Widget.
- Android native tests check that a v17 schema 3 component prepares with each
  `empty` policy, and that a v19 executable Widget stops at the frame ABI
  while it is not qualified.
- Kotlin tests check the ready report schemas, and that schema 3 alone never
  reports the frame ABI.
- The `widget-empty-policy` conformance fixture checks these cases:
  - A `skip-eligible` empty Widget gives its fullscreen slot to the next item
    and reports `widget-empty`.
  - A `render` empty Widget stays on screen.
  - A replacement with data shows the Widget again.
  - An all-empty playlist pauses for one lap and then tries again.
  - A synchronized group and a Layout zone keep their timelines.
- The `widget-catalog` conformance fixture shows each bundled Widget's
  `default` fixture as a schema 3 component under the Runtime CSP. It finds
  the Widgets from their manifests, so a new Widget needs no change in a
  host.

## Hosts

| Host                    | Evidence                                                                         |
| ----------------------- | -------------------------------------------------------------------------------- |
| Chromium reference      | All 23 fixtures completed locally on 2026-12-13                                  |
| Android emulator API 34 | The Android runtime conformance job in Extended validation, compared to Chromium |
| Edge (WPE WebKit)       | The WPE Runtime conformance CI job                                               |
| Windows (WebView2)      | The WebView2 conformance CI job                                                  |
| Android TV device       | Not run                                                                          |
| Google TV device        | Not run                                                                          |
| Fire TV device          | Not run                                                                          |

The emulator run qualifies the shared Runtime on the Android System WebView
of the emulator image. It does not qualify a device WebView version, the
hardware media decoders, or the memory limits of a TV device. Run
`widget-catalog` and `widget-empty-policy` on each device class before the
release.

## Problems that the catalog fixture found

The Progress, Chart, Agenda, Ticker and Timeline Widgets set dynamic values
through a `style` attribute. The Runtime CSP is `style-src 'self'`, so these
values did not apply on any Player: the progress bar had no fill, chart
legends had no colors, and the ticker speed and text scale did not change.
jsdom, Storybook and Studio do not enforce the CSP, so the Widget tests did
not find the problem. Lit's `styleMap` is not a fix, because its first render
writes the attribute.

The fix is in shared code:

- `cssProps` moved from the Runtime to `@tilecast/widget-kit`. It sets values
  only through the CSSOM.
- The five Widgets use `cssProps`.
- `widgetctl check` refuses a `style` binding in `runtime/` that does not use
  `cssProps`.

## External Widget execution

External Widget execution on Android is not qualified. The passive network
containment run in the
[Widget sandbox threat model](../widget-sandbox-threat-model.md) did not run
on the Android System WebView. Until the run passes, these rules apply:

- `externalWidgetRuntime.qualified` stays `false`.
- The Android Player does not report `widget.external-runtime@2`.
- The Server sends no executable Widget to the Android Player.
- Manifest preparation refuses an executable Widget.

External Plugin frames (`plugin.external-runtime@1`) have their own
qualification and do not change here.

## Update for Tilecast 1.7

Tilecast 1.7 removes `externalWidgetRuntime.qualified`. The Android Player
reports `widget.external-runtime@2` where its WebView proves the component
runtime, and `plugin.external-runtime@1` where the trusted Runtime runs. The
shared extension security corpus runs on Android WebView in Extended
validation, on an API 34 phone emulator and an API 34 Android TV emulator. See
[external Player plugins](../external-player-plugins.md#windows-and-android-enablement)
for the hardware runs that remain.
