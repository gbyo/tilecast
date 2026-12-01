---
title: "Digital signage for factories and warehouses"
description: "Plan production floor, warehouse and break-room screens for approved metrics, shift notices and operational information."
---

A production-floor screen needs information that can be read at the workstation without stopping to study a dense dashboard. Decide which metrics are useful at each location and how staff can tell whether those values are current.

## Separate operational information by area

Use one presentation for the production floor and another for a break room. A warehouse dispatch area may need a third. Group displays only when they should share content.

| Area             | Example content                                          |
| ---------------- | -------------------------------------------------------- |
| Production floor | Shift target, approved output counts, maintenance notice |
| Dispatch         | General loading instructions and dock directions         |
| Break room       | Training dates, staff notices, shift reminders           |

Use a [Layout](../../layouts/) to keep the location, shift and data freshness information in fixed positions. Do not reproduce a full supervisor dashboard when the operator only needs two or three numbers.

## Connect a data source

Use a supported [Data Source and Widget](../../studio/widgets-and-data/) or a dedicated read-only Website App. Check where the data is fetched and how often it updates. A connection failure can leave a cached number on the screen, so include a timestamp or other visible freshness indication in the source view.

Tilecast does not replace machine controls, alarms or safety interlocks. Do not use a signage screen as the only warning of an equipment fault or an unsafe condition.

## Choose and test the hardware

Check temperature, dust, vibration, mounting, power and network access at the proposed screen location. Choose hardware rated for that environment; a spare office PC may not be suitable beside equipment. Coordinate electrical and network installation with site personnel.

Test the Player after a reboot and during a network interruption. Keep downloaded operating notices as fallback content. When a shift ends, use [Schedules](../../schedules/) to switch to the next presentation and check that the target group and timezone are correct.

- [Choose a signage Player](../choose-a-signage-player/).
- [Test offline playback](../offline-signage/).
- [Read the Player capability matrix](../../players/capabilities/).
