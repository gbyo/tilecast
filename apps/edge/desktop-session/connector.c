#define _POSIX_C_SOURCE 200809L
#include "wayland-handoff.h"

#include <errno.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int
main (int argc, char **argv)
{
  (void) argv;
  uid_t uid = getuid ();
  if (!uid || argc != 1) {
    fprintf (stderr, "tilecast-wayland-connector: start as the desktop user without arguments\n");
    return 2;
  }
  const char *display_name = getenv ("WAYLAND_DISPLAY");
  if (!display_name || !*display_name) {
    fprintf (stderr, "tilecast-wayland-connector: WAYLAND_DISPLAY is unavailable in this session\n");
    return 2;
  }

  /* The control socket is an ownership lease. A renderer can restart and
   * receive a fresh connection. Session shutdown kills this user process. */
  for (;;) {
    int display = tc_wayland_connect_display (uid, display_name);
    if (display >= 0) {
      int channel = tc_wayland_connect_endpoint (TC_WAYLAND_PLAYBACK);
      if (channel < 0 && (errno == ENOENT || errno == ECONNREFUSED))
        channel = tc_wayland_connect_endpoint (TC_WAYLAND_PROBE);
      int offered = channel >= 0 ? tc_wayland_offer_display (channel, display) : -1;
      close (display);
      if (channel >= 0) {
        if (offered == 0) {
          struct pollfd lease = { .fd = channel, .events = POLLIN };
          (void) poll (&lease, 1, -1);
        }
        close (channel);
      }
    }
    sleep (1);
  }
}
