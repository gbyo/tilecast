---
title: "Move an existing signage fleet to a self-hosted server"
description: "Inventory a current digital signage installation, export content and stage a reversible migration to Tilecast."
---

Move one display at a time before changing the whole signage fleet. The existing system provides a useful reference for the content, schedules and hardware your replacement needs to support.

## Inventory what is running

Record each display's location, orientation, current player device, operating system and normal content. List schedules, access responsibilities and integrations. Check whether the existing Player belongs to you and can run compatible software; a locked vendor appliance may require replacement.

Export original media and the intended schedule information using your current system's supported tools. Preserve the source files and configuration you are permitted to retain. Tilecast does not automatically import arbitrary vendor playlists, accounts or layouts.

## Recreate one presentation

Install [Tilecast Server](../../installation/) on a supported host. Recreate a representative Playlist or Layout, including timing, fit and audio. Configure the screen's fallback and any recurring schedule.

Pair a pilot Player that can be switched back to the old arrangement if necessary. Compare its output with the previous display over a normal day. Test restart, loss of connectivity and a newly published change.

## Stage the cutover

Move screens in groups that share content or a site. Keep the old configuration or hardware available until the new setup is verified. Do not cancel an existing service or erase an original device until you have exported the content you need and confirmed the replacement is working.

Create individual Studio accounts for the new deployment rather than reusing vendor credentials. Verify and download a server backup before expanding the fleet.

Record which screens have moved, which remain and who can resolve a failure at each location.

- [Choose compatible Players](../choose-a-signage-player/).
- [Check production readiness](../../setup/production-readiness/).
