/* Wayland owns the presentation result. WPE owns the surface and commits. */
#include "wayland-presentation.h"
#include "presentation-time-client-protocol.h"

#include <wpe/wayland/wpe-wayland.h>

#define REGISTRY_TIMEOUT_MS 2000

struct TcWaylandPresentation {
  WPEViewWayland *view;
  struct wl_registry *registry;
  struct wl_callback *registry_sync;
  struct wp_presentation *presentation;
  struct wp_presentation_feedback *feedback;
  uint32_t presentation_global;
  gboolean output_seen;
  gboolean observed;
  gboolean requested;
  gboolean current_request;
  gboolean output_reported;
  WPEScreen *requested_screen;
  TcWaylandOutputCallback callback;
  gpointer callback_data;
  gulong mapped_handler;
  gulong screen_handler;
};

static void watch_next_commit (TcWaylandPresentation *watch);

static void
on_sync_output (void *data, struct wp_presentation_feedback *feedback, struct wl_output *output)
{
  (void) feedback;
  TcWaylandPresentation *watch = data;
  /* WPE binds the output. The protocol sends this event for each matching
   * wl_output proxy on the display, so Edge does not bind a second one. */
  watch->output_seen |= output != NULL;
}

static void
on_presented (void *data, struct wp_presentation_feedback *feedback, uint32_t seconds_hi, uint32_t seconds_lo,
              uint32_t nsec, uint32_t refresh, uint32_t sequence_hi, uint32_t sequence_lo, uint32_t flags)
{
  (void) feedback;
  (void) seconds_hi;
  (void) seconds_lo;
  (void) refresh;
  (void) sequence_hi;
  (void) sequence_lo;
  (void) flags;
  TcWaylandPresentation *watch = data;
  g_clear_pointer (&watch->feedback, wp_presentation_feedback_destroy);
  if (watch->presentation != NULL && watch->output_seen && nsec < 1000000000u) {
    if (!watch->observed) {
      watch->observed = TRUE;
      g_message ("wayland: compositor presented the renderer surface on an output");
    }
    gboolean mapped = FALSE;
    g_object_get (watch->view, "mapped", &mapped, NULL);
    WPEScreen *screen = wpe_view_get_screen (WPE_VIEW (watch->view));
    if (watch->current_request && mapped && screen != NULL
        && (watch->requested_screen == NULL || screen == watch->requested_screen)) {
      watch->requested = FALSE;
      watch->output_reported = TRUE;
      watch->callback (TRUE, watch->callback_data);
    }
  }
  g_clear_object (&watch->requested_screen);
  watch_next_commit (watch);
}

static void
on_discarded (void *data, struct wp_presentation_feedback *feedback)
{
  (void) feedback;
  TcWaylandPresentation *watch = data;
  g_clear_pointer (&watch->feedback, wp_presentation_feedback_destroy);
  g_clear_object (&watch->requested_screen);
  watch_next_commit (watch);
}

static const struct wp_presentation_feedback_listener feedback_listener = {
  .sync_output = on_sync_output,
  .presented = on_presented,
  .discarded = on_discarded,
};

static void
watch_next_commit (TcWaylandPresentation *watch)
{
  if (watch->view == NULL || watch->presentation == NULL || watch->feedback != NULL
      || (watch->observed && !watch->requested))
    return;
  struct wl_surface *surface = wpe_view_wayland_get_wl_surface (watch->view);
  if (surface == NULL)
    return;
  watch->output_seen = FALSE;
  watch->current_request = watch->requested;
  g_set_object (&watch->requested_screen, wpe_view_get_screen (WPE_VIEW (watch->view)));
  watch->feedback = wp_presentation_feedback (watch->presentation, surface);
  if (watch->feedback != NULL)
    wp_presentation_feedback_add_listener (watch->feedback, &feedback_listener, watch);
}

static void
on_clock_id (void *data, struct wp_presentation *presentation, uint32_t clock_id)
{
  (void) data;
  (void) presentation;
  (void) clock_id;
}

static const struct wp_presentation_listener presentation_listener = { .clock_id = on_clock_id };

static void
on_global (void *data, struct wl_registry *registry, uint32_t name, const char *interface, uint32_t version)
{
  TcWaylandPresentation *watch = data;
  if (watch->presentation != NULL || version < 1
      || !g_str_equal (interface, wp_presentation_interface.name))
    return;
  watch->presentation = wl_registry_bind (registry, name, &wp_presentation_interface, 1);
  if (watch->presentation == NULL)
    return;
  watch->presentation_global = name;
  wp_presentation_add_listener (watch->presentation, &presentation_listener, watch);
  watch_next_commit (watch);
}

static void
on_global_remove (void *data, struct wl_registry *registry, uint32_t name)
{
  (void) registry;
  TcWaylandPresentation *watch = data;
  if (watch->presentation != NULL && name == watch->presentation_global) {
    tc_wayland_presentation_reset (watch);
    g_clear_pointer (&watch->feedback, wp_presentation_feedback_destroy);
    g_clear_pointer (&watch->presentation, wp_presentation_destroy);
  }
}

static const struct wl_registry_listener registry_listener = { .global = on_global, .global_remove = on_global_remove };

static void
on_registry_sync (void *data, struct wl_callback *callback, uint32_t serial)
{
  (void) callback;
  (void) serial;
  TcWaylandPresentation *watch = data;
  g_clear_pointer (&watch->registry_sync, wl_callback_destroy);
  if (watch->view != NULL && watch->presentation == NULL)
    g_message ("wayland: compositor presentation feedback is unavailable");
}

static const struct wl_callback_listener registry_sync_listener = { .done = on_registry_sync };

static TcWaylandPresentation *
watch_registry (WPEDisplay *display, WPEViewWayland *view)
{
  struct wl_display *wl_display = wpe_display_wayland_get_wl_display (WPE_DISPLAY_WAYLAND (display));
  if (wl_display == NULL)
    return NULL;

  TcWaylandPresentation *watch = g_new0 (TcWaylandPresentation, 1);
  watch->view = view;
  watch->registry = wl_display_get_registry (wl_display);
  if (watch->registry == NULL) {
    g_free (watch);
    return NULL;
  }
  /* The display's GLib source dispatches this registry. Never wait in a
   * synchronous round trip, even when the compositor omits the interface. */
  wl_registry_add_listener (watch->registry, &registry_listener, watch);
  watch->registry_sync = wl_display_sync (wl_display);
  if (watch->registry_sync == NULL) {
    tc_wayland_presentation_free (watch);
    return NULL;
  }
  wl_callback_add_listener (watch->registry_sync, &registry_sync_listener, watch);
  return watch;
}

static void
on_surface_changed (WPEView *view, GParamSpec *property, gpointer data)
{
  (void) view;
  (void) property;
  TcWaylandPresentation *watch = data;
  if (watch->output_reported)
    tc_wayland_presentation_reset (watch);
}

TcWaylandPresentation *
tc_wayland_presentation_watch (WPEView *view, TcWaylandOutputCallback callback, gpointer data)
{
  if (!WPE_IS_VIEW_WAYLAND (view))
    return NULL;
  TcWaylandPresentation *watch = watch_registry (wpe_view_get_display (view), WPE_VIEW_WAYLAND (view));
  if (watch != NULL) {
    watch->callback = callback;
    watch->callback_data = data;
    watch->mapped_handler = g_signal_connect (view, "notify::mapped", G_CALLBACK (on_surface_changed), watch);
    watch->screen_handler = g_signal_connect (view, "notify::screen", G_CALLBACK (on_surface_changed), watch);
  }
  return watch;
}

gboolean
tc_wayland_presentation_request (TcWaylandPresentation *watch)
{
  if (watch == NULL)
    return FALSE;
  watch->requested = TRUE;
  watch_next_commit (watch);
  /* A static surface may need to submit another frame even when the last
   * request is still waiting. Only repaint a view with a current output. */
  gboolean mapped = FALSE;
  g_object_get (watch->view, "mapped", &mapped, NULL);
  return watch->presentation != NULL && mapped && wpe_view_get_screen (WPE_VIEW (watch->view)) != NULL;
}

void
tc_wayland_presentation_reset (TcWaylandPresentation *watch)
{
  if (watch == NULL)
    return;
  /* A feedback object has no server-side cancel request. Keep at most one
   * until its terminal event, but clear its association with the activation. */
  watch->requested = FALSE;
  watch->current_request = FALSE;
  if (watch->output_reported) {
    watch->output_reported = FALSE;
    watch->callback (FALSE, watch->callback_data);
  }
}

void
tc_wayland_presentation_free (TcWaylandPresentation *watch)
{
  if (watch->mapped_handler != 0)
    g_signal_handler_disconnect (watch->view, watch->mapped_handler);
  if (watch->screen_handler != 0)
    g_signal_handler_disconnect (watch->view, watch->screen_handler);
  g_clear_object (&watch->requested_screen);
  g_clear_pointer (&watch->feedback, wp_presentation_feedback_destroy);
  g_clear_pointer (&watch->presentation, wp_presentation_destroy);
  g_clear_pointer (&watch->registry_sync, wl_callback_destroy);
  g_clear_pointer (&watch->registry, wl_registry_destroy);
  g_free (watch);
}

static gboolean
on_check_timeout (gpointer data)
{
  gboolean *timed_out = data;
  *timed_out = TRUE;
  return G_SOURCE_REMOVE;
}

const char *
tc_wayland_presentation_check (WPEDisplay *display)
{
  TcWaylandPresentation *watch = watch_registry (display, NULL);
  if (watch == NULL)
    return "desktop_presentation_feedback_unavailable";

  gboolean timed_out = FALSE;
  g_autoptr (GSource) timeout = g_timeout_source_new (REGISTRY_TIMEOUT_MS);
  g_source_set_callback (timeout, on_check_timeout, &timed_out, NULL);
  g_source_attach (timeout, NULL);
  while (!timed_out && watch->registry_sync != NULL)
    g_main_context_iteration (NULL, TRUE);
  g_source_destroy (timeout);

  const char *error = NULL;
  if (watch->registry_sync != NULL)
    error = "desktop_presentation_feedback_timeout";
  else if (watch->presentation == NULL)
    error = "desktop_presentation_feedback_unavailable";
  tc_wayland_presentation_free (watch);
  return error;
}
