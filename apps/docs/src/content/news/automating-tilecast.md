---
title: "Automating Tilecast"
description: "A command-line tool, personal access tokens and an MCP server for scripts and AI assistants."
publishedAt: 2026-09-27T18:04:59Z
historical: true
category: announcement
topics: ["automation", "security"]
cover:
  image: "../../assets/news/automating-tilecast.webp"
  alt: "Abstract artwork: five evenly spaced blue and pale blue lines of different lengths, the last one followed by a small coral block."
---

Some Tilecast work repeats: approving a batch of new screens, publishing the same playlist change every Monday, checking which displays are offline before the first bell. In Studio, that means the same clicks every time.

The `tilecast` command-line tool works with your Server from a terminal or a script. Sign in with `tilecast auth login`, which opens Studio in your browser and completes an OAuth sign-in, so the tool never sees your password. From there you can list and inspect screens, publish playlists, approve or reject pairing requests, and work with schedules, plugins, settings, tokens and activity.

For scripts that run unattended, create a personal access token. Each token has a read, write or admin scope. The scope is a ceiling on top of your account's role and screen access: a token can never do more than your account can, and a read token can't change anything.

Tilecast also includes an MCP server, so an AI assistant that supports the Model Context Protocol can work with your installation. Its tools cover tasks such as listing screens, publishing a playlist, approving a pairing request and summarizing activity. Start it with `--read-only` to allow looking without changing anything. Sensitive actions ask for confirmation.

The audit log records which tool made each change, so you can tell a change from the command line apart from one made in Studio.

[Command-line tool](/integrations/cli/) · [MCP server](/integrations/mcp/) · [Personal access tokens](/integrations/personal-access-tokens/)
