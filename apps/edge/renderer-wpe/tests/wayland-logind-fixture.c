/* Test-only logind service for the desktop connector/renderer integration. */
#include <gio/gio.h>
#include <stdio.h>
#include <stdlib.h>

#define MANAGER "/org/freedesktop/login1"
#define SESSION MANAGER "/session/_1"
#define OTHER_SESSION MANAGER "/session/_2"
#define LOGIN "org.freedesktop.login1"

static const char *state;
static guint desktop_uid;

static void
list_sessions (GDBusConnection *connection, const char *sender, const char *object, const char *interface,
               const char *method, GVariant *input, GDBusMethodInvocation *invocation, gpointer user_data)
{
  GVariantBuilder sessions;
  g_variant_builder_init (&sessions, G_VARIANT_TYPE ("a(susso)"));
  if (!g_file_test (state, G_FILE_TEST_IS_SYMLINK))
    g_variant_builder_add (&sessions, "(susso)", "1", desktop_uid, "desktop", "seat0", SESSION);
  if (g_file_test (state, G_FILE_TEST_IS_DIR))
    g_variant_builder_add (&sessions, "(susso)", "2", desktop_uid, "desktop", "seat-other", OTHER_SESSION);
  g_dbus_method_invocation_return_value (invocation, g_variant_new ("(a(susso))", &sessions));
}

static GVariant *
session_property (GDBusConnection *connection, const char *sender, const char *object, const char *interface,
                  const char *property, GError **error, gpointer user_data)
{
  if (g_str_equal (property, "Type"))
    return g_variant_new_string ("wayland");
  if (g_str_equal (property, "Class"))
    return g_variant_new_string ("user");
  if (g_str_equal (property, "Active"))
    return g_variant_new_boolean (g_str_equal (object, SESSION));
  if (g_str_equal (property, "Remote"))
    return g_variant_new_boolean (FALSE);
  if (g_str_equal (property, "LockedHint"))
    return g_variant_new_boolean (g_file_test (state, G_FILE_TEST_IS_REGULAR));
  g_assert_not_reached ();
}

static void
acquired (GDBusConnection *bus, const char *name, gpointer user_data)
{
  g_print ("ready\n");
  fflush (stdout);
}

int
main (int argc, char **argv)
{
  if (argc != 3)
    return 2;
  desktop_uid = atoi (argv[1]);
  state = argv[2];
  static const char xml[] = "<node>"
    "<interface name='" LOGIN ".Manager'>"
    "<method name='ListSessions'><arg type='a(susso)' direction='out'/></method>"
    "</interface>"
    "<interface name='" LOGIN ".Session'>"
    "<property name='Type' type='s' access='read'/>"
    "<property name='Class' type='s' access='read'/>"
    "<property name='Active' type='b' access='read'/>"
    "<property name='Remote' type='b' access='read'/>"
    "<property name='LockedHint' type='b' access='read'/>"
    "</interface></node>";
  static const GDBusInterfaceVTable manager = { .method_call = list_sessions };
  static const GDBusInterfaceVTable session = { .get_property = session_property };
  g_autoptr (GDBusNodeInfo) info = g_dbus_node_info_new_for_xml (xml, NULL);
  g_autoptr (GDBusConnection) bus = g_bus_get_sync (G_BUS_TYPE_SYSTEM, NULL, NULL);
  if (!bus || !g_dbus_connection_register_object (bus, MANAGER, info->interfaces[0], &manager, NULL, NULL, NULL)
      || !g_dbus_connection_register_object (bus, SESSION, info->interfaces[1], &session, NULL, NULL, NULL)
      || !g_dbus_connection_register_object (bus, OTHER_SESSION, info->interfaces[1], &session, NULL, NULL, NULL))
    return 1;
  guint owner = g_bus_own_name_on_connection (bus, LOGIN, G_BUS_NAME_OWNER_FLAGS_NONE, acquired, NULL, NULL, NULL);
  g_autoptr (GMainLoop) loop = g_main_loop_new (NULL, FALSE);
  g_main_loop_run (loop);
  g_bus_unown_name (owner);
  return 0;
}
