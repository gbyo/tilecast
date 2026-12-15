---
title: "Show weather on a digital signage display"
description: "Add a weather Data Source and Widget to a lobby or school display, with location, units and stale-data checks."
---

A weather Widget can provide visitors with the current conditions or a forecast alongside announcements. Use a location that matches the display, particularly if one server manages several buildings in different regions.

## Configure the source

Create a Data Source using the **Weather** provider offered by your Tilecast version. Follow its setup checklist for location and connection details. Review the preview and verify that it represents the intended place.

Create a compatible [Weather Widget](../../widgets/weather/) and choose the appropriate source. Check the units and presentation options. If a fleet spans different climates or time zones, create separate sources and Widgets when needed.

## Include the weather in a Layout

Place the Widget on a [Layout](../../layouts/) alongside other public information. Keep temperature and the main forecast readable without taking space from essential directions or hours.

Use a general fallback presentation that does not depend on the weather provider. Downloaded images and local information can continue playing even when the remote service is unavailable.

## Check data freshness

Check the source refresh status and compare the display against the provider's current values. A cached forecast can become stale. Verify how the Widget appears when the provider is unavailable, and do not treat it as an official severe-weather warning channel.

Tilecast weather signage does not replace weather radios, emergency notification systems or an organization's approved severe-weather procedures.

- [Connect a Data Source](../../data-sources/).
- [Design readable signage](../digital-signage-content-design/).
