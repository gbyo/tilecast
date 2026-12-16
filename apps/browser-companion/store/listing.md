# Chrome Web Store listing

Text and answers for the Chrome Web Store Developer Dashboard. Keep them in
step with `manifest.json`, the README permission table, and the
[privacy page](https://tilecast.org/privacy/#tilecast-browser-companion).

## Package

Build the upload archive from the repository root:

```sh
npm run package --workspace @tilecast/browser-companion
```

The archive is `apps/browser-companion/release/tilecast-browser-companion-<version>.zip`,
with `manifest.json` at its root. Each upload needs a higher `version` in
`manifest.json` than the last published one.

To regenerate the icons and the artwork below after a logo or popup change,
build, then run `npm run store:assets --workspace @tilecast/browser-companion`.

## Store listing

**Name:** Tilecast Browser Companion (from the manifest)

**Summary:** from the manifest `description`.

**Category:** Tools

**Language:** English

**Description:**

```text
The Tilecast Browser Companion is an optional extension for displays that run Tilecast Browser Player. It lets the player tab send its own picture to your self-hosted Tilecast Server, so Tilecast Studio can show live previews, snapshot history, and Watch Live for that Screen.

How it works
1. Open the Browser Player page on the display.
2. Open the Companion from the toolbar and select Connect this player. Approve the browser's permission prompt for that one Tilecast address.
3. Reload the player page.
4. Select Turn on capture while the player tab is in front.

Capture shows the player tab only: never other tabs, other windows, or the browser's own controls. It stops when the page reloads or navigates, the tab closes, the browser restarts, or you turn it off. Studio can't turn capture on remotely.

The Companion runs only on the /player/ pages of the Tilecast addresses you approve. It collects no data, uses no analytics, and sends nothing to the Tilecast project. Images and streams go only to your own Tilecast Server, over the player's existing connection.

Browser Player works without the Companion. Removing it never stops playback.

Tilecast is open-source, self-hosted digital signage: https://tilecast.org
```

**Store icon:** `icons/icon-128.png`

**Screenshot:** `store/screenshot-1280x800.png`

**Small promo tile:** `store/promo-tile-440x280.png`

**Official URL / homepage:** https://tilecast.org/players/browser-companion/

**Support URL:** https://github.com/gbyo/tilecast/issues

## Privacy practices

**Single purpose:**

```text
Lets a Tilecast Browser Player tab, on a Tilecast address the user approves, capture its own tab so the user's self-hosted Tilecast Server can show previews and Watch Live of that display.
```

**Permission justifications:**

| Permission                 | Justification                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `storage`                  | Stores the Tilecast addresses the user connected and the state of each connection. Whether capture is on is kept in session storage, which the browser clears on restart.                                          |
| `scripting`                | Registers the bridge content script on approved Tilecast addresses, under /player/* only, after the user approves that address. No content script is declared statically.                                          |
| `activeTab`                | Reads the address of the tab in front when the user opens the popup, so the popup can offer to connect that one Tilecast address.                                                                                  |
| `tabCapture`               | After the user selects Turn on capture in the popup, gets a stream ID for the player tab, with that same tab as the consumer. The player page sends the picture to the user's own Tilecast Server.                 |
| Host permission (optional) | Requested at run time for one Tilecast address at a time, the self-hosted server the user enters, when the user selects Connect this player. The address is the user's own, so it can't be listed in the manifest. |

**Remote code:** No, I am not using remote code. All code is bundled in the package.

**Data usage:** Tick **Website content**. The extension itself transmits nothing, but the capture it enables sends images of the player tab to the server at the approved Tilecast address, which the user operates. Tick nothing else.

Certify all three statements: data is not sold to third parties, not used or transferred for purposes unrelated to the single purpose, and not used to determine creditworthiness or for lending.

**Privacy policy URL:** https://tilecast.org/privacy/#tilecast-browser-companion

## Distribution

**Visibility:** Public, or Unlisted if only installations you support should find it.

**Regions:** All regions.

After the first publication, add the store link to step 1 of
`apps/docs/src/content/docs/players/browser-companion.mdx`.
