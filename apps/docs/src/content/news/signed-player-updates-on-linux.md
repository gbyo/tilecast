---
title: "Bringing signed Player updates to Linux"
description: "How the update pipeline expanded beyond Android."
publishedAt: 2026-07-20T23:07:27Z
historical: true
category: project-update
---

_From the project archive. Written retrospectively; the date above is the date of the development milestone (UTC)._

Before the first Linux Player release, the Player Updates pipeline handled Android APKs. Adding Linux required more than publishing an AppImage. Studio needed to find the release, the Server needed to represent the platform, and the Player needed to accept an update command.

The Linux update path uses signed AppImage releases published on GitHub. The Server imports their update metadata, and Studio shows Linux releases separately from Android releases.

This work makes it possible to manage Linux updates from the same installation that manages Android screens without treating both as interchangeable packages. It is part of the original Electron-based Linux Player, which predates the native Edge update system.

[Original development record](https://github.com/gbyo/tilecast/pull/202).
