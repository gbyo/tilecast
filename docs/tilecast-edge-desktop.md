# Tilecast Edge desktop-session profile design

Status: experimental implementation. The packaged direct-display profile remains
the recommended default. Test-signed software evidence does not qualify physical
compositors or a stock signed release. See the [release gates](tilecast-edge-desktop-release-checklist.md).

## Profile and ownership

Edge has one `edge` release family, one device credential, one state database,
one content store, and one signed updater. The installation profile selects
only the Linux output and session lifecycle. Player Core keeps the native
Player decisions and Player Runtime keeps presentation execution. A release
can carry both profiles in the same verified archive. Follow the
[Edge architecture](tilecast-edge.md) and the
[Player Core contract](player-core.md).

| Profile         | Linux output        | Owner of the graphical session       |
| --------------- | ------------------- | ------------------------------------ |
| Direct display  | WPEPlatform DRM/KMS | The existing Edge renderer on tty1   |
| Desktop session | WPEPlatform Wayland | One locally selected Wayland session |

`renderer-wpe` already creates a Wayland display with
`wpe_display_wayland_new()` and requests fullscreen through
`wpe_toplevel_fullscreen()`. Use these entry points for the new profile.
Fullscreen is a compositor request. The first implementation uses the
compositor's fullscreen and placement rules. Add windowed playback or a
monitor preference only where the compositor and WPE APIs support it. A
missing requested output must appear in diagnostics.
[WPEPlatform integration](https://wpewebkit.org/blog/2026-10-06-wpe-platform.html)

Keep the renderer under the system manager and its current filesystem and
WebKit sandboxes. A drop-in cannot remove the current renderer unit's
`Conflicts=getty@tty1.service` dependency. The signed release must provide
a full renderer unit for each profile. Select the signed source for the
fixed `tilecast-renderer.service` destination in `edge-release`. Test that
both variants have equivalent protection for credentials, state, update IPC,
and website profiles. Omit the tty1, DRM master, and input-device settings
from the desktop variant. Grant render-node and audio access only when the
selected backend needs it.
[systemd.unit](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html)

## Session handoff

1. A local administrator selects an eligible unprivileged account when
   choosing the desktop profile. Store a root-owned profile with the
   account's resolved UID and seat. A display profile is independent of the
   Legacy UID used for import. The Server cannot set either value.
2. A dedicated user-session component opens the selected session's
   compositor socket as that user. Bind its lifecycle to
   `graphical-session.target` when the desktop supports that target. Use a
   compositor-managed startup entry for a kiosk session without that target.
   The component treats Wayland environment values as local hints and opens
   only a Unix socket in that user's runtime directory.
3. The system side independently checks logind for an active, local Wayland
   session on the configured seat with the expected UID. Zero or multiple
   eligible sessions means the renderer waits with a typed reason. The
   session component passes one already-connected Wayland stream descriptor
   across the separate, bounded desktop endpoint. Use the credential and
   descriptor checks in the threat review below.
4. The sandboxed renderer passes the descriptor to libwayland through
   `WAYLAND_SOCKET` for initial display construction. Confirm the pinned
   WPE build consumes the descriptor and that its WebKit children cannot
   inherit the connection or the desktop environment. The compositor and
   renderer keep different filesystem namespaces. The user component has
   no access to the daemon socket, content store, or update helper.
5. The handoff belongs to a session generation. The generation ends when
   the user connector leaves, logind invalidates the session, or the
   compositor drops the connection. Stop and replace only the renderer for
   a new generation. A crashed renderer can reconnect within the same
   valid session using a new socket. Leave the daemon online and use bounded
   retry while no session is available.

The existing `tilecast-session-bridge` is tied to the `tilecast` account
and has access to the daemon's `session_bridge` role. Reuse its lifecycle
patterns and keep that account and role scoped to existing audio functions.
The desktop account gets a separate entry point for session attachment. It
does not gain the `session_bridge` role. Scope any future desktop audio
connection separately. Keep the existing audio routing where it works and
qualify routing on the same physical systems as video. A desktop audio
problem cannot justify sharing the complete desktop user bus, audio graph,
or microphone access.
[systemd user targets](https://www.freedesktop.org/software/systemd/man/latest/systemd.special.html#graphical-session.target),
[libwayland client API](https://wayland.freedesktop.org/docs/html/apb.html)

### Descriptor endpoint

The system manager owns a Unix sequenced-packet listener at
`/run/tilecast-edge-desktop/wayland.sock` and passes it to the renderer
as one named socket activation descriptor. The connector runs with the
configured desktop UID. It connects to that listener and checks the
listener's root peer credentials before sending anything. The renderer
accepts a fixed version marker and one descriptor from the configured UID.
The delivered descriptor must be a connected Unix stream whose peer UID
matches the desktop UID and whose socket address is a Wayland socket
under that user's standard runtime directory. No process receives a
desktop path from the other endpoint.

The renderer checks logind for one local graphical session for the UID
and verifies that it is an active, unlocked Wayland session on the
configured seat. If the selected account owns more than one graphical
session, shared runtime-directory ownership makes the Wayland socket
ambiguous. Reject that condition. Keep the control connection open only
for the life of the handoff. Connector exit or a change to the validated
session ends the renderer generation. The system manager can then
supervise a fresh connection. The connector retries an unavailable renderer
or compositor without requesting any system operation.

This fixed binary endpoint is separate from the Edge JSON IPC. Its only
packet is the five-byte marker `TCEW\x01` with one `SCM_RIGHTS` descriptor.
There is no reply body. Receipt marks the descriptor close-on-exec before
validation. Supply it to libwayland in process, clear the environment entry
after display construction, and retain close-on-exec on the control channel.

The release build includes the connector in the signed file manifest. Run
the renderer and connector test with
`apps/edge/renderer-wpe/ci/run-wayland-transport.sh` in the Edge CI
container. Weston runs as a different UID from the renderer. A fixture
provides logind session transitions on a private D-Bus. The test exercises
descriptor and peer rejection, ambiguous sessions, fullscreen requests,
locking, logout, and recovery through a new handoff. It checks that the
renderer retains the compositor descriptor and that its WebKit processes
run under bubblewrap without the descriptor or `WAYLAND_SOCKET`.
Packaged session activation and physical qualification have separate
acceptance gates.

### Signed unit files

The release stores the desktop renderer, user connector, and the playback
handoff units under `share/tilecast/desktop/`. The preflight service and
socket are a separate optional pair under `share/tilecast/desktop-probe/`.
This keeps signed intermediate development builds readable by the earlier
three-unit verifier: the probe files are inert release data to that helper.
The direct-display renderer stays under `packaging/systemd/`. If the manifest
carries desktop units, it must list the original complete playback set and
the executable connector; if it carries either probe unit, it must carry both.
The verifier bounds
the unit files and requires mode `0644`. Existing installers leave the
desktop units in the signed release tree. The desktop installer must select
the renderer source explicitly before it installs the canonical system unit.

The shared release installer accepts the local profile only from a
root-owned `0600` file without links. It checks that the root-owned socket
UID drop-in matches the same profile. Both the candidate and the rollback
release must carry the complete signed playback set. Explicit preparation
and preflight require the additional signed probe pair; older manually
provisioned desktop profiles do not automatically acquire a probe socket.
An installed
desktop socket with missing local configuration blocks activation and keeps
the current renderer unit in place. If local profile validation prevents
rollback, the guard retains its intent and keeps the daemon and website
helper available without admitting an incompatible renderer. Restore the
local profile to resume the signed rollback.

`tilecast-edge-migrate prepare-desktop` records an administrator's explicit
local account and seat choice after the release is verified. It applies
only the desktop units from that release and refuses unrelated files at
their fixed destinations. It refuses to change the profile of an accepted
or running Edge installation. The selector and socket ownership files
have root-owned parents. Provisioning writes the socket ownership files
before it commits the selector. A retry for the same profile can finish
the unit copies. Neither preparation nor a probe enables a playback unit.

The socket uses mode `0600` in a directory owned by the system manager.
Local provisioning must set its `SocketUser` to the selected UID in a
root-owned drop-in. The renderer reads that UID and the seat from
`/etc/tilecast-edge/desktop-session.conf`, under the same local provisioning
authority. The connector's user unit stops with `graphical-session.target`.
The installer creates a root-owned graphical-session target link and a
fixed ConditionUser drop-in for the selected UID; it neither edits a user
home nor changes lingering. The connector is inert unless the playback
socket is enabled or the transient probe endpoint exists. A missing
compositor does not activate the renderer. A rejected offer closes the connector lease so a
later attempt can obtain a fresh connection.

The renderer's `--probe-wayland` option uses the same handoff checks. A
separate signed task unit starts it with a short timeout and a private
report. The system manager listens at the fixed
`/run/tilecast-edge-desktop/probe.sock` address for this task. A second
root-owned socket drop-in assigns the same local UID. The connector first
tries the playback socket, then the probe socket. The renderer checks the
expected path and socket activation descriptor name for its role. An
operator can check a prepared profile while Legacy keeps its display and
credential. `tilecast-edge-migrate check-desktop` can start the signed
connector in the selected account's existing user manager. It leaves an
already active connector running. A compositor-managed connector can supply the
same handoff when the graphical session has no user manager. The probe
socket and task have no boot enablement and no
dependency on the daemon, remote website renderer, display manager or
console. The probe opens no window and starts no WebKit page. Its report
counts the outputs that WPEPlatform sees and confirms that the compositor
advertises `presentation-time`. The migrator still needs the offline
playback self-test and fresh evidence during settlement.

### Explicit installation and migration

The signed migrator accepts `clean-install --desktop USER` and
`migrate --kiosk LEGACY --desktop USER` with an optional `--seat`
(default `seat0`). The Server bootstrap passes the same explicit flags
through only if the verified release supports them. Never combine
`--desktop` with `--take-display` or a direct backend. Dedicated
DRM remains the default. The profile is not an automatic desktop
detection or a fallback. Legacy rollback requires the existing kiosk
user manager to have lingering enabled before migration.

Under the migration lock, prepare and verify the profile, probe the
session, and run the existing sandboxed offline self-test before
cutover. Enable the daemon, isolated web helper, update socket, and
desktop listener (not the socket-activated renderer directly).
The listener is ordered behind the migration and update recovery guards.
Start the existing desktop user manager's connector; it also attaches
on future graphical-session starts. During rollback disable and stop
the listener before the renderer and confirm all Edge playback units
are disabled/inactive before restoring Legacy. Keep the signed files,
root-owned profile, and Legacy files intact; the same profile can be
retried using the installed migrator. A different profile is not
silently selected on failure.

## Readiness, settlement, and Activity

The Linux host reports separate daemon health, session availability, and
renderer evidence. Use typed reasons for an absent session, multiple
matches, a locked session, a lost compositor, an unsupported protocol, and
a failed renderer. Closing a window or logging out is a session transition.
It does not count as a renderer crash or a software update failure by itself.

- **New installation and migration.** Require a valid session and a
  successful Wayland self-test before an attempt can disable Legacy. Run
  the existing offline presentation check, then transfer credential
  ownership with the existing migration lock and recovery phases. The
  desktop path never stops the display manager or tty1. If a session
  disappears during settlement, hold acceptance and allow the existing
  bounded window to recover. At the deadline, restore the Legacy unit and
  record the session reason. A later login runs Legacy through its existing
  session lifecycle.

- **Signed update.** Download and stage using the existing release helper.
  Defer activation until an eligible session can run its finite playback
  trial. Require fresh evidence from the intended output and generation
  before confirmation. If the session disappears mid-trial, preserve the
  current rollback deadline and guard. Report one environmental outcome.
  Resume only when the session is available and the operator or rollout
  policy authorizes another attempt. The same unavailable condition does
  not trigger a loop of activation and rollback.

  The helper requires a connected Wayland renderer before it writes an
  activation intent. It stops the desktop socket before switching releases
  and starts the socket for the next authorized handoff. During a trial,
  an environmental renderer exit keeps the daemon running. If the session
  stays unavailable through the deadline, the guard rolls back with the
  desktop session reason. After a reboot the existing boot rollback takes
  precedence.

- **Evidence.** Runtime ready and media progress prove rendering work. Use
  a qualified compositor signal to establish presentation on the selected
  output. A suspended toplevel, locked or inactive session, missing
  output, or lost session closes an open proof-of-play interval. A new
  generation must provide fresh evidence before an interval reopens. A
  compositor without sufficient visibility signals can report renderer
  health and diagnostics, with no inference of visible playback from
  window focus, frame scheduling, or a screenshot. Playback evidence
  still follows the [Activity event contract](activity-event-contract.md).
  Edge reads the presence of the root-owned desktop profile at startup.
  Runtime progress drives local playback health and recovery. On Wayland,
  settlement also requires a native `renderer.output` sample for the current
  accepted activation. The renderer requests feedback after the Runtime has
  reported that activation's paint or content progress. A sample requires
  `presented` and `sync_output` for the same commit on the mapped WPE view.
  The renderer requests another sample every ten seconds, including for
  static content. The daemon expires a sample after 25 seconds. Session
  loss, a new activation, an item transition, or a withdrawn sample clears
  it sooner. A sample records that the compositor presented a commit of the
  current view. It does not establish continuous visibility or identify its
  pixels. Playback Activity and heartbeat playback claims remain gated
  until the compositor's visibility behavior is qualified.

- **Preview and Watch Live.** Continue to capture Edge's own presentation.
  Mark capture unavailable when session loss makes the renderer
  unavailable. A capture cannot prove that another person saw the window.
  The remote website helper stays headless and isolated. It never
  receives a desktop descriptor.

WPE WebKit 2.54.3 emits `buffer-rendered` from the Wayland frame callback.
It can also emit it for a buffer rejected during a geometry change. WPE
receives `wp_presentation` feedback only for its optional Sysprof tracing
in that build. Use compositor presentation feedback for evidence and tie
it to the current surface, activation, and output. A `discarded` result
provides no evidence. The xdg-shell `suspended` state can close an interval
early. The absence of that state is insufficient to prove visibility.
Confirm the signal behavior for each compositor in the acceptance matrix.
[WPE WebKit 2.54.3 Wayland view](https://github.com/WebKit/WebKit/blob/wpewebkit-2.54.3/Source/WebKit/WPEPlatform/wpe/wayland/WPEViewWayland.cpp),
[xdg-shell protocol](https://gitlab.freedesktop.org/wayland/wayland-protocols/-/blob/main/stable/xdg-shell/xdg-shell.xml),
[presentation-time protocol](https://gitlab.freedesktop.org/wayland/wayland-protocols/-/blob/main/stable/presentation-time/presentation-time.xml)

## Threat boundaries

| Threat                                                               | Required control                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A desktop account or compositor tries to access private Player state | Keep `tilecastd`, the credential, database, CAS, and administrative IPC in the existing system account and namespaces. The desktop profile shares only the display connection. Mount no desktop home, host runtime directory, or session bus into any Edge process.           |
| A different account presents a socket or requests renderer startup   | Put the desktop endpoint under an installer-owned directory. Use kernel Unix peer credentials and compare the exact configured UID. Independently revalidate active seat and generation through logind. The endpoint accepts one fixed, versioned message and one descriptor. |
| A local process sends a file, listener, or extra descriptors         | Require a connected Unix stream and check bounded frame and ancillary counts. Reject truncation, unexpected messages and descriptors, and invalid session epochs. Set close-on-exec on receipt. Close all rejected or unused descriptors.                                     |
| A malicious compositor supplies hostile protocol data                | Admit it only to the existing sandboxed WPE renderer. Keep WebKit sandboxing enabled. The operator-selected desktop controls its pixels and can disrupt presentation. It cannot select a command, file path, system unit, signing key, or credential operation.               |
| A remote website tries to use the session                            | The remote-web renderer remains a different system account with the existing input and frame IPC. No desktop connection, tokens, or desktop data enter it.                                                                                                                    |
| A daemon or Server request changes system privilege or profile       | Profile selection is a local root action. The existing update vocabulary remains fixed. Units and any profile-specific helpers must be in the signed manifest and install to fixed destinations.                                                                              |
| A downgrade or rollback loads the DRM renderer in a desktop session  | Candidate and rollback releases must contain the signed unit for the local profile before activation. Reject a release that lacks it. Install both variants through the shared unit installer and test interruption before and after the canonical unit is changed.           |

The first implementation must prove the descriptor handoff and compositor
loss behavior in a nested Weston test with distinct session and renderer
UIDs. Test incorrect peers, wrong descriptors, duplicate sessions, stale
generations, no inherited desktop fds in WebKit, and no added reads of
credentials or remote-web state. Reuse the existing migration and update
crash matrices for profile-specific transitions. The
[migration](tilecast-edge-migration-threat-review.md) and
[update](tilecast-edge-update-threat-review.md) guarantees still apply.

## Qualification and X11

The [Wayland handoff probe](../apps/edge/renderer-wpe/tests/wayland_handoff_probe.py)
ran with the release-mode renderer, WPE WebKit 2.54.3, and headless Weston
16.0.2 in an aarch64 Linux VM on 2026-11-30. The renderer could not open the
compositor socket by path under a different UID. With the passed descriptor,
it read the compositor registry and requested fullscreen. After the
compositor stopped, the renderer reported the display error and exited for
supervision. Run the probe with `--require-compositor-loss` to repeat
these checks. The probe does not use a packaged desktop service or a
physical display.

Qualify GNOME on Wayland, KDE Plasma on Wayland, and a lightweight kiosk
compositor. Record versions and physical equipment in the
[qualification ledger](tilecast-edge-qualification.md). For each
compositor, record fullscreen and output selection, resolution and scaling,
multiple outputs and hotplug, hardware and software decode, audio routing,
login and autostart, lock and unlock, logout, a compositor crash and
restart, previews, Watch Live, migration, update, failed settlement, and
rollback. A headless compositor test establishes software behavior and
does not establish physical playback or recovery.

Weston can nest on X11 and retain WPEPlatform Wayland, but the parent
X server is another display trust boundary. Igalia's WPEPlatform GTK
module also uses the existing WPE engine. Neither path has qualified
session identity, lock behavior, output evidence, or packaging for Edge.
Keep Legacy for X11 until one path meets the same acceptance criteria.
[Weston backends](https://wayland.pages.freedesktop.org/weston/toc/running-weston.html),
[Igalia WPEPlatform GTK](https://github.com/Igalia/wpe-platform-gtk),
[X11 inter-client conventions](https://www.x.org/releases/current/doc/xorg-docs/icccm/icccm.html)
