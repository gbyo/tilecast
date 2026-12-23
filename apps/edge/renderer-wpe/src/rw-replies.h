/*
 * Which created/rejected replies and events from the remote web helper belong
 * to which runtime surface (remote-web.c). GLib only, so
 * tests/test_rw_replies.c runs without WebKit.
 *
 * The helper answers each create in order, before it reads anything sent
 * after it. When the runtime lets a surface go before that answer arrives
 * (remote_web.destroy, or a runtime reload after a web process crash), the
 * answer still comes. The runtime numbers its surfaces from rw-0 again after
 * every reload, so by then a new surface can have the same id. Until this fix the
 * renderer took the old answer as the new surface's answer and then
 * disconnected the helper with "reply for no request" when the real answer
 * came, which ended every Website on the display.
 */
#pragma once

#include <glib.h>

typedef struct _TcRwStale TcRwStale;

/* How a created or rejected is handled. */
typedef enum {
  TC_RW_REPLY_ANSWER,    /* answer the runtime's pending create */
  TC_RW_REPLY_STALE,     /* for a surface the runtime let go: drop it */
  TC_RW_REPLY_LATE,      /* after the create timeout: destroy a created surface */
  TC_RW_REPLY_VIOLATION, /* nothing asked for it: a protocol violation */
} TcRwReplyFate;

/* What the renderer knows of the surface with the reply's id. */
typedef enum {
  TC_RW_SURFACE_NONE,     /* no such surface */
  TC_RW_SURFACE_AWAITING, /* create sent; no reply yet */
  TC_RW_SURFACE_TIMED_OUT,/* create sent; the runtime was told "unavailable" */
  TC_RW_SURFACE_LIVE,     /* the helper answered */
} TcRwSurfaceState;

TcRwStale *tc_rw_stale_new (guint max_ids, guint max_per_id);
void tc_rw_stale_free (TcRwStale *stale);
/* The connection to the helper ended: no reply of it can come. */
void tc_rw_stale_clear (TcRwStale *stale);
/* The runtime let a surface go while the helper's reply was still due.
 * FALSE when the bounds are reached (the caller disconnects). */
gboolean tc_rw_stale_retire (TcRwStale *stale, const char *surface_id);
guint tc_rw_stale_size (TcRwStale *stale);

/* Decides a created or rejected for surface_id; a STALE result consumes one
 * due reply. */
TcRwReplyFate tc_rw_reply_fate (TcRwStale *stale, const char *surface_id, TcRwSurfaceState state);

/* TRUE when a helper event for surface_id goes to the runtime's surface. The
 * helper sends events only after its created reply, so an event before that
 * reply, or while a late reply for the id is due, is from an earlier surface
 * with the same id. */
gboolean tc_rw_event_for_surface (TcRwStale *stale, const char *surface_id, TcRwSurfaceState state);
