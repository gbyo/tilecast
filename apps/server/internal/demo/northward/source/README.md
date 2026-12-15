# Northward artwork

Northward and its "No Spare Planet" campaign are fictional. The artwork is
original: a garment button that is the Earth, rendered in Blender 5.2 by
`spare_button.py`. The land outline is
[Natural Earth](https://www.naturalearthdata.com/) data, which is in the public
domain, from the `world-atlas` package. The Space Grotesk and Inter fonts are
under the SIL Open Font License in `../fonts/`.

```sh
node artwork.mjs land land.png
blender -b -P spare_button.py -- button.png 1350 1275 256 land.png 2.3196 -0.0515 0 acidland
node artwork.mjs cutout button.png ../spare-button.png
```

The other images use the same script at 1600 by 900 with 96 samples:

| Image               | View and colors          | Background |
| ------------------- | ------------------------ | ---------- |
| `stitch-detail.jpg` | `0.95 0.05 0 acidland`   | `#CEFC51`  |
| `on-paper.jpg`      | `2.9 0.35 -0.35 inkland` | `#F4F2E9`  |
| `on-ink.jpg`        | `4.6 0 0 tone`           | `#141612`  |

`node artwork.mjs flatten view.png '#141612' ../on-ink.jpg` writes one.
