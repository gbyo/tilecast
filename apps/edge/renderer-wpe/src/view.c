/*
 * The web view and the native/JS bridge.
 *
 * Security model (docs/tilecast-edge.md §10.2–10.3, §17):
 *   - The view loads only tilecast://runtime/index.html, the shared Tilecast
 *     Player Runtime (packages/player-runtime) that Electron also hosts.
 *     Navigations are confined to the runtime tree plus exact daemon-minted
 *     tcwidget://cap/ sandbox-frame URIs; every other navigation, new window
 *     and permission request is refused.
 *   - The bridge script is injected only into the top frame of pages under
 *     tilecast://runtime/. Remote content never gets the bridge, and
 *     in this renderer version no remote content is loaded at all.
 *   - Page → host messages are a closed set of types. The host copies known,
 *     bounded fields into IPC events; it never forwards page objects as-is.
 *   - Host → page calls pass data as GVariant arguments to a fixed function
 *     body; nothing is concatenated into JavaScript source.
 */
#include "host.h"
#include "validate.h"
#include "remote-web.h"
#include "frame-navigation.h"

#include <glib/gstdio.h>
#include <string.h>

#define RUNTIME_URI "tilecast://runtime/index.html"
#define MAX_TEXT 240
#define WAYLAND_OUTPUT_INTERVAL_SECONDS 10

static void
deliver_done (GObject *source, GAsyncResult *result, gpointer user_data)
{
  (void) user_data;
  g_autoptr (GError) error = NULL;
  g_autoptr (JSCValue) value =
    webkit_web_view_call_async_javascript_function_finish (WEBKIT_WEB_VIEW (source), result, &error);
  if (error != NULL)
    g_warning ("view: runtime delivery failed: %s", error->message);
}

void
tc_view_deliver (TcHost *host, const char *name, const char *json)
{
  static const char body[] =
    "return globalThis.__tilecastHost ? globalThis.__tilecastHost.receive(name, json) : false;";
  GVariantBuilder builder;
  g_variant_builder_init (&builder, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add (&builder, "{sv}", "name", g_variant_new_string (name));
  g_variant_builder_add (&builder, "{sv}", "json", g_variant_new_string (json));
  webkit_web_view_call_async_javascript_function (host->view, body, -1, g_variant_builder_end (&builder), NULL,
                                                  NULL, NULL, deliver_done, host);
}

void
tc_view_reply_json (TcHost *host, WebKitScriptMessageReply *reply, const char *json)
{
  JSCContext *context = g_object_get_data (G_OBJECT (host->view), "tc-js-context");
  if (context == NULL) {
    webkit_script_message_reply_return_error_message (reply, "runtime context unavailable");
    return;
  }
  g_autoptr (JSCValue) value = jsc_value_new_from_json (context, json);
  webkit_script_message_reply_return_value (reply, value);
}

/* A live native process with an unready WebKit document cannot play anything.
 * Keep one monotonic deadline across repeated web-process terminations. */
static gboolean
runtime_ready_timeout (gpointer user_data)
{
  TcHost *host = user_data;
  host->runtime_ready_source = 0;
  if (!host->runtime_ready) {
    g_warning ("view: runtime readiness timed out; restarting renderer");
    host->exit_code = 1;
    tc_ipc_stop (host, "runtime_not_ready");
    g_main_loop_quit (host->loop);
  }
  return G_SOURCE_REMOVE;
}

static void
load_runtime (TcHost *host)
{
  if (host->runtime_ready_source == 0)
    host->runtime_ready_source = g_timeout_add_seconds (90, runtime_ready_timeout, host);
  webkit_web_view_load_uri (host->view, RUNTIME_URI);
}

void
tc_view_reload_runtime (TcHost *host)
{
  g_clear_handle_id (&host->reload_source, g_source_remove);
  tc_view_reset_wayland_output (host);
  /* The document that owned the remote web surfaces is going away. */
  tc_remote_web_reset (host);
  host->runtime_ready = FALSE;
  g_clear_pointer (&host->runtime_support, json_node_unref);
  load_runtime (host);
}

void
tc_view_resolve_reply (TcHost *host, const char *request_id, const char *result_json, const char *error_message)
{
  WebKitScriptMessageReply *reply = g_hash_table_lookup (host->pending_replies, request_id);
  if (reply == NULL)
    return;
  if (result_json != NULL) {
    JSCContext *context = g_object_get_data (G_OBJECT (host->view), "tc-js-context");
    if (context != NULL) {
      g_autoptr (JSCValue) value = jsc_value_new_from_json (context, result_json);
      webkit_script_message_reply_return_value (reply, value);
    } else {
      webkit_script_message_reply_return_error_message (reply, "runtime context unavailable");
    }
  } else {
    webkit_script_message_reply_return_error_message (reply, error_message ? error_message : "error");
  }
  g_hash_table_remove (host->pending_replies, request_id);
}

/* Copies a bounded string member into the builder, or fails. */
static gboolean
copy_string (JsonBuilder *builder, JsonObject *source, const char *member, gboolean required, gsize max)
{
  const char *value = json_object_get_string_member_with_default (source, member, NULL);
  if (value == NULL)
    return !required;
  if (strlen (value) > max * 4 || !g_utf8_validate (value, -1, NULL) || g_utf8_strlen (value, -1) > (glong) max)
    return FALSE;
  json_builder_set_member_name (builder, member);
  json_builder_add_string_value (builder, value);
  return TRUE;
}

/* Adds {"activation": {"activationId", "generation"}} from the page message. */
static gboolean
copy_activation (JsonBuilder *builder, JsonObject *message)
{
  JsonObject *activation = json_object_get_object_member (message, "activation");
  if (activation == NULL)
    return FALSE;
  const char *id = json_object_get_string_member_with_default (activation, "activationId", NULL);
  gint64 generation = json_object_get_int_member_with_default (activation, "generation", -1);
  if (id == NULL || strlen (id) != 36 || generation < 0)
    return FALSE;
  json_builder_set_member_name (builder, "activation");
  json_builder_begin_object (builder);
  json_builder_set_member_name (builder, "activationId");
  json_builder_add_string_value (builder, id);
  json_builder_set_member_name (builder, "generation");
  json_builder_add_int_value (builder, generation);
  json_builder_end_object (builder);
  return TRUE;
}

static gboolean
copy_count (JsonBuilder *builder, JsonObject *source, const char *member)
{
  gint64 value = json_object_get_int_member_with_default (source, member, -1);
  if (value < 0 || value > G_MAXINT32)
    return FALSE;
  json_builder_set_member_name (builder, member);
  json_builder_add_int_value (builder, value);
  return TRUE;
}

#define MAX_INTERACTION_ACTIONS 64

/* What a visitor session counted: pages, and each tap action by its Layout and
 * placement. tilecastd validates the identifiers. */
static gboolean
copy_visit (JsonBuilder *builder, JsonObject *message)
{
  JsonNode *node = json_object_get_member (message, "actions");
  if (node == NULL || !JSON_NODE_HOLDS_ARRAY (node) || !copy_count (builder, message, "pages"))
    return FALSE;
  JsonArray *actions = json_node_get_array (node);
  guint length = json_array_get_length (actions);
  if (length > MAX_INTERACTION_ACTIONS)
    return FALSE;
  json_builder_set_member_name (builder, "away");
  json_builder_add_boolean_value (builder, json_object_get_boolean_member_with_default (message, "away", FALSE));
  json_builder_set_member_name (builder, "actions");
  json_builder_begin_array (builder);
  gboolean ok = TRUE;
  for (guint i = 0; i < length && ok; i++) {
    JsonNode *entry = json_array_get_element (actions, i);
    if (!JSON_NODE_HOLDS_OBJECT (entry))
      return FALSE;
    JsonObject *action = json_node_get_object (entry);
    json_builder_begin_object (builder);
    ok = copy_string (builder, action, "layoutId", TRUE, 36) && copy_string (builder, action, "placementId", TRUE, 36)
         && copy_count (builder, action, "count");
    json_builder_end_object (builder);
  }
  json_builder_end_array (builder);
  return ok;
}

static const char *const EVIDENCE_KINDS[] = {
  "item_started", "item_transition", "video_progress", "image_shown", "widget_shown", "widget_empty",
  "widget_alive", "layout_shown", "layout_alive", "layout_zone_rendered", "layout_zone_declared",
  "layout_zone_rotating", "website_loaded", "website_alive", "frame_changed", "surface_shown", NULL,
};

static gboolean
is_evidence_kind (const char *kind)
{
  for (guint i = 0; EVIDENCE_KINDS[i] != NULL; i++) {
    if (g_strcmp0 (kind, EVIDENCE_KINDS[i]) == 0)
      return TRUE;
  }
  return FALSE;
}

static void
on_wayland_output (gboolean presented, gpointer data)
{
  TcHost *host = data;
  if (!host->wayland_output_enabled || host->current_activation_id == NULL)
    return;
  g_autoptr (JsonBuilder) builder = json_builder_new ();
  json_builder_begin_object (builder);
  json_builder_set_member_name (builder, "activation");
  json_builder_begin_object (builder);
  json_builder_set_member_name (builder, "activationId");
  json_builder_add_string_value (builder, host->current_activation_id);
  json_builder_set_member_name (builder, "generation");
  json_builder_add_int_value (builder, host->current_generation);
  json_builder_end_object (builder);
  json_builder_set_member_name (builder, "state");
  json_builder_add_string_value (builder, presented ? "presented" : "unavailable");
  json_builder_end_object (builder);
  tc_ipc_send_event (host, "renderer.output", json_builder_get_root (builder));
}

void
tc_view_reset_wayland_output (TcHost *host)
{
  g_clear_handle_id (&host->wayland_output_timer, g_source_remove);
  tc_wayland_presentation_reset (host->wayland_presentation);
}

static gboolean
refresh_wayland_output (gpointer data)
{
  TcHost *host = data;
  if (tc_wayland_presentation_request (host->wayland_presentation)) {
    /* WebKit invalidates the view when its backing color changes. The trusted
     * Runtime paints an opaque viewport over it, including on status screens.
     * The new commit uses WPE's normal buffer and damage path. */
    host->wayland_repaint_alternate = !host->wayland_repaint_alternate;
    double black = host->wayland_repaint_alternate ? 1.0 / 255.0 : 0;
    WebKitColor underlay = { black, black, black, 1.0 };
    webkit_web_view_set_background_color (host->view, &underlay);
  }
  return G_SOURCE_CONTINUE;
}

static void
request_wayland_output (TcHost *host, JsonObject *message, const char *event)
{
  if (!host->wayland_output_enabled)
    return;
  JsonObject *activation = json_object_get_object_member (message, "activation");
  if (g_strcmp0 (json_object_get_string_member_with_default (activation, "activationId", NULL),
                 host->current_activation_id) != 0
      || json_object_get_int_member_with_default (activation, "generation", -1) != host->current_generation)
    return;
  if (g_str_equal (event, "presentation.rejected")) {
    tc_view_reset_wayland_output (host);
  } else if (g_str_equal (event, "renderer.progress")) {
    const char *kind = json_object_get_string_member_with_default (message, "kind", "");
    if (g_str_equal (kind, "item_started") || g_str_equal (kind, "item_transition"))
      tc_view_reset_wayland_output (host);
    else if (host->wayland_output_timer == 0
             && (g_str_equal (kind, "surface_shown") || g_str_equal (kind, "image_shown")
                 || g_str_equal (kind, "video_progress") || g_str_equal (kind, "frame_changed")
                 || g_str_equal (kind, "widget_shown") || g_str_equal (kind, "layout_shown")
                 || g_str_equal (kind, "layout_zone_rendered") || g_str_equal (kind, "website_loaded"))) {
      host->wayland_output_timer = g_timeout_add_seconds (WAYLAND_OUTPUT_INTERVAL_SECONDS, refresh_wayland_output, host);
      refresh_wayland_output (host);
    }
  }
}

static void
forward_page_message (TcHost *host, JsonObject *message)
{
  const char *type = json_object_get_string_member_with_default (message, "type", "");
  if (g_strcmp0 (type, "diagnostics.visual_trace") == 0) {
    /* Written only to the local trace file, never to tilecastd. Without
     * --visual-trace the page has no sink and sends nothing; a message that
     * arrives anyway is dropped here. */
    tc_visual_trace_page_message (host->trace, message);
    return;
  }
  if (g_strcmp0 (type, "runtime.ready") == 0) {
    host->runtime_ready = FALSE;
    g_clear_pointer (&host->runtime_support, json_node_unref);
    JsonNode *support = json_object_get_member (message, "support");
    if (support != NULL && !JSON_NODE_HOLDS_NULL (support)) {
      if (!tc_runtime_support_valid (support))
        return;
      host->runtime_support = json_node_copy (support);
    }
    host->runtime_ready = TRUE;
    g_clear_handle_id (&host->runtime_ready_source, g_source_remove);
    tc_visual_trace_document_ready (host->trace);
    tc_protocol_send_ready (host);
    if (host->current_plugins_json != NULL)
      tc_view_deliver (host, "plugin.state", host->current_plugins_json);
    tc_protocol_deliver_activation (host);
    return;
  }

  if (g_str_has_prefix (type, "remote_web.")) {
    if (g_strcmp0 (type, "remote_web.recovered") == 0)
      g_message ("view: a remote web surface recovered");
    else
      tc_remote_web_page_message (host, type, message);
    return;
  }

  g_autoptr (JsonBuilder) builder = json_builder_new ();
  json_builder_begin_object (builder);
  const char *event = NULL;
  gboolean ok = copy_activation (builder, message);
  if (g_strcmp0 (type, "presentation.accepted") == 0) {
    event = "presentation.accepted";
  } else if (g_strcmp0 (type, "presentation.rejected") == 0) {
    event = "presentation.rejected";
    ok = ok && copy_string (builder, message, "code", TRUE, 64) && copy_string (builder, message, "message", TRUE, MAX_TEXT);
  } else if (g_strcmp0 (type, "renderer.progress") == 0) {
    event = "renderer.progress";
    const char *kind = json_object_get_string_member_with_default (message, "kind", NULL);
    ok = ok && is_evidence_kind (kind) && copy_string (builder, message, "itemId", FALSE, 160)
         && copy_string (builder, message, "zoneId", FALSE, 160);
    if (ok) {
      json_builder_set_member_name (builder, "kind");
      json_builder_add_string_value (builder, kind);
    }
  } else if (g_strcmp0 (type, "renderer.item_error") == 0) {
    event = "renderer.item_error";
    ok = ok && copy_string (builder, message, "itemId", FALSE, 160) && copy_string (builder, message, "code", TRUE, 64)
         && copy_string (builder, message, "message", TRUE, MAX_TEXT);
  } else if (g_strcmp0 (type, "renderer.interaction_session") == 0) {
    event = "renderer.interaction_session";
    ok = ok && copy_string (builder, message, "sessionId", TRUE, 64) && copy_string (builder, message, "state", TRUE, 16)
         && copy_visit (builder, message);
    if (g_strcmp0 (json_object_get_string_member_with_default (message, "state", NULL), "active") == 0) {
      gint64 limit = json_object_get_int_member_with_default (message, "maxSessionSeconds", -1);
      ok = ok && limit > 0 && limit <= G_MAXINT32;
      json_builder_set_member_name (builder, "maxSessionSeconds");
      json_builder_add_int_value (builder, limit);
      /* A page that does not say so may show what a visitor types. */
      json_builder_set_member_name (builder, "privateInput");
      json_builder_add_boolean_value (builder,
                                      json_object_get_boolean_member_with_default (message, "privateInput", TRUE));
    } else {
      ok = ok && copy_string (builder, message, "reason", TRUE, 32);
    }
  } else {
    ok = FALSE;
  }
  json_builder_end_object (builder);
  if (!ok || event == NULL) {
    g_warning ("view: dropping unrecognized page message");
    return;
  }
  if (tc_ipc_send_event (host, event, json_builder_get_root (builder)))
    request_wayland_output (host, message, event);
}

static JsonObject *
parse_message (JSCValue *value, JsonParser *parser)
{
  if (!jsc_value_is_object (value))
    return NULL;
  g_autofree char *json = jsc_value_to_json (value, 0);
  if (json == NULL || strlen (json) > 64 * 1024 || !json_parser_load_from_data (parser, json, -1, NULL))
    return NULL;
  JsonNode *root = json_parser_get_root (parser);
  return root && JSON_NODE_HOLDS_OBJECT (root) ? json_node_get_object (root) : NULL;
}

static void
on_script_message (WebKitUserContentManager *manager, JSCValue *value, gpointer user_data)
{
  (void) manager;
  TcHost *host = user_data;
  g_autoptr (JsonParser) parser = json_parser_new_immutable ();
  JsonObject *message = parse_message (value, parser);
  if (message != NULL)
    forward_page_message (host, message);
}

static gboolean
on_script_request (WebKitUserContentManager *manager, JSCValue *value, WebKitScriptMessageReply *reply,
                   gpointer user_data)
{
  (void) manager;
  TcHost *host = user_data;
  g_autoptr (JsonParser) parser = json_parser_new_immutable ();
  JsonObject *message = parse_message (value, parser);
  const char *type = message ? json_object_get_string_member_with_default (message, "type", "") : "";
  g_object_set_data_full (G_OBJECT (host->view), "tc-js-context", g_object_ref (jsc_value_get_context (value)),
                          g_object_unref);
  if (g_strcmp0 (type, "remote_web.create") == 0) {
    tc_remote_web_create (host, message, reply);
    return TRUE;
  }
  /* A fixed set of requests, each with a fixed parameter shape. */
  gboolean setup = g_strcmp0 (type, "setup.submit_server_url") == 0;
  gboolean resume = g_strcmp0 (type, "setup.resume_phone_setup") == 0;
  gboolean respond = g_strcmp0 (type, "setup.respond_phone_setup") == 0;
  gboolean discovery = g_strcmp0 (type, "discovery.list") == 0;
  if (!setup && !resume && !respond && !discovery) {
    webkit_script_message_reply_return_error_message (reply, "unsupported request");
    return TRUE;
  }
  g_autoptr (JsonBuilder) params = json_builder_new ();
  json_builder_begin_object (params);
  gboolean ok = setup ? copy_string (params, message, "url", TRUE, 512) : TRUE;
  if (respond)
    ok = copy_string (params, message, "code", TRUE, 8)
         && copy_string (params, message, "decision", TRUE, 7);
  json_builder_end_object (params);
  g_autofree char *id = NULL;
  if (!ok || !tc_ipc_send_request (host, type, json_builder_get_root (params), &id)) {
    webkit_script_message_reply_return_error_message (reply, ok ? "tilecastd is not reachable" : "invalid address");
    return TRUE;
  }
  g_object_set_data_full (G_OBJECT (host->view), "tc-js-context", g_object_ref (jsc_value_get_context (value)),
                          g_object_unref);
  g_hash_table_insert (host->pending_replies, g_steal_pointer (&id), webkit_script_message_reply_ref (reply));
  return TRUE;
}

static gboolean
on_decide_policy (WebKitWebView *view, WebKitPolicyDecision *decision, WebKitPolicyDecisionType type, gpointer data)
{
  (void) view;
  TcHost *host = data;
  if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE)
    return FALSE;
  WebKitNavigationAction *action =
    webkit_navigation_policy_decision_get_navigation_action (WEBKIT_NAVIGATION_POLICY_DECISION (decision));
  const char *uri = webkit_uri_request_get_uri (webkit_navigation_action_get_request (action));
  /* Sandbox frames are iframe navigations to exact daemon-minted capability
   * URIs, each carrying the executor's `#hello` attach fragment (read back
   * from location.hash inside the frame). The fragment never reaches the
   * capability resolver — schemes.c strips it — so the policy judges the
   * bare URI with the same exact matcher. The served document stays
   * confined: an opaque origin under the response `sandbox allow-scripts`
   * directive, no bridge injection outside the tilecast://runtime/ top
   * frame, and no daemon access except through the runtime's relay.
   * Top-level navigation still cannot leave the runtime tree or reach an
   * unminted URI. */
  g_autofree char *bare = g_strdup (uri);
  if (bare != NULL) {
    char *hash = strchr (bare, '#');
    if (hash != NULL)
      *hash = '\0';
  }
  gboolean trusted = g_str_has_prefix (uri, "tilecast://runtime/")
                     || (tc_is_widget_capability_uri (bare) && tc_host_find_frame (host, bare) != NULL);
  if (type == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION && trusted) {
    webkit_policy_decision_use (decision);
  } else {
    g_warning ("view: refused navigation away from the trusted runtime");
    webkit_policy_decision_ignore (decision);
  }
  return TRUE;
}

static gboolean
on_permission_request (WebKitWebView *view, WebKitPermissionRequest *request, gpointer data)
{
  (void) view;
  (void) data;
  /* Microphone, camera, geolocation, notifications: never granted. */
  webkit_permission_request_deny (request);
  return TRUE;
}

static gboolean
reload_after_termination (gpointer user_data)
{
  TcHost *host = user_data;
  host->reload_source = 0;
  tc_view_reload_runtime (host);
  return G_SOURCE_REMOVE;
}

/* The renderer process stays; the runtime document reloads, with a bounded
 * backoff when the web process keeps ending (crash-policy.h). The daemon sees
 * renderer.health degraded on every termination and escalates on its own
 * ladder; a reload or restart it asks for replaces a pending delayed reload. */
static void
on_web_process_terminated (WebKitWebView *view, WebKitWebProcessTerminationReason reason, gpointer user_data)
{
  (void) view;
  TcHost *host = user_data;
  host->web_process_terminations++;
  /* Read before the reset below lets the surfaces go. */
  gboolean gpu_frames = tc_remote_web_gpu_frames_live (host);
  TcCrashDecision decision = tc_crash_policy_note (&host->crash_policy, g_get_monotonic_time (), gpu_frames);
  if (decision.delay_ms == 0)
    g_warning ("view: web process terminated (reason %d); reloading the runtime", (int) reason);
  else
    g_warning ("view: web process terminated (reason %d), %u times in a row; reloading the runtime in %u ms",
               (int) reason, host->crash_policy.consecutive, decision.delay_ms);
  /* The dead process's last buffer is not what the display will show. */
  tc_preview_clear_presented_buffer (host);
  tc_view_reset_wayland_output (host);
  tc_remote_web_reset (host);
  /* Nothing is delivered to the dead document from here on. */
  host->runtime_ready = FALSE;
  const char *failure_code = "renderer_process_unknown";
  switch (reason) {
  case WEBKIT_WEB_PROCESS_CRASHED:
    failure_code = "renderer_process_crashed";
    break;
  case WEBKIT_WEB_PROCESS_EXCEEDED_MEMORY_LIMIT:
    failure_code = "renderer_process_oom";
    break;
  case WEBKIT_WEB_PROCESS_TERMINATED_BY_API:
    failure_code = "renderer_process_terminated";
    break;
  }
  tc_protocol_send_health (host, "degraded", failure_code);
  if (decision.frame_fallback && tc_remote_web_frame_fallback (host))
    g_warning ("view: the web process ended %u times while it showed GPU frames from the remote web helper; "
               "Websites use software frames for %d days",
               TC_CRASH_FALLBACK_COUNT, TC_FALLBACK_TTL_S / (24 * 60 * 60));
  if (decision.delay_ms == 0) {
    tc_view_reload_runtime (host);
    return;
  }
  g_clear_handle_id (&host->reload_source, g_source_remove);
  host->reload_source = g_timeout_add (decision.delay_ms, reload_after_termination, host);
}

static gboolean
on_load_failed (WebKitWebView *view, WebKitLoadEvent event, char *uri, GError *error, gpointer user_data)
{
  (void) view;
  (void) event;
  (void) uri;
  (void) user_data;
  g_warning ("view: runtime load failed: %s", error->message);
  return FALSE;
}

static char *
read_bridge_script (TcHost *host, const char *name, GError **error)
{
  g_autofree char *path = g_build_filename (host->runtime_dir, name, NULL);
  char *contents = NULL;
  if (!g_file_get_contents (path, &contents, NULL, error))
    return NULL;
  return contents;
}

/* --visual-trace: the Runtime's trace sink, injected into the page world of
 * the trusted top document only, before the Runtime loads. Deep mode adds a
 * fixed constant before it; nothing variable is ever placed in script
 * source. The sink forwards batches through the native relay as
 * "diagnostics.visual_trace" reports, which forward_page_message writes to
 * the trace file and nowhere else. */
static const char VISUAL_TRACE_DEEP_SCRIPT[] =
  "Object.defineProperty(globalThis, '__tilecastVisualTraceDeep', { value: true, configurable: true });";

static gboolean
add_visual_trace_scripts (TcHost *host, WebKitUserContentManager *manager, const char *const *allow, GError **error)
{
  g_autofree char *sink = read_bridge_script (host, "tilecast-visual-trace.js", error);
  if (sink == NULL)
    return FALSE;
  if (host->visual_trace_deep) {
    g_autoptr (WebKitUserScript) deep = webkit_user_script_new (
      VISUAL_TRACE_DEEP_SCRIPT, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START,
      allow, NULL);
    tc_visual_trace_add_script (host->trace, manager, deep);
  }
  g_autoptr (WebKitUserScript) script = webkit_user_script_new (
    sink, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, allow, NULL);
  tc_visual_trace_add_script (host->trace, manager, script);
  return TRUE;
}

/* How long a release renderer waits for the media socket before it builds the
 * web context. The release self-test starts the renderer before its host
 * binds the socket, and the self-test renderer is not restarted. Development
 * and CI builds do not sandbox and do not wait. */
#ifdef TILECAST_ALLOW_UNSANDBOXED_WEBKIT
#define MEDIA_SOCKET_WAIT_MS 0
#else
#define MEDIA_SOCKET_WAIT_MS 30000
#endif

/* WebKit refuses to add a path to the sandbox that does not exist yet
 * ("must be created before adding it to the sandbox"), and the renderer can
 * start before the daemon has bound its media socket (the release self-test
 * starts the renderer first). Wait for it, bounded. */
static gboolean
wait_for_path (const char *path, guint timeout_ms)
{
  for (guint waited = 0; waited < timeout_ms; waited += 100) {
    if (g_file_test (path, G_FILE_TEST_EXISTS))
      return TRUE;
    g_usleep (100 * 1000);
  }
  return g_file_test (path, G_FILE_TEST_EXISTS);
}

static gboolean
media_socket_identity (const char *path, guint64 *dev, guint64 *ino)
{
  GStatBuf st;
  if (g_stat (path, &st) != 0)
    return FALSE;
  *dev = (guint64) st.st_dev;
  *ino = (guint64) st.st_ino;
  return TRUE;
}

gboolean
tc_view_media_socket_stale (TcHost *host)
{
  guint64 dev = 0, ino = 0;
  if (!media_socket_identity (host->media_socket, &dev, &ino))
    return FALSE;
  return !host->media_identity_known || dev != host->media_dev || ino != host->media_ino;
}

gboolean
tc_view_create (TcHost *host, GError **error)
{
  g_autofree char *bridge = read_bridge_script (host, "tilecast-bridge.js", error);
  if (bridge == NULL)
    return FALSE;
  g_autofree char *relay = read_bridge_script (host, "tilecast-native-relay.js", error);
  if (relay == NULL)
    return FALSE;

  host->web_context = webkit_web_context_new ();
  /* The web-process sandbox sees the media plugin; media bytes are provided
   * by tilecastd over its capability socket. */
  webkit_web_context_add_path_to_sandbox (host->web_context, host->gst_plugin_dir, TRUE);
  if (!wait_for_path (host->media_socket, MEDIA_SOCKET_WAIT_MS))
    g_warning ("view: %s does not exist yet; video needs the renderer restarted once the daemon is up",
               host->media_socket);
  host->media_identity_known = media_socket_identity (host->media_socket, &host->media_dev, &host->media_ino);
  webkit_web_context_add_path_to_sandbox (host->web_context, host->media_socket, TRUE);
  /* tcwebsrc connects to the helper's frame sockets from the web process.
   * The directory is the helper's; the renderer unit's supplementary
   * group tilecast-web is what lets it connect. */
  /* The directory must exist when the web process starts and keep its
   * inode across helper restarts: tmpfiles.d creates it and the helper unit
   * preserves it (RuntimeDirectoryPreserve=yes). */
  if (g_file_test (host->web_frames_dir, G_FILE_TEST_IS_DIR))
    webkit_web_context_add_path_to_sandbox (host->web_context, host->web_frames_dir, TRUE);
  /* tcpresentsrc connects to the AirPlay relay sockets (present-relay.c). The
   * web process has its own network namespace, so the relay is the only way
   * the forwarded RTP reaches it. */
  if (host->present_dir != NULL)
    webkit_web_context_add_path_to_sandbox (host->web_context, host->present_dir, TRUE);
  host->network_session = webkit_network_session_new_ephemeral ();
  tc_schemes_register (host);

  WebKitSettings *settings = webkit_settings_new ();
  webkit_settings_set_enable_developer_extras (settings, FALSE);
  webkit_settings_set_enable_media_stream (settings, FALSE);
  webkit_settings_set_media_playback_requires_user_gesture (settings, FALSE);
  webkit_settings_set_enable_write_console_messages_to_stdout (settings, host->console_to_stderr);
  webkit_settings_set_javascript_can_open_windows_automatically (settings, FALSE);

  WebKitUserContentManager *manager = webkit_user_content_manager_new ();
  if (!tc_frame_navigation_install (manager, error)) {
    g_object_unref (settings);
    g_object_unref (manager);
    return FALSE;
  }
  static const char *const allow[] = { "tilecast://runtime/index.html", NULL };
  static const char *const world = "tilecast-native";
  g_autoptr (WebKitUserScript) native_script = webkit_user_script_new_for_world (
    relay, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, world, allow, NULL);
  webkit_user_content_manager_add_script (manager, native_script);
  /* The trace file opens first: without a recorder the page gets no sink, so
   * the Runtime records (and deep mode samples) nothing it cannot keep. */
  if (host->visual_trace)
    host->trace = tc_visual_trace_start (host, host->visual_trace_dir, host->visual_trace_seconds,
                                         host->visual_trace_deep);
  if (host->trace != NULL && !add_visual_trace_scripts (host, manager, allow, error)) {
    g_clear_pointer (&host->trace, tc_visual_trace_stop);
    g_object_unref (settings);
    g_object_unref (manager);
    return FALSE;
  }
  g_autoptr (WebKitUserScript) script = webkit_user_script_new (
    bridge, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, allow, NULL);
  webkit_user_content_manager_add_script (manager, script);
  g_signal_connect (manager, "script-message-received::tilecast", G_CALLBACK (on_script_message), host);
  g_signal_connect (manager, "script-message-with-reply-received::tilecastRequest", G_CALLBACK (on_script_request),
                    host);
  if (!webkit_user_content_manager_register_script_message_handler (manager, "tilecast", world)
      || !webkit_user_content_manager_register_script_message_handler_with_reply (manager, "tilecastRequest", world)) {
    g_set_error_literal (error, G_IO_ERROR, G_IO_ERROR_FAILED, "native script world could not register");
    g_object_unref (manager);
    return FALSE;
  }

  host->view = g_object_new (WEBKIT_TYPE_WEB_VIEW, "display", host->display, "web-context", host->web_context,
                             "network-session", host->network_session, "settings", settings,
                             "user-content-manager", manager, NULL);
  g_object_unref (settings);
  g_object_unref (manager);
  g_object_ref_sink (host->view);

  WebKitColor black = { 0, 0, 0, 1 };
  webkit_web_view_set_background_color (host->view, &black);
  g_signal_connect (host->view, "decide-policy", G_CALLBACK (on_decide_policy), host);
  g_signal_connect (host->view, "permission-request", G_CALLBACK (on_permission_request), host);
  g_signal_connect (host->view, "web-process-terminated", G_CALLBACK (on_web_process_terminated), host);
  g_signal_connect (host->view, "load-failed", G_CALLBACK (on_load_failed), host);

  WPEView *wpe_view = webkit_web_view_get_wpe_view (host->view);
  tc_preview_attach_view (host, wpe_view);
  WPEToplevel *toplevel = wpe_view_get_toplevel (wpe_view);
  if (toplevel == NULL) {
    toplevel = wpe_display_create_toplevel (host->display, 1);
    wpe_view_set_toplevel (wpe_view, toplevel);
    g_object_unref (toplevel);
  }
  if (host->platform == TC_PLATFORM_HEADLESS)
    wpe_toplevel_resize (toplevel, host->headless_width, host->headless_height);
  else
    wpe_toplevel_fullscreen (toplevel);
  wpe_toplevel_set_title (toplevel, "Tilecast");
  tc_visual_trace_attach (host->trace, wpe_view);

  if (host->platform == TC_PLATFORM_WAYLAND)
    host->wayland_presentation = tc_wayland_presentation_watch (wpe_view, on_wayland_output, host);
  load_runtime (host);
  return TRUE;
}
