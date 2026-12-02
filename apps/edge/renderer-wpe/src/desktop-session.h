#ifndef TILECAST_DESKTOP_SESSION_H
#define TILECAST_DESKTOP_SESSION_H

#include "host.h"
#include "wayland-handoff.h"

#include <gio/gio.h>
#include <sys/types.h>

typedef struct {
  TcHost *host;
  GDBusConnection *bus;
  char *session;
  const char *seat;
  uid_t uid;
  int channel;
  guint lease_source;
  guint session_source;
} TcDesktopSession;

/* A successful call returns the close-on-exec Wayland stream to the caller. */
int tc_desktop_session_open (TcDesktopSession *desktop, TcWaylandPurpose purpose, const char **reason);
gboolean tc_desktop_session_current (TcDesktopSession *desktop, const char **reason);
void tc_desktop_session_watch (TcDesktopSession *desktop);
void tc_desktop_session_close (TcDesktopSession *desktop);

#endif
