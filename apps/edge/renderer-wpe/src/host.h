/*
 * tilecast-renderer-wpe: a deliberately small WPEPlatform embedder.
 *
 * Responsibilities (docs/tilecast-edge.md §10):
 *   - create the WPE display and one fullscreen web view (drm, wayland,
 *     headless);
 *   - load the trusted Tilecast web runtime from tilecast://runtime/;
 *   - bridge the IPC renderer contract to the runtime through a strict
 *     message handler;
 *   - serve generation-bound media capabilities through tilecastd;
 *   - report readiness, acceptance, evidence, errors and health;
 *   - exit on unrecoverable engine failure so systemd restarts it.
 *
 * It contains no playlist selection, scheduling, downloading, credentials or
 * update logic. Everything it knows arrives from tilecastd.
 */
#pragma once

#include <gio/gio.h>
#include <json-glib/json-glib.h>
#include <wpe/webkit.h>

#include "crash-policy.h"
#include "present-relay.h"
#include "preview-pixels.h"
#include "rw-channel.h"
#include "rw-replies.h"
#include "visual-trace.h"
#include "wayland-presentation.h"

G_BEGIN_DECLS

#define TC_RENDERER_VERSION "0.1.0"
#ifndef TC_BUILD_COMMIT
#define TC_BUILD_COMMIT "unknown"
#endif
#define TC_IPC_PROTOCOL_VERSION 1
#define TC_MAX_FRAME_BYTES (4u * 1024u * 1024u)
#define TC_MAX_CONTENT_REFS 1024
#define TC_WAYLAND_OUTPUT_FEATURE "wayland-output-v1"

typedef enum {
  TC_PLATFORM_DRM,
  TC_PLATFORM_WAYLAND,
  TC_PLATFORM_HEADLESS,
} TcPlatform;

typedef struct {
  char uri[128];
  guint64 size_bytes;
  char *mime_type;
  gboolean external_plugin;
} TcContentRef;

typedef struct _TcHost TcHost;

struct _TcHost {
  /* Options. */
  TcPlatform platform;
  char *socket_path;
  char *runtime_dir;
  /* Daemon-owned media socket; web processes inherit this path. */
  char *media_socket;
  char *gst_plugin_dir;
  int headless_width;
  int headless_height;
  gboolean console_to_stderr;
  /* Exit after this many seconds (CI); 0 means run until stopped. */
  guint exit_after_seconds;
  /* --visual-trace (operator diagnostics, docs/tilecast-edge-visual-trace.md).
   * Off by default; when off nothing below is created or connected. */
  gboolean visual_trace;
  gboolean visual_trace_deep;
  guint visual_trace_seconds;
  char *visual_trace_dir;
  TcVisualTrace *trace;

  GMainLoop *loop;
  int exit_code;

  /* The media socket as the web process's sandbox saw it when the view was
   * created (st_dev, st_ino). A sandbox binds that one file, so a socket the
   * daemon creates later is not reachable from it; see tc_view_media_socket_stale. */
  gboolean media_identity_known;
  guint64 media_dev;
  guint64 media_ino;

  /* Engine. */
  WPEDisplay *display;
  WebKitWebContext *web_context;
  WebKitNetworkSession *network_session;
  WebKitWebView *view;
  TcWaylandPresentation *wayland_presentation;
  gboolean wayland_output_enabled;
  guint wayland_output_timer;
  gboolean wayland_repaint_alternate;
  gboolean runtime_ready;
  guint runtime_ready_source;
  JsonNode *runtime_support;
  guint web_process_terminations;
  TcCrashPolicy crash_policy; /* crash-policy.h */
  guint reload_source;        /* a delayed runtime reload after a termination */

  /* IPC. */
  GSocketConnection *connection;
  GCancellable *io_cancellable;
  guchar header[4];
  guchar *payload;
  gsize payload_length;
  guint64 next_outbound_seq;
  guint64 expected_inbound_seq;
  gboolean welcomed;
  guint reconnect_source;
  guint reconnect_delay_ms;
  guint64 next_request_id;
  GHashTable *pending_replies; /* request id -> WebKitScriptMessageReply */

  /* Daemon-provided state. */
  GPtrArray *content;          /* TcContentRef*, current activation + plugins */
  GPtrArray *plugin_content;   /* TcContentRef*, current plugin state */
  GPtrArray *frames;           /* TcContentRef*, current activation frame allowlist */
  GPtrArray *plugin_frames;    /* TcContentRef*, independent plugin frame allowlist */
  GHashTable *media_aliases;   /* "<asset>/<variant>" -> capability URI, from plugin state */
  char *current_activation_id;
  gint64 current_generation;
  char *current_activation_json; /* full presentation.activate data, for re-delivery */
  char *current_plugins_json;
  guint health_source;

  /* Remote web (remote-web.c): the isolated helper's control socket and
   * frame directory, fixed by options; nothing here comes from a page. */
  char *web_control_socket;
  char *web_frames_dir;
  GSocketConnection *rw_connection;
  GCancellable *rw_io;
  TcRwChannel *rw_channel; /* bounded async writes; never blocks the loop */
  guchar rw_header[4];
  guchar *rw_payload;
  gsize rw_payload_length;
  gboolean rw_welcomed;
  gboolean rw_ever_welcomed;
  gboolean rw_accelerated;
  gboolean rw_stopping;
  const char *rw_reason;
  guint rw_reconnect_source;
  guint rw_reconnect_delay_ms;
  guint64 rw_next_clear;
  GHashTable *rw_surfaces; /* surface id -> pending or live surface */
  GHashTable *rw_clears;   /* request id -> clear_website_data command */
  TcRwStale *rw_stale;     /* late created/rejected replies (rw-replies.h) */
  gboolean rw_software_frames;  /* the hello asks for software frames */
  const char *rw_frames_reason; /* why, as a static token */
  gboolean rw_quiet_reconnect;  /* planned reconnect: no failure report */
  TcFramesMode rw_frames_mode;  /* TILECAST_REMOTE_WEB_FRAMES */

  /* AirPlay (present-relay.c): a private 0700 directory under the unit's
   * private /tmp for the relay sockets, the only path the web process gets. */
  char *present_dir;
  TcPresentRelay *present;
};

/* ipc.c */
void tc_ipc_start (TcHost *host);
void tc_ipc_stop (TcHost *host, const char *reason);
gboolean tc_ipc_send_event (TcHost *host, const char *name, JsonNode *data);
gboolean tc_ipc_send_request (TcHost *host, const char *method, JsonNode *params, char **out_id);

/* protocol.c */
void tc_protocol_handle_frame (TcHost *host, JsonObject *frame);
void tc_protocol_send_ready (TcHost *host);
void tc_protocol_send_health (TcHost *host, const char *state, const char *reason);
/* Delivers the current activation once the Runtime is ready and no AirPlay
 * relay request is waiting for its grant. */
void tc_protocol_deliver_activation (TcHost *host);

/* preview.c: copies the presented WPE buffer for the Watch Live encoder.
 * Main thread only. Returns tightly packed 32-bit pixels, or NULL when the
 * presented buffer cannot be read (Watch Live H.264 then drops the frame:
 * it never falls back to a WebKit snapshot). */
GBytes *tc_preview_copy_presented (TcHost *host, TcPixelFormat *format, guint *width, guint *height,
                                   gint64 *elapsed_us);
/* Increases every time the view presents a buffer. */
guint64 tc_preview_presented_generation (TcHost *host);

/* live-encoder.c: the persistent Watch Live H.264 encoder (live_encoder.*
 * events) and the runtime encoder probe (renderer.live_capabilities). */
void tc_live_encoder_init (TcHost *host);
void tc_live_encoder_welcomed (TcHost *host);
void tc_live_encoder_handle (TcHost *host, const char *name, JsonObject *data);
void tc_live_encoder_stop_all (TcHost *host);

/* preview.c: answers preview.request with a bounded JPEG of the view. */
void tc_preview_capture (TcHost *host, JsonObject *data);
/* Follows the buffers the view presents, so a capture shows what the display
 * shows (HTML video included). Attach once, before the first frame. */
void tc_preview_attach_view (TcHost *host, WPEView *view);
/* Drops the retained buffer, for example after the web process died. */
void tc_preview_clear_presented_buffer (TcHost *host);
/* Disconnects from the view and drops the retained buffer. */
void tc_preview_detach_view (TcHost *host);

/* drm-probe.c: --probe-drm. Prints one JSON object; returns the exit status. */
int tc_drm_probe (const char *dri_dir);

/* view.c */
/* view.c: whether the daemon's media socket is no longer the one the web process's
 * sandbox was given. */
gboolean tc_view_media_socket_stale (TcHost *host);
gboolean tc_view_create (TcHost *host, GError **error);
void tc_view_deliver (TcHost *host, const char *name, const char *json);
void tc_view_reload_runtime (TcHost *host);
void tc_view_reset_wayland_output (TcHost *host);
void tc_view_resolve_reply (TcHost *host, const char *request_id, const char *result_json, const char *error_message);
/* Answers a page request with a JSON value. */
void tc_view_reply_json (TcHost *host, WebKitScriptMessageReply *reply, const char *json);

/* schemes.c */
void tc_schemes_register (TcHost *host);
const TcContentRef *tc_host_find_content (TcHost *host, const char *uri);
const TcContentRef *tc_host_find_frame (TcHost *host, const char *uri);
void tc_content_ref_free (gpointer ref);

G_END_DECLS
