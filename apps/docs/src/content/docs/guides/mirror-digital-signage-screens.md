---
title: "Show the same content on multiple TVs"
description: "Use a Tilecast Display Group to share a presentation and playback position across several screens, and test synchronization limits."
---

Use a Display Group when several televisions should show the same full presentation. Each display still needs a compatible Player and network access. You do not need to make a separate copy of the Playlist for every screen.

## Choose Mirror or Span

| Mode   | Result                                           |
| ------ | ------------------------------------------------ |
| Mirror | Each display shows the complete presentation.    |
| Span   | Each display shows one panel of a larger canvas. |

For three TVs above a counter showing the same menu or announcements, Mirror is normally the intended mode. If each television shows a different menu category, keep the displays separate or use a properly planned Span wall only if you want one shared canvas.

## Prepare the group

Follow [Manage Display Groups](../../screens/display-groups/) to create a group, add the paired screens and select the published fallback presentation. Leave **Mirror** selected under the Display mode.

Choose one group-level schedule when the displays should change together. A screen belongs to only one Display Group at a time. Check which assignments or schedules will change before moving a screen out of an existing group.

## Test synchronization

Use a short video with a visible change or a Playlist with contrasting items. Watch all the displays through several transitions. Tilecast aligns group playback to a shared timeline, but it is not hardware genlock. Differences in display processing, decoder performance and refresh rate can still be visible.

Disconnect one Player and reconnect it during playback. Check that it rejoins the current group presentation. For a production installation, verify playback with the media formats and hardware you plan to use.

If the screens must show different messages, use separate presentations and targets rather than trying to force synchronization across unrelated content.

- [Build a Span video wall](../../screens/span-video-walls/).
- [Understand playback selection](../../screens/explain-playback/).
