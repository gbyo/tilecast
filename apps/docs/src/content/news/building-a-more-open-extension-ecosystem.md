---
title: "Building a more open extension ecosystem"
description: "Installable packages, a Plugin Store and a curated catalog for extensions built outside Tilecast."
publishedAt: 2026-10-07T17:08:16Z
historical: true
category: project-update
topics: ["plugins", "extensions"]
cover:
  image: "../../assets/news/building-a-more-open-extension-ecosystem.webp"
  alt: "Abstract artwork: a grid of empty outlined blue tiles, with one solid yellow tile arriving at its edge."
---

Bundled plugins ship with Tilecast and are reviewed with it. That works for the features we maintain, but anyone else who wants to extend Tilecast has to change Tilecast itself.

We've built the groundwork for extensions that are developed and distributed separately. A package is described by a `tilecast.package.json` file and distributed as an OCI artifact, the format container registries use. When you install a package, Tilecast pins it to an exact digest, so the version that runs is the version you chose. If an installation fails partway through, the installer rolls it back.

Packages can contribute two kinds of behavior so far. External Widgets run in a sandboxed frame, and Studio can preview them; running them on Players is still being qualified. Server behavior runs in a WebAssembly runtime, where a package can run background jobs, make HTTPS requests only to the hosts it declares, and store its own data.

Studio has a new Plugin Store with **Installed** and **Explore** views. Explore reads a curated catalog kept in the Tilecast repository. Listings are added through reviewed pull requests, and your Server fetches and caches the catalog. A listing means a package was accepted into the catalog. It isn't a security audit.

The catalog is empty for now. This work puts the pieces in place so the first packages can be listed when they're ready.

[About the marketplace](/operations/marketplace/) · [Building external packages](/developers/external-packages/)
