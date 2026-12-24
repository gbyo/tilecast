---
title: "Estimate storage for a digital signage server and Players"
description: "Plan disk capacity for original media, prepared variants, backups and Player caches without assuming one copy per asset."
---

A signage server needs more storage than the media files you originally upload. Tilecast can retain originals, prepare playback variants and store thumbnails, database records and backup archives.

## Count the server's storage consumers

| Consumer                | What to allow for                                                        |
| ----------------------- | ------------------------------------------------------------------------ |
| Originals               | The media files you upload                                               |
| Prepared media          | Remuxed or transcoded files for playback, including required wall panels |
| Database and thumbnails | Configuration, activity and media metadata                               |
| Backups and updates     | Retained archives and cached release artifacts                           |
| Working space           | Files created during uploads, processing and backup generation           |

Do not assume every original is duplicated at the same size. A compatible video may keep its original bytes; another file may require a new playback variant. Video wall preparation can add panel files.

## Estimate a pilot

Upload a representative set of media, wait for processing and compare actual server volume usage before and after. Create a backup and measure its archive size. For example, if three retained archives each use 8 GiB, those archives alone account for about 24 GiB.

Allow free space for new media, processing and recovery rather than filling the disk with the estimated steady-state total. Review the [backup retention settings](../../administration/backups/) and store verified copies outside the server.

## Size each Player separately

A Player needs enough space for its assigned downloaded presentations, its operating system, cache management and updates. Test the largest content set on the smallest supported device. Changing a presentation may briefly require old and new content to coexist.

Monitor storage during the pilot and after a content change. If space is limited, use smaller suitable media exports instead of depending on repeated cache eviction.

- [Calculate server and Player storage](../../tools/digital-signage-storage-calculator/).
- [Prepare media for playback](../prepare-signage-media/).
- [Choose a server](../../setup/choose-a-server/).
