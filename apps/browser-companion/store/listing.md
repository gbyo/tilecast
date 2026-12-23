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
The Tilecast Browser Companion adds live previews, snapshot history, and Watch Live to Tilecast Browser Player. With capture on, the player tab sends a picture of itself to your Tilecast Server, and Tilecast Studio shows it for that Screen.

Set it up on the display
1. Open the Browser Player page.
2. Open the Companion from the toolbar and select Connect.
3. Approve the browser's permission prompt for your Tilecast address.

Capture then starts and stays on while the player is connected, including after the page reloads. After the tab closes or the browser restarts, open the Companion on the player tab once to start it again.

The Companion works on the /player/ pages of the Tilecast addresses you connect. Images and streams go to your Tilecast Server over the player's connection. To remove an address, open the Companion and select Disconnect.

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

| Permission                 | Justification                                                                                                                                                                                                                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                  | Stores the Tilecast addresses the user connected and the state of each connection. Whether capture is on is kept in session storage, which the browser clears on restart.                                                                                |
| `scripting`                | Registers the bridge content script on approved Tilecast addresses, under /player/* only, after the user approves that address, and runs it once in the open player tab so the page connects without a reload. No content script is declared statically. |
| `activeTab`                | Reads the address of the tab in front when the user opens the popup, so the popup can offer to connect that one Tilecast address.                                                                                                                        |
| `tabCapture`               | After the user opens the popup on a connected player tab, gets a stream ID for that tab, with that same tab as the consumer, and again when that page reloads. The player page sends the picture to the user's own Tilecast Server.                      |
| Host permission (optional) | Requested at run time for one Tilecast address at a time, the self-hosted server the user enters, when the user selects Connect this player. The address is the user's own, so it can't be listed in the manifest.                                       |

**Remote code:** No, I am not using remote code. All code is bundled in the package.

**Data usage:** Tick **Website content**. The extension itself transmits nothing, but the capture it enables sends images of the player tab to the server at the approved Tilecast address, which the user operates. Tick nothing else.

Certify all three statements: data is not sold to third parties, not used or transferred for purposes unrelated to the single purpose, and not used to determine creditworthiness or for lending.

**Privacy policy URL:** https://tilecast.org/privacy/#tilecast-browser-companion

## Distribution

**Visibility:** Public, or Unlisted if only installations you support should find it.

**Regions:** All regions.

After the first publication, add the store link to step 1 of
`apps/docs/src/content/docs/players/browser-companion.mdx`.
