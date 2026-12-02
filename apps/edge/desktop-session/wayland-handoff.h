#ifndef TILECAST_WAYLAND_HANDOFF_H
#define TILECAST_WAYLAND_HANDOFF_H

#include <sys/types.h>

#define TC_WAYLAND_ENDPOINT "/run/tilecast-edge-desktop/wayland.sock"
#define TC_WAYLAND_PROBE_ENDPOINT "/run/tilecast-edge-desktop/probe.sock"

typedef enum {
  TC_WAYLAND_PLAYBACK,
  TC_WAYLAND_PROBE,
} TcWaylandPurpose;

/* The caller owns each returned descriptor. Negative results set errno. */
int tc_wayland_connect_endpoint (TcWaylandPurpose purpose);
int tc_wayland_connect_display (uid_t uid, const char *name);
int tc_wayland_offer_display (int channel, int display);
int tc_wayland_receive_display (int channel, uid_t desktop_uid);
int tc_wayland_systemd_listener (TcWaylandPurpose purpose);
int tc_wayland_accept_offer (int listener, uid_t desktop_uid, int *channel);

#endif
