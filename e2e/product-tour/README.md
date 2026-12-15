# Homepage product tour

The tilecast.org homepage replays real Tilecast Studio sessions. They are DOM
recordings made with [rrweb](https://github.com/rrweb-io/rrweb), not video or
screenshots. Playwright drives Studio on a Demo Mode Server, and rrweb records
the DOM, styles, fonts, scrolling, and pointer movement. The `create` chapter
uses the `northward` scenario and the others use the `ninety-six` showcase.

```sh
make demo                     # or any disposable Demo Mode Server
make record-product-tour      # TILECAST_E2E_BASE_URL selects another address
npm run docs:build
```

To record one chapter, name it. The manifest keeps the capture time and commit
of the others:

```sh
make record-product-tour CHAPTER=create
```

Each chapter (`overview`, `create`, `schedule`, `manage`) is recorded once in
the light Studio theme and once in the dark theme. Every chapter resets its
scenario and waits until each simulated Edge Player has connected and reported
its history. Chapters that use the showcase open its Layouts once (Studio stores
their previews). Then `record.spec.ts` records the scripted workflow.

Packaging (`recorder.ts`) makes each recording self-contained. It downloads
every URL of the demo Server with the recording session, re-encodes large
images as WebP, stores them under a content hash in
`apps/docs/public/product-tour/assets/`, and rewrites the URLs. It fails if a
Server URL, a device credential, the session cookie, or the CSRF token remains.
`manifest.mjs` then writes `manifest.json`, records the commit and capture
time, removes unreferenced assets, and checks every reference again.

Targeted adapters keep the replay faithful:

- The recorder starts at document load, so it sees the fonts Studio registers
  through the FontFace API. They are recorded as `@font-face` rules, because a
  font that rrweb adds to the replay frame can load without being drawn. The
  chapter is cut at a fresh full snapshot.
- Watch Live streams multipart JPEG into an `<img>`, which a DOM recording
  cannot carry. A mirror image receives the first frame at once and later
  frames a few times a second, and those frames become ordinary assets. The
  stream's own image has no source in the replay and is hidden there.
- Focus is not part of the DOM. The recorder marks the focused text field
  with `data-tour-focus`, and the director marks the time-field segment it
  types with `data-tour-segment`. A style sheet in the recording draws the
  focus ring and the highlighted segment.
- rrweb follows the pointer with `mousemove`. The Layout canvas cancels
  `pointerdown` to drag and resize, so the browser sends no `mousemove` until
  the button is released. The recorder records those pointer moves as rrweb
  mouse samples, so the replayed cursor stays on the layer it drags.
- A drag is one continuous pointer move with minimum-jerk timing, and every
  drag target is a point the layer reaches: the editor stops a layer at the
  canvas edge and moves it on a 10 px grid, and a pointer that runs past
  either would leave the layer behind. While a button is held, Studio redraws
  the dragged layer about every other pointer sample, so packaging moves each
  sample to the time of the redraw that shows it and drops the ones between.
  The replay draws the cursor without a transition.
- Popups animate in from a starting style that Studio removes on the next
  frame. `paceEntrances` moves each removal at least three frames after the
  event before it, so the replay paints the entrance.

The director types a time the way a person does in a browser time field:
one segment at a time, so every keystroke leaves a complete time. Do not
select and retype a time field; the field blanks while it is incomplete.

The showcase's last day has fixed outages and playback errors (see
`docs/demo-mode.md`). The `overview` chapter finds them in the uptime report
and moves the pointer to them, so the chart tooltip shows real downtime.

The recording browser bypasses Studio's Content Security Policy only to inject
the recorder. The homepage replays inside rrweb's sandboxed iframe without
scripts, with pointer events disabled, so recorded Studio cannot run code,
make requests to a Server, or navigate the visitor.

The first frame of each recording is saved as the chapter poster in
`apps/docs/src/assets/product-tour/`. Posters reserve the stage size, show
before the replay loads, and are the tour without JavaScript.

Regenerate the recordings when Studio's UI changes. Review each chapter on the
homepage in both themes and at a phone width before you commit.
