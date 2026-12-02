---
title: "Digital signage for libraries"
description: "Plan library displays for opening hours, programs, book recommendations and public notices, with a schedule that works outside staffed hours."
---

A library entrance screen can answer questions about opening hours and services, while a screen near the children's area can show upcoming programs. Plan the content for each location before deciding how many displays you need.

## Decide what each screen shows

| Location        | Content                                                    |
| --------------- | ---------------------------------------------------------- |
| Entrance        | Today's hours, closures and directions to the service desk |
| Children's area | Story times, reading programs and age-appropriate notices  |
| Meeting rooms   | Public program times and room names                        |
| Checkout        | Borrowing reminders, new books and upcoming events         |

Keep essential information visible for long enough to read from the normal viewing distance. Put the library's name, hours and contact details in a fixed area of a [Layout](../../layouts/) instead of making visitors wait through a long slideshow.

## Keep the information current

Create a [Playlist](../../playlists/) for notices and book recommendations. Use the Layout for the entrance and assign a separate Playlist to other areas. A [Display Group](../../screens/display-groups/) can share fallback content across branches or screens with the same purpose.

A reusable [Data Source and Widget](../../studio/widgets-and-data/) can display a public events feed if one is available. Check recurring events, cancellations and timezone handling against the library's calendar. If the feed becomes unavailable, a cached value may be stale; keep a static notice available for closures and other changes.

Give staff individual accounts and limit their content and screen access to the branches they manage. Keep patron records, borrowing activity and private room reservations off public displays.

## Check the screens before opening

Restart the Player and display after hours and check that playback returns. Test an Internet outage with downloaded images in the fallback Playlist. If a live feed stops updating, verify that visitors can still find the desk or read the printed hours.

- [Choose a Player](../choose-a-signage-player/).
- [Manage users and roles](../../administration/users-and-roles/).
- [Check production readiness](../../setup/production-readiness/).
