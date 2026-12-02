---
title: "Cloud vs self-hosted digital signage"
description: "Compare hosted signage services and self-hosted servers by network dependencies, administration, access, updates and costs."
---

A cloud signage service runs the management server for you. A self-hosted installation puts that server on infrastructure you control. Neither model guarantees that every presentation works without Internet access; that depends on the Player and the kind of content you publish.

## Compare operational responsibilities

| Question                             | Hosted service                                 | Self-hosted                                 |
| ------------------------------------ | ---------------------------------------------- | ------------------------------------------- |
| Who maintains the management server? | Service provider                               | Your administrator                          |
| Where is content stored?             | According to the service's hosting arrangement | On your chosen infrastructure               |
| How are fees charged?                | Check the plan and Player terms                | Check licenses, hosting and operating costs |
| Who handles backups?                 | Check service retention and export options     | Your administrator                          |

A self-hosted server can run in a rented virtual machine as well as on premises. The important distinction is who operates it, not whether it sits in your building.

## Understand offline playback

Tilecast can run on a private network without a required cloud management account. Players can continue prepared downloaded playback when they lose the server connection. Live websites and data still have their own connectivity requirements. A hosted system may also cache media, so test that feature rather than assuming that cloud signage always stops during an outage.

## Compare actual services

For examples of hosted services, see the [Yodeck](../yodeck-alternative/), [ScreenCloud](../screencloud-alternative/) and [OptiSigns](../optisigns-alternative/) comparisons. If you prefer an on-premise server, the [open-source software comparison](../open-source-digital-signage-comparison/) covers several deployment architectures. A commercial self-hosted offering may still require a license or subscription; hosting and licensing are separate choices.

## Choose the right arrangement

If nobody can maintain a server, a managed service may be a better choice. If your organization needs local network operation, control of its data or integration with existing infrastructure, evaluate a self-hosted system.

Use the [Setup Advisor](../../setup/) to plan how Tilecast Server and Players will connect. Then test one display, including a server restart, a network interruption and a new content assignment.

- [Plan self-hosted digital signage](../self-hosted-digital-signage/).
- [Estimate deployment costs](../digital-signage-costs/).
