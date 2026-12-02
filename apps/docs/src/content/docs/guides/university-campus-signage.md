---
title: "Digital signage for universities and colleges"
description: "Plan campus signage across buildings, departments and student spaces, with separate publishing access and local schedules."
---

A campus can have displays operated by different departments even when all of them share one Tilecast Server. Start by separating responsibility for the screens from responsibility for the information on them.

## Organize the campus

Create a Location for each building. Use [Display Groups](../../screens/display-groups/) for screens that need to share playback, such as a set of displays in a student union. A Location can contain screens with different presentations; a Display Group shares its fallback and schedule.

| Area              | Example presentation                            |
| ----------------- | ----------------------------------------------- |
| Academic building | Room directions, departmental notices           |
| Student union     | Club events, campus services                    |
| Dining hall       | Current menus and service hours                 |
| Residence hall    | Building notices and public contact information |

Give each department [limited screen and content access](../../administration/users-and-roles/). Reserve central publishing responsibilities for the people who manage campus-wide information. Do not assume that a person allowed to upload department notices should also be able to change every display.

## Plan the academic calendar

Prepare a normal semester presentation and separate content for orientation, examinations and breaks. Use [Schedules](../../schedules/) with date limits when a presentation should apply only for part of the semester. Check the end date and fallback before students leave for a break.

Keep public information separate from course records, grades and private student services. A calendar or dashboard shown in a public hallway must contain only approved information.

## Deploy building by building

Have campus IT check the route from each display network to the server. Wireless networks and VLANs may block discovery even when manual pairing works. Test an actual Player in each building before buying a large fleet.

- [Plan network access](../../setup/network-readiness/).
- [Connect multiple locations](../multi-site-signage/).
- [Prepare announcement screens](../school-announcement-screens/).
