---
title: "Prepare images and videos for digital signage"
description: "Choose image dimensions, video formats and playback settings that fit the display and available hardware."
---

Prepare media for the least capable Player that will use it. A file that opens in a desktop editor may exceed a Player's processing or decoding limits.

## Choose image dimensions

For a fullscreen Full HD landscape display, 1920 × 1080 is a useful starting canvas. For portrait, reverse the dimensions to 1080 × 1920. Use the actual display proportions when they differ. A 4K canvas does not require every small Layout element to be a 4K image.

Export photographs in a suitable compressed image format. For posters with fine type or flat graphics, compare the readability of the export at the display's real resolution. Keep originals so you can export again if the orientation changes.

## Prepare video

Tilecast's conservative playback format is MP4 with H.264 video and AAC-LC audio. The default server processing ceiling is 1920 × 1080 at 60 frames per second. The administrator can change that profile, but a larger resolution or frame rate still has to be decoded by each Player.

Tilecast accepts several input containers, including MOV, WebM and MKV, subject to the server being able to process their contents. See [Upload and organize media](../../media/) for the current formats and processing behavior.

Choose a frame rate and resolution the hardware can sustain. Remove unused audio or mute it in the Playlist when the screen should be silent.

## Check the prepared result

Wait until the asset is Ready. Preview the presentation and watch it on the least capable planned Player. Check fine text, crop, dropped or uneven frames and transitions. If asset processing fails, inspect the error before trying again.

- [Calculate a screen's dimensions and design canvas](../../tools/screen-dimensions-calculator/).
- [Troubleshoot media](../../troubleshooting/media/).
- [Compare Player capabilities](../../players/capabilities/).
