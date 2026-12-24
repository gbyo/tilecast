---
title: Privacy
description: What tilecast.org and the Tilecast software collect, and what they don't.
lastUpdated: true
---

This page covers two things: the Tilecast documentation site at tilecast.org, and the Tilecast software you install yourself.

## This website

tilecast.org is a static site hosted on GitHub Pages. It doesn't have accounts, forms, comments, or advertising.

- **Website analytics.** tilecast.org uses [Google Analytics 4](https://analytics.google.com/) and [Microsoft Clarity](https://clarity.microsoft.com/) to improve the website and documentation, not for advertising. Google Analytics measures page visits and engagement, along with browser, device, and approximate location information.

  Microsoft Clarity measures visits, clicks or taps, scrolling, device and browser information, and session replays. Clarity masks input fields and drop-down menus in all masking modes and masks other sensitive content by default; masked content is not uploaded to Clarity. Microsoft currently retains playback data for 30 days and click and heatmap data for 9 months; favorited or sampled recordings can also be retained for up to 9 months. See Microsoft's documentation on [masking](https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-masking) and [data retention](https://learn.microsoft.com/en-us/clarity/setup-and-installation/data-retention).

If Cloudflare identifies your connection as being in the United States, Google Analytics is on by default and Microsoft Clarity is off until you choose **Allow analytics**. Elsewhere, or if the country lookup is unavailable, both services are off until you allow them. The site checks the country code from Cloudflare's same-origin diagnostic endpoint; it does not retain or forward the IP address returned by that endpoint. You can decline both services or change your choice on this page at any time. A browser Global Privacy Control signal turns both services off. Neither service loads on the Setup Advisor at `/setup/`. The advisor uses a URL fragment to save answers, which is not sent in HTTP requests. Older shared links may contain answers in their query string, which the hosting service can receive when the page is requested. Analytics services are not included in Tilecast Server, Tilecast Studio, or Tilecast Player, and the Tilecast project does not associate analytics sessions with Tilecast accounts or self-hosted installations.

- **Cookies and browser storage.** When enabled, Google Analytics and Microsoft Clarity may use cookies and similar browser technologies to measure visits and sessions. Your analytics preference and theme choice are stored locally in your browser.
- **Search runs in your browser.** The search index is downloaded with the page assets, and queries are matched on your device. They aren't sent to a server.
- **Third-party services.** When analytics are enabled, the site loads scripts from the corresponding providers and sends usage data to them. Other site assets such as fonts and documentation images are served with the site rather than loaded from third-party asset hosts, with one exception: in the Studio demo, making a Layout from a template loads that template's Google Fonts from the jsDelivr content network, which then receives your IP address and browser details. For more information, see the [Microsoft Privacy Statement](https://privacy.microsoft.com/en-us/privacystatement) and [Google Privacy Policy](https://policies.google.com/privacy).

GitHub serves the site, so GitHub receives your IP address and browser details when you load a page, and it may keep server logs. The Tilecast project doesn't get access to those logs. GitHub describes its own practices in the [GitHub privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

Links to github.com, including the repository and its releases, take you to GitHub, which applies its own policies.

## The Tilecast software

Tilecast is self-hosted. Tilecast Server, Studio, and Players run on hardware you control, and their data stays there: accounts, media, screens, schedules, and activity records are stored in your installation's PostgreSQL database and media volume. The Tilecast project does not host your installation or receive its content. Optional Mosaic reporting is the exception described below.

Your organization decides who can see that data and how long it's kept. If you run Tilecast for other people, such as students, patrons, or staff, you are responsible for telling them what your installation records. See [Activity](../operations/activity/) and the retention settings in Studio for what is kept and for how long.

Features that connect to outside services include:

- **Player updates.** **Sync from GitHub** in **Settings** > **Player updates** makes your server contact github.com to list and download signed Player releases. GitHub sees your server's IP address, as it would for any download. You can upload releases by hand instead. See [Update Tilecast Player](../administration/player-updates/).
- **Content you add.** Websites, data sources, and streams you configure are fetched from the addresses you give. Those services see requests from your server or displays and apply their own policies.

### Mosaic reporting

Mosaic is optional usage and reliability reporting. Nothing is sent until an administrator explicitly chooses to share. In **Settings** > **System**, administrators can choose installation statistics (versions, platforms and screen counts), reliability and performance, and feature usage. The latter two require installation statistics. Administrators can preview the report, change their choices, stop sharing, or request deletion of retained installation-level reports. Deployment operators can disable Mosaic with `TILECAST_MOSAIC_DISABLED=true`.

Reliability reports include aggregate counts of known failure codes and recovery reasons, not raw errors or logs. Linking these Activity counts to the producing Player release requires acceptance of the updated Mosaic policy (version 3). Until then, existing consent for family-level diagnostic counts remains in effect. The expanded reporting window starts only after an administrator accepts the new policy.

Tilecast Server sends bounded aggregate reports to `https://mosaic.tilecast.org` over HTTPS, normally once a day. Players do not contact Mosaic. Reports use a randomly generated reporting identifier and signing key; they do not contain account details, screen names, content, URLs, addresses, logs or hardware serial numbers. The collector runs on Cloudflare and uses client IP addresses for rate limiting but does not store them in its database. Latest installation snapshots are retained for 30 days after last contact and reliability windows for 7 days. A short-lived record of the retired random reporting identifier prevents in-flight reports from recreating deleted data and is removed after one full UTC day. Project-level aggregates may remain after deletion; public statistics suppress small groups. See the [Mosaic data inventory and reporting contract](https://github.com/gbyo/tilecast/blob/main/docs/mosaic.md).

### Tilecast Browser Companion

The Tilecast Browser Companion is an optional Chrome and Microsoft Edge extension for displays that run Browser Player. It collects no data and sends nothing to the Tilecast project or to any other service. It doesn't use analytics or load remote code.

The extension stores, in the browser's own extension storage, the Tilecast addresses you connect it to and the state of each connection. It runs only on the `/player/` pages of the addresses you approve, one address at a time.

When someone at the display connects the Companion, the player page captures its own tab, and only that tab. It sends still images and, while someone in Studio has Watch live open, a live stream to your own Tilecast Server over the player's existing connection. Your Server shows them to the Studio users who can see that Screen and keeps snapshots only when snapshot history is on. Image and stream frames don't pass through the extension. Capture starts automatically when Chrome allows it and the Companion attempts to resume it after a same-origin reload. Capture can stop after three automatic grant attempts; opening the Companion popup on the player tab retries it. It stops when you disconnect, the tab closes, the tab goes to another address, or the browser restarts. See [Connect the Browser Companion](../players/browser-companion/).

If you put Tilecast behind a service such as Cloudflare Tunnel, that service handles your traffic under its own terms.

## Contact and changes

Questions about this page can go to the project's [GitHub issues](https://github.com/gbyo/tilecast/issues). To report a security problem, follow [SECURITY.md](https://github.com/gbyo/tilecast/blob/main/SECURITY.md) instead of opening a public issue.

If this page changes, the change appears in the repository history and the "Last updated" date above.
