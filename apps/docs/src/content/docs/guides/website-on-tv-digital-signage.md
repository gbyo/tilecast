---
title: "Display a website on a TV without keeping a laptop connected"
description: "Show a web page fullscreen or inside a Tilecast Layout, with reload settings, browser compatibility and offline limits."
---

A Website App lets a Tilecast Player load a web page directly on the display. The laptop used to configure the screen does not have to remain connected to the TV.

## Prepare a display-friendly page

Choose a page that works without a mouse or keyboard. For example, a public event page may need a separate fullscreen view with larger text and no navigation. Avoid pages that expose administrative controls or need a staff member to leave their private account signed in.

Check that the Player's network can reach the page and its resources. A page opening on your laptop does not establish that the Player can access it.

## Add the page

Follow [Add website content](../../website-content/) to create a **Website** Widget. Configure its reload behavior, zoom and what should happen if it cannot load. Keep allowed hosts limited to those needed by the page.

Use the Widget fullscreen in a Playlist or in a region of a published Layout. A website that refuses to load in Studio's preview frame may still render on the Player, so verify it on the device.

## Test unattended behavior

Check the actual screen after the page loads, after a reload and after a reboot. Verify automatic progression if the page is a slideshow. Test a brief network interruption and confirm that the configured failure behavior is appropriate.

The server does not download an offline copy of a Website App. If the page cannot be reached, keep downloaded content prepared and establish how the display will recover.

- [Troubleshoot Websites](../../troubleshooting/websites/).
- [Display a dashboard on a TV](../tv-dashboard/).
