# First display setup audit

On 2026-12-12, the setup review for [#2360](https://github.com/gbyo/tilecast/issues/2360)
covered the path from the download page to the first display.
Run the [fresh database tests](../testing.md#accessibility-tests) to repeat
the Studio checks. Keep Demo Mode off.

## Evidence by step

| Step               | Evidence                                                                                                                                                 | Next check                                                                                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Choose a host      | Chromium checked the download page, keyboard navigation and a change from Container to Managed in the Setup Advisor.                                     | Ask an operator to choose a route for a restricted network.                                                                                                                                                                                    |
| Install the Server | Container installer tests use a simulated Docker command. The Managed guide describes the installer and setup code.                                      | Run both published installers on clean hosts. Interrupt each installation and check recovery with the original data.                                                                                                                           |
| Create the Owner   | Both tests use a local Server and an empty PostgreSQL database. The Managed test substitutes Supervisor responses and tests the restore interface.       | Check code replacement, a full restore and an upgrade on a real host.                                                                                                                                                                          |
| Reach the Server   | Studio distinguishes a loopback address from an address for a separate display.                                                                          | Check the address from the display network. Test LAN isolation, HTTPS and a failed network change.                                                                                                                                             |
| Add a display      | A test client requested pairing. Studio approved it. The client claimed the request and enrolled.                                                        | Test phone and manual setup, expiry and relay loss on hardware. See [#2050](https://github.com/gbyo/tilecast/issues/2050) and [#2051](https://github.com/gbyo/tilecast/issues/2051). Test the experimental Browser Player on HTTPS separately. |
| Publish and assign | Chromium uploaded an image and published a Playlist. The test assigned it through the Studio API and fetched the Player manifest.                        | Repeat assignment in Studio. Interrupt an upload and a Player download. Check that each can resume.                                                                                                                                            |
| Confirm playback   | The guide stayed at three of four steps after manifest delivery. Component tests exercise the [Activity status](../activity.md) for the selected screen. | Check activation, the image on the physical display and recovery after a restart. Repeat with two screens and verify the intended target.                                                                                                      |

## Release checks

Record the release, installation method, host, Player version, display model
and network type. Record installation time separately. With the Player
installed, time the steps from a ready Server to the first visible image.
Compare that time with the proposed five-minute target. Record any step that
requires help. Exclude credentials, codes and launch links from the record.

The automated runs give no operator timing or hardware qualification.
Check startup, backups, recovery and updates before unattended use.
