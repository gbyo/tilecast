# App Store product page header

A 12-second seamless loop for the Tilecast product page header. A 3D Tilecast logo sits in the art safe area in front of a wall of screens. The screens have the same slant as the tiles in the mark. Every 6 seconds the mark sends a ring across the wall, and the ring lights screens in Tilecast blues as it passes. The wall is seen in perspective with a shallow depth of field, so the logo stays sharp.

The App Store specification for this placement is 21:9, 3840 x 1646 pixels, 30 or 60 fps, 5 to 30 seconds, `.mov`, `.m4v`, or `.mp4`. The art safe area is 1646 x 661 pixels at (1097, 493). Static images must be PNG without an alpha channel.

Every animated value is a function of the frame modulo the loop length, so the last frame leads directly into the first. The header contains only the Tilecast logo and no text, so it needs no localization.

## Render

`blender/tilecast_header.py` builds the whole scene from `apps/player-android/branding/tilecast-standalone-logo.svg` and renders it with EEVEE. It needs Blender 5.2. Python drivers animate the scene, so `-y` (allow scripts) is required.

```sh
B=/Applications/Blender.app/Contents/MacOS/Blender
$B -b -y --factory-startup --python blender/tilecast_header.py -- stills --scale 0.5   # quick look
$B -b -y --factory-startup --python blender/tilecast_header.py -- video --fps 30       # out/blender/frames
```

Encode the frames:

```sh
cd out/blender
ffmpeg -framerate 30 -start_number 1 -i frames/f_%04d.png -c:v prores_ks -profile:v 3 -pix_fmt yuv422p10le -vendor apl0 ../tilecast-header-blender-3840x1646-30fps.mov
ffmpeg -i ../tilecast-header-blender-3840x1646-30fps.mov -c:v libx264 -profile:v high -preset slow -crf 14 -pix_fmt yuv420p -movflags +faststart -an ../tilecast-header-blender-3840x1646-30fps.mp4
ffmpeg -i frames/f_0001.png -pix_fmt rgb24 ../tilecast-header-blender-poster-3840x1646.png
```

The stills mode also saves `out/blender/tilecast_header.blend`. The drivers in that file call functions that the script registers, so open it through the script (`-- open`), not on its own.

`out/` is not committed.
