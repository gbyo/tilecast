---
title: "Loop a video on a TV without leaving a computer open"
description: "Prepare a downloadable video Playlist for continuous playback, with audio and restart checks."
---

For a video that should repeat throughout the day, use a Playlist with one video. The Player runs on the display or its attached device, so the computer you use to upload the video does not need to remain open in Studio.

## Prepare the file

Export the video at a resolution and frame rate appropriate for the display. Tilecast accepts several video containers and prepares a compatible playback variant. See [Upload and organize media](../../media/) for supported formats and the default processing ceiling.

If the original video is several hours long, consider whether the display actually needs that entire file. Long files take more time and storage to prepare and download. Check that the exported version contains all required captions and that its sound is appropriate for the location.

## Create the loop

Create a [standard Playlist](../../playlists/) containing the Ready video. Check the item's fit, trim, audio and delivery options. A video advances when it ends or reaches its configured trim point, and a standard Playlist loops through its items.

Use downloaded delivery when the video must remain available during an outage. Publish the Playlist and assign it as fallback, or use a schedule if it should run only during specified hours.

## Watch the transition

Watch the end of the video and the start of the next loop on the actual Player. A file designed to loop should end in a state compatible with its first frame. Test any required gapless appearance rather than assuming every decoder and file will produce the same transition.

Restart the device, check that it resumes the intended presentation and test disconnected playback once the file is prepared. If it cannot decode smoothly, try a less demanding export and check the Player's reported health.

- [Choose a media format](../prepare-signage-media/).
- [Test automatic startup](../automatic-startup/).
