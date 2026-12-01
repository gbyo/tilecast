# Homepage product tour

The tilecast.org homepage replays real Tilecast Studio sessions. They are DOM
recordings made with [rrweb](https://github.com/rrweb-io/rrweb), not video or
screenshots. Playwright drives Studio on a Demo Mode Server seeded with the
`ninety-six` showcase, and rrweb records the DOM, styles, fonts, scrolling,
and pointer movement.

```sh
make demo                     # or any disposable Demo Mode Server
make record-product-tour      # TILECAST_E2E_BASE_URL selects another address
npm run docs:build
```

Each chapter (`overview`, `create`, `schedule`, `manage`) is recorded once in
the light Studio theme and once in the dark theme. Every chapter resets the
showcase, waits until each simulated Edge Player has connected and reported its
history, opens the showcase Layouts once (Studio stores their previews), and
then records the scripted workflow in `record.spec.ts`.

Packaging (`recorder.ts`) makes each recording self-contained. It downloads
every URL of the demo Server with the recording session, re-encodes large
images as WebP, stores them under a content hash in
`apps/docs/public/product-tour/assets/`, and rewrites the URLs. It fails if a
Server URL, a device credential, the session cookie, or the CSRF token remains.
`manifest.mjs` then writes `manifest.json`, records the commit and capture
time, removes unreferenced assets, and checks every reference again.

Two targeted adapters keep the replay faithful:

- The recorder starts at document load, so it sees the fonts Studio registers
  through the FontFace API. The chapter is cut at a fresh full snapshot.
- Watch Live streams multipart JPEG into an `<img>`, which a DOM recording
  cannot carry. A mirror image receives the stream's frames a few times a
  second, and those frames become ordinary assets.

The recording browser bypasses Studio's Content Security Policy only to inject
the recorder. The homepage replays inside rrweb's sandboxed iframe without
scripts, with pointer events disabled, so recorded Studio cannot run code,
make requests to a Server, or navigate the visitor.

The first frame of each recording is saved as the chapter poster in
`apps/docs/src/assets/product-tour/`. Posters reserve the stage size, show
before the replay loads, and are the tour without JavaScript.

Regenerate the recordings when Studio's UI changes. Review each chapter on the
homepage in both themes and at a phone width before you commit.
