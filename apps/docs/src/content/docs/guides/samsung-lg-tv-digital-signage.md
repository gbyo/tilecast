---
title: "Use Samsung Tizen and LG webOS TVs for digital signage"
description: "Turn Samsung and LG smart TVs into Tilecast displays with an external HDMI Player, and understand native app limitations."
---

Tilecast does not publish native Samsung Tizen or LG webOS Player applications. You can still use a compatible television from either manufacturer as a display by connecting a supported external Player through HDMI.

## Choose the external Player

An Android TV or Google TV device, compatible Windows PC or supported Linux computer can supply the picture. The television does not need to run Tilecast itself. Review [Choose a digital signage Player](../choose-a-signage-player/) to decide which device fits the installation.

Do not try to install the Android APK into Tizen or webOS. They are different operating systems. A television's built-in browser is not a qualified substitute for a native Tilecast Player.

## Prepare the television

Select the HDMI input connected to the Player and check that the screen accepts its chosen resolution. Turn off unwanted overscan or image processing where the television provides the appropriate settings. Check the manufacturer's instructions for the exact model.

Restart the television and Player together. Some TVs return to their smart home screen instead of the previous HDMI input. Confirm that the actual combination returns to signage without a remote control.

## Check power control

Compatible Linux Players can report supported HDMI-CEC or DDC/CI functions. Availability depends on the connected hardware and adapter, not the manufacturer's name. See [Display Control](../../screens/display-control/).

If you require a native Tizen or webOS app with no external hardware, choose software that explicitly supports the television's platform.

- [Turn a TV into a digital sign](../tv-digital-signage/).
- [Test automatic startup](../automatic-startup/).
