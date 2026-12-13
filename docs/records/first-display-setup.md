# First display setup audit

On 2026-12-12, the setup review for [#2360](https://github.com/gbyo/tilecast/issues/2360)
covered the path from the download page to the first display.
Run the [fresh database tests](../testing.md#accessibility-tests) to repeat
the Studio checks. Keep Demo Mode off.

## Evidence levels

- **Automated**: Chromium operates Studio against a real Server and an
  empty PostgreSQL database.
- **Simulated**: the test speaks the Player protocol with a device
  credential. No Player Runtime runs, and no display shows content.
- **Component**: Vitest tests of Studio logic with mocked API answers.
- **Not verified**: no automated or manual check in this review.

## Evidence by step

| Step               | Evidence                                                                                                                                                                                                                                                                 | Next check                                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Choose a host      | Automated: Chromium checked the download page, keyboard navigation and a change from Container to Managed in the Setup Advisor.                                                                                                                                          | Ask an operator to choose a route for a restricted network.                                                                                                                                                                                    |
| Install the Server | Component: Container installer tests use a simulated Docker command. Not verified: the published installers.                                                                                                                                                             | Run both published installers on clean hosts. Interrupt each installation and check recovery with the original data.                                                                                                                           |
| Create the Owner   | Automated: both suites use a local Server and an empty database. The Managed suite substitutes Supervisor responses and tests the restore interface.                                                                                                                     | Check code replacement, a full restore and an upgrade on a real host.                                                                                                                                                                          |
| Reach the Server   | Automated: Studio distinguishes a loopback address from an address for a separate display. Automated with substituted Supervisor and Cloudflare responses: automatic Cloudflare setup from the setup network step to a confirmed HTTPS address, and the return to setup. | Check the address from the display network. Test LAN isolation, HTTPS and a failed network change. Run automatic Cloudflare setup against a real Cloudflare account.                                                                           |
| Add a display      | Automated and simulated: Studio approved a pairing request. Setup kept the approved screen as its target while the Player had no credential. The simulated Player claimed the request and enrolled.                                                                      | Test phone and manual setup, expiry and relay loss on hardware. See [#2050](https://github.com/gbyo/tilecast/issues/2050) and [#2051](https://github.com/gbyo/tilecast/issues/2051). Test the experimental Browser Player on HTTPS separately. |
| Publish and assign | Automated: Studio uploaded an image, named and published a Playlist, and assigned it to the setup screen. Component: retry after an interrupted create, item add or review submission makes no second Playlist.                                                          | Interrupt an upload and a Player download on hardware. Check that each can resume.                                                                                                                                                             |
| Test the display   | Automated: Studio drew the test image, uploaded it and started a five-minute Quick Present. The assignment did not change. Stop ended it.                                                                                                                                | Check the crop marks and safe areas on displays with overscan and on portrait displays.                                                                                                                                                        |
| Confirm playback   | Simulated: a manifest download, an activation without a report and a report for other content did not confirm playback. A report of the assigned Playlist did. Component: two screens, a reordered list, a deleted target, a changed target and an ended test.           | Check activation, the image on the physical display and recovery after a restart on each Player platform.                                                                                                                                      |

## Playback evidence rule

Setup records the action that it took: the screen, the content, and the
manifest version that the action made. For an assignment, the version comes
from the assignment response. For a display test, it comes from the
assignment state read after the Quick Present starts.

Setup confirms playback only when all of these conditions are true:

1. The Server selects that content for the screen now.
2. The Player reports an active manifest version that is equal to or
   greater than the recorded version.
3. The open root presentation session of the Player names the same
   presentation type and ID.

Setup does not compare the manifest version of the session. A Player keeps
one session across later manifests that keep the same presentation. If this
browser has no recorded action, setup uses the current selection of the
plan, but only for an assignment or a Quick Present.

These are not evidence: a heartbeat alone, an API success, a manifest
download, a completed download, a preview, or a report for an earlier
presentation. If the Player activates the content and sends no report for
two minutes, setup asks a person to confirm on the display. Setup records
that as `confirmed`, not as a Player report.

## Phone setup relay

[#2050](https://github.com/gbyo/tilecast/issues/2050) and
[#2051](https://github.com/gbyo/tilecast/issues/2051) describe a lost or
displaced relay delivery. Player Core makes a new key and setup code after
each relay result, so the display shows a new code. It does not stay locked.
This change does not change the relay or its cryptography. After Studio
sends the address, it tells the Owner what a new eight-character setup code
on the display means. It gives two fallbacks: scan the new QR code, or
enter the six-character pairing code.

## Automatic Cloudflare setup

On 2026-12-13, automatic Cloudflare setup was added to the network step.
These checks use a substituted Cloudflare API:

- Supervisor tests: commit after confirmation, refused tokens and missing
  permissions, an existing DNS record, rollback of only the resources of
  the attempt, the optional rule, failures before the network change,
  cancellation, an expired authorization, a restart, and resources that
  somebody changed.
- Server tests: Owner-only access, CSRF, the refusal of a token from a
  plain HTTP or cross-site origin, and no token in the audit log.
- Studio tests: the token field only in a secure context, the host
  authorization, cleanup after a new authorization, and the Managed
  accessibility journey through confirmation and back to setup.

Not verified: the Cloudflare permission group IDs in the token link, a run
against a real Cloudflare account, the Configuration Rule on a real zone,
and WebSockets, chunked uploads, the Player manifest and package frames
through a created tunnel. Do this live qualification with a dedicated test
domain and the Owner's authorization before release.

## Timing

The automated Container test took 29 seconds from the empty Owner form to
confirmed playback. This includes axe-core audits and media processing.
It does not include a Player installation or a person. It is not an
operator time. The review did not measure a Server installation.

## Release checks

Record the release, installation method, host, Player version, display model
and network type. Record installation time separately. With the Player
installed, time the steps from a ready Server to the first visible image.
Compare that time with the proposed five-minute target. Record any step that
requires help. Exclude credentials, codes and launch links from the record.

The automated runs give no operator timing or hardware qualification.
Hardware qualification for Edge, Android, Windows and the Browser Player
is outstanding. Installer qualification is outstanding. Check startup,
backups, recovery and updates before unattended use.
