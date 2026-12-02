---
title: "Turn digital signage displays off after closing"
description: "Choose between active hours and supported display power commands, and test morning recovery."
---

A display that is not needed overnight may save energy if the panel can sleep or turn off. Stopping ordinary playback and switching off the physical display are separate operations.

## Decide what should stop

Use [Active hours and power](../../players/active-hours-power/) to configure when ordinary signage should run. Check the platform-specific behavior outside those hours. Temporary presentations may still take precedence, so active hours are not a guarantee that every screen stays blank.

If you need the display itself to turn off, check [Display Control](../../screens/display-control/). Supported Linux Players can use reported HDMI-CEC or DDC/CI capabilities, depending on the display and hardware. Android and Windows Players do not provide the same Display Control feature.

Do not turn off the entire server when Players at other sites still need it.

## Test one display

Use a pilot screen with the same TV, cable and Player as the planned installation. Probe the supported display capabilities and try the available power actions while somebody is present. A command reported as sent does not prove that a television physically changed state.

For compatible Linux targets, configure the intended scheduled display action using [Schedules](../../schedules/). Check that the group contains only supported devices and review the next-run outcome.

## Verify morning recovery

Leave the display in its after-hours state overnight. At opening time, check that the panel turns on, selects the correct input and shows the intended content. Test a power failure during the off period as well.

Keep a local recovery method if a display ignores a wake command. Avoid using a remotely switched power outlet to cut power to a running computer unless its shutdown and recovery process is designed for that use.

- [Check automatic startup](../automatic-startup/).
- [Compare Player capabilities](../../players/capabilities/).
