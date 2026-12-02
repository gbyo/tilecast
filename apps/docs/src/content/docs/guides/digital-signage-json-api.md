---
title: "Show JSON and CSV data on a digital signage display"
description: "Connect an existing JSON API or CSV file to Tilecast, map fields and display approved values in a Widget."
---

A structured data source is useful when another system already owns the information a display needs. For example, a public transport timetable might supply a route, departure time and destination. Tilecast can fetch structured information and use it in a Widget without displaying the source application's interface.

## Choose and limit the data

Prepare a JSON or CSV endpoint that exposes only the required records. Use a source the server can reach and that your organization is permitted to display. Do not connect an unrestricted internal database export to a public screen.

Check the expected field names and types. Decide what an empty response means and whether an old value is still useful if a refresh fails.

## Configure the source

Follow [Connect a Data Source](../../data-sources/) and choose **JSON** or **CSV**. Map fields as prompted and inspect the preview. Use a compatible Table, List or other [Widget](../../widgets/) to show the selected fields.

The server fetches and caches the structured source. This differs from a Website App, which loads the web page on the Player. Test connectivity from the correct component.

## Check updates and failure behavior

Change a test record, wait for the source to refresh and confirm that the physical display receives the intended value. Test an empty result and a temporary connection failure.

If your source system must push values instead of exposing a feed, consider the documented [Manual Table integration](../../integrations/manual-table/). It replaces a complete set of rows rather than appending partial changes.

Keep critical alarms and operational controls in their original systems. A cached signage value is not evidence that the source is still current.
