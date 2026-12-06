---
title: "Bring your own fonts"
description: "Add Google Fonts or upload your own typefaces for Layouts and the Countdown Bar."
publishedAt: 2026-11-05T05:40:41Z
historical: true
category: announcement
topics: ["fonts", "layouts", "privacy"]
cover:
  image: "../../assets/news/bring-your-own-fonts.webp"
  alt: "Abstract artwork: five tall tiles growing from narrow to wide, four cobalt and one coral."
---

Signage often has to match everything else an organization prints: a school's athletics lettering, a library's posters, a church's weekly bulletin. Until now, Layouts offered a fixed set of fonts.

**Settings** > **Fonts** adds a font library. You can choose fonts from the Google Fonts catalog, or upload your own TTF or OTF files. When you upload a font, Tilecast asks you to confirm that you have the right to use it.

Fonts in the library appear in the Layout text picker, and the Countdown Bar can use them too.

Google Fonts reach your screens through your own Server. The Server gets fonts from a Fontsource mirror of the catalog and serves them to Studio and Players itself. Players download fonts like other content, verify them, and keep them for offline playback. Neither Studio nor any Player contacts Google.

If your Server shouldn't reach the catalog at all, set `TILECAST_FONT_CATALOG_ENABLED=false`. Fonts you upload still work.

[Read about fonts](/administration/fonts/)
