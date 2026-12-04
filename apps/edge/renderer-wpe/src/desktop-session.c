#include "desktop-session.h"

#include <glib-unix.h>
#include <poll.h>
#include <string.h>
#include <unistd.h>

#define LOGIN_DESTINATION "org.freedesktop.login1"
#define LOGIN_MANAGER_PATH "/org/freedesktop/login1"
#define LOGIN_MANAGER LOGIN_DESTINATION ".Manager"
#define LOGIN_SESSION LOGIN_DESTINATION ".Session"
#define PROPERTY_INTERFACE "org.freedesktop.DBus.Properties"

static GVariant *
login_call (TcDesktopSession *desktop, const char *path, const char *interface,
            const char *method, GVariant *parameters, const GVariantType *reply_type)
{
  return g_dbus_connection_call_sync (
    desktop->bus, LOGIN_DESTINATION, path, interface, method, parameters, reply_type,
    G_DBUS_CALL_FLAGS_NO_AUTO_START, 250, NULL, NULL);
}

static char *
resolve_session (TcDesktopSession *desktop, const char **reason)
{
  g_autoptr (GVariant) response = login_call (desktop, LOGIN_MANAGER_PATH, LOGIN_MANAGER, "ListSessions",
    NULL, G_VARIANT_TYPE ("(a(susso))"));
  if (!response) {
    *reason = "desktop_logind_unavailable";
    return NULL;
  }
  g_autoptr (GVariant) sessions = g_variant_get_child_value (response, 0);
  if (g_variant_n_children (sessions) > 256) {
    *reason = "desktop_session_limit";
    return NULL;
  }
  const char *id, *name, *seat, *path;
  g_autofree char *selected = NULL;
  const char *unavailable = "desktop_session_unavailable";
  guint uid, inspected = 0, graphical = 0;
  GVariantIter iterator;
  g_variant_iter_init (&iterator, sessions);
  while (g_variant_iter_loop (&iterator, "(&su&s&s&o)", &id, &uid, &name, &seat, &path)) {
    if (uid != desktop->uid)
      continue;
    if (++inspected > 4) {
      *reason = "desktop_session_limit";
      return NULL;
    }
    g_autoptr (GVariant) result = login_call (desktop, path, PROPERTY_INTERFACE, "GetAll",
      g_variant_new ("(s)", LOGIN_SESSION), G_VARIANT_TYPE ("(a{sv})"));
    if (!result) {
      *reason = "desktop_logind_unavailable";
      return NULL;
    }
    g_autoptr (GVariant) properties = g_variant_get_child_value (result, 0);
    const char *type = NULL;
    if (!g_variant_lookup (properties, "Type", "&s", &type)) {
      *reason = "desktop_session_unavailable";
      return NULL;
    }
    if (!g_str_equal (type, "wayland") && !g_str_equal (type, "x11"))
      continue;
    if (++graphical > 1) {
      *reason = "desktop_session_ambiguous";
      return NULL;
    }
    gboolean active, remote, locked;
    const char *session_class;
    if (!g_str_equal (type, "wayland") || !g_str_equal (seat, desktop->seat)) {
      unavailable = "desktop_session_incompatible";
      continue;
    }
    if (g_variant_lookup (properties, "Class", "&s", &session_class)
        && (g_str_equal (session_class, "user") || g_str_equal (session_class, "user-early"))
        && g_variant_lookup (properties, "Active", "b", &active) && active
        && g_variant_lookup (properties, "Remote", "b", &remote) && !remote
        && g_variant_lookup (properties, "LockedHint", "b", &locked)) {
      if (locked)
        unavailable = "desktop_session_locked";
      else
        selected = g_strdup (path);
    }
  }
  *reason = unavailable;
  return g_steal_pointer (&selected);
}

int
tc_desktop_session_open (TcDesktopSession *desktop, TcWaylandPurpose purpose, const char **reason)
{
  int listener = tc_wayland_systemd_listener (purpose);
  if (listener < 0) {
    *reason = "desktop_listener_unavailable";
    return -1;
  }
  /* Always drain the offer that woke the service. Leaving it queued would
   * keep that connector waiting for a lease and retrigger the service. */
  int display = tc_wayland_accept_offer (listener, desktop->uid, &desktop->channel);
  close (listener);
  if (display < 0) {
    *reason = "desktop_handoff_unavailable";
    return -1;
  }
  desktop->bus = g_bus_get_sync (G_BUS_TYPE_SYSTEM, NULL, NULL);
  if (!desktop->bus) {
    *reason = "desktop_logind_unavailable";
    close (display);
    return -1;
  }
  desktop->session = resolve_session (desktop, reason);
  if (!desktop->session) {
    close (display);
    return -1;
  }
  return display;
}

gboolean
tc_desktop_session_current (TcDesktopSession *desktop, const char **reason)
{
  struct pollfd lease = { .fd = desktop->channel, .events = POLLIN };
  if (poll (&lease, 1, 0) != 0) {
    *reason = "desktop_handoff_closed";
    return FALSE;
  }
  g_autofree char *active = resolve_session (desktop, reason);
  if (!active)
    return FALSE;
  *reason = "desktop_session_changed";
  return g_str_equal (desktop->session, active);
}

static void
invalidate (TcDesktopSession *desktop, const char *reason)
{
  g_warning ("wayland: %s", reason);
  desktop->host->exit_code = 4;
  tc_ipc_stop (desktop->host, reason);
  g_main_loop_quit (desktop->host->loop);
}

static gboolean
watch_lease (gint fd, GIOCondition condition, gpointer user_data)
{
  (void) fd;
  (void) condition;
  TcDesktopSession *desktop = user_data;
  desktop->lease_source = 0;
  invalidate (desktop, "desktop_handoff_closed");
  return G_SOURCE_REMOVE;
}

static gboolean
watch_session (gpointer user_data)
{
  TcDesktopSession *desktop = user_data;
  const char *reason = NULL;
  if (tc_desktop_session_current (desktop, &reason))
    return G_SOURCE_CONTINUE;
  desktop->session_source = 0;
  invalidate (desktop, reason);
  return G_SOURCE_REMOVE;
}

void
tc_desktop_session_watch (TcDesktopSession *desktop)
{
  desktop->lease_source = g_unix_fd_add (desktop->channel, G_IO_IN | G_IO_ERR | G_IO_HUP | G_IO_NVAL,
    watch_lease, desktop);
  desktop->session_source = g_timeout_add (1000, watch_session, desktop);
}

void
tc_desktop_session_close (TcDesktopSession *desktop)
{
  if (desktop->lease_source)
    g_source_remove (desktop->lease_source);
  if (desktop->session_source)
    g_source_remove (desktop->session_source);
  if (desktop->channel >= 0)
    close (desktop->channel);
  g_clear_pointer (&desktop->session, g_free);
  g_clear_object (&desktop->bus);
}
