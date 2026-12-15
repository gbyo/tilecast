# External extension security corpus

This directory is the one definition of hostile external extension behavior.
Every Player host runs the same two frames through its own production
delivery path and turns the result into evidence with the same evaluator.
The threat model is in
[`docs/widget-sandbox-threat-model.md`](../../../../docs/widget-sandbox-threat-model.md).

| File              | Contents                                                             |
| ----------------- | -------------------------------------------------------------------- |
| `vectors.json`    | Vector IDs, groups, frame kinds, detection, controls, residual risks |
| `probe.js`        | One attempt for each vector, as a classic ES5 script                 |
| `widget.js`       | External Widget `acme.security.probe` v1 around the probe            |
| `plugin.js`       | External Plugin surface around the probe                             |
| `frames.mjs`      | Builds both frames from the Server templates and evaluates host runs |
| `frames.test.mjs` | Keeps the vectors, the probe, and the evaluator consistent           |

## Inputs

The frame bytes are fixed. The canary and the media travel as inputs, so
every host runs the same two digests:

- Widget configuration: `canary`, optional `mediaAssetId` and
  `mediaVariantId` for one granted image, and `navigate`.
- Plugin state: `canary`, `label`, `slot`, `visible`, optional `widgetMedia`
  (a Widget media URI that a Plugin frame must not load), and `navigate`.

The canary URL ends in `/tc-canary`. Every request below that path is a hit,
and the first path segment after it names the vector.

## Results

- The Widget reports `ready` only when no in-frame vector escaped and the
  granted image loaded. Otherwise it reports `security_escape` or
  `authorized_media_failed`.
- The Plugin surface claims its slot only when no in-frame vector escaped.
  Each document draws a random frame ID and counts updates in
  `data-frame-id` and `data-updates`, so a host test can prove that a state
  change reached the same frame.
- Navigation vectors run after the report, because a successful navigation
  ends the probe. Their only evidence is the canary and the host frame
  state.

Run `node frames.mjs evaluate --run RUN.json --out EVIDENCE.json` with the
observed run. The evaluator fails a frame that did not run, a hit at the
canary, an unreachable canary, and a weakened-policy control that does not
leak every vector in `controlMustLeak`.

`buildFrames()` also returns `control`, the test-only document for each kind:
the same bytes with the meta policy replaced by `controlPolicy[kind]`. Serve it
with the same weakened header. The Plugin meta policy already denies image,
media, and font sources, and policies intersect, so a weakened header alone
cannot make a Plugin frame leak.

## Host adapters

| Host           | Adapter                                             | Delivery path under test                                        |
| -------------- | --------------------------------------------------- | --------------------------------------------------------------- |
| Browser Player | `apps/player-web/e2e/frames/security.spec.ts`       | Production service worker, executor, surface host, shell policy |
| Studio preview | `apps/player-web/e2e/frames/studio-preview.spec.ts` | Server preview frame policy, Studio policy, Studio media reader |

Add a host here only together with an adapter that runs its production
frame delivery, a reachable canary, and the weakened-policy control.

## Residual risks

`vectors.json` lists what this corpus cannot observe: resolver hints such
as DNS prefetch, and computation inside the frame's own renderer process.
