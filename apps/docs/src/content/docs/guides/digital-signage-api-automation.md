---
title: "Automate digital signage updates with an API"
description: "Choose Tilecast integration tokens, Manual Table replacement or the CLI for scripted signage management and data updates."
---

An automated signage workflow should update the presentation or source that owns the information, rather than simulating mouse clicks in Studio. Start by deciding what the script must change and what it must not be able to change.

## Choose the interface

| Task                                                  | Interface                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------ |
| Replace rows in a small menu or timetable             | [Manual Table integration](../../integrations/manual-table/) |
| Run supported Studio management tasks from a terminal | [Tilecast CLI](../../integrations/cli/)                      |
| Connect a custom application                          | [HTTP API reference](../../reference/api/)                   |

Use the documented token type and permissions for the selected interface. Do not assume that one integration token grants access to every API endpoint.

## Prepare a safe update

For a menu maintained by another system, configure the Manual Table columns in Studio and have the script send the complete current row set. Each replacement overwrites the previous rows. An empty array clears the table, so handle a failed upstream fetch separately from an intentionally empty menu.

Test against a dedicated Data Source and screen before using the production presentation. Store credentials outside source control, and scope them to the task where supported.

## Verify the result

Check the API response, the Data Source's state and playback on the target display. Log enough information to identify a failed run without writing credentials or private payloads into logs.

Use bounded retry behavior. If a source is unavailable, avoid clearing a previously useful presentation unless that is the intended behavior. Make data freshness visible when viewers need to distinguish old values from current ones.

- [Read about integrations](../../integrations/).
- [Connect JSON or CSV data](../digital-signage-json-api/).
