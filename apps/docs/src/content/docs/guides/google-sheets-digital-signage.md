---
title: "Display Google Sheets on a TV with digital signage"
description: "Use a Google Sheet as a Tilecast Data Source and show selected rows in a Table, List or Ticker Widget."
---

Use a Google Sheet as the source of information when staff already maintain a spreadsheet of public notices, menus or event times. Display the needed columns through a Widget instead of showing the spreadsheet editor on a TV.

## Prepare the sheet

Create a sheet that contains only information approved for the display. For example, use columns named Event, Time and Room. Keep private records in a different source, not merely in columns you intend to hide.

Check the Google Sheet provider's connection requirements in the current Tilecast catalog. Do not publish a private spreadsheet publicly just to satisfy an integration requirement.

## Connect the data and display it

Open **Content** > **Data Sources** and choose **Create Data Source**. Select **Google Sheet**, follow the provider's setup checklist and check the preview. See [Connect a Data Source](../../data-sources/).

Create a compatible [Table](../../widgets/table/) or [List](../../widgets/list/) Widget and select the source. Choose the display fields and style. Add the Widget to a Layout if it needs a permanent heading or other content around it.

## Verify changes

Edit a test row in the sheet and check the Data Source's refresh diagnostics. Confirm that the new value appears on the physical display. A refresh interval or temporary outage can delay the change; do not use an ordinary spreadsheet-backed Widget as the only source of urgent instructions.

Keep the table short enough to read at a distance. A screen that displays the first several rows should not silently omit critical information elsewhere in the sheet.

- [Show a calendar on a TV](../calendar-display/).
- [Connect Widgets and data](../../studio/widgets-and-data/).
