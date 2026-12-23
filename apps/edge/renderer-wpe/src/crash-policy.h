/*
 * What the trusted renderer does after its WebKit web process terminates
 * (view.c on_web_process_terminated). Pure GLib so that
 * tests/test_crash_policy.c runs without a WPE graphics stack.
 *
 * Reload backoff. The first termination reloads the runtime at once. Each
 * further termination within TC_CRASH_STABLE_US of the previous one doubles
 * the delay, from 1 s to TC_CRASH_MAX_DELAY_MS. The renderer keeps reloading
 * (it never exits because of this policy) and keeps reporting
 * renderer.health degraded, so the daemon's recovery ladder stays in charge
 * of escalation. A runtime that stays up for TC_CRASH_STABLE_US resets the
 * count.
 *
 * Remote web frame fallback. When the web process terminates while it shows
 * remote web surfaces that receive GPU (DMA-BUF) frames, and that occurs
 * TC_CRASH_FALLBACK_COUNT times within TC_CRASH_STABLE_US of each other, the
 * policy asks for software frames: the helper still renders on the GPU, but
 * it reads each frame back into shared memory, so the trusted web process no
 * longer imports DMA-BUF frames. The fallback is one-way for the life of the
 * process (no oscillation) and is kept in a file for TC_FALLBACK_TTL_S so a
 * restart does not repeat the crash loop. Deleting the file, or the expiry,
 * removes it.
 */
#pragma once

#include <glib.h>

#define TC_CRASH_STABLE_US (60 * G_USEC_PER_SEC)
#define TC_CRASH_MAX_DELAY_MS 30000u
#define TC_CRASH_FALLBACK_COUNT 2u
#define TC_FALLBACK_TTL_S (7 * 24 * 60 * 60)
#define TC_FALLBACK_FILE "tilecast-remote-web-frames"

typedef struct {
  gint64 last_us;          /* monotonic time of the last termination, 0 = none */
  guint consecutive;       /* terminations with less than TC_CRASH_STABLE_US between them */
  gint64 last_gpu_us;      /* monotonic time of the last qualifying GPU termination */
  guint gpu_frame_crashes; /* qualifying GPU terminations less than TC_CRASH_STABLE_US apart */
} TcCrashPolicy;

typedef struct {
  guint delay_ms;          /* wait this long before the runtime reloads */
  gboolean frame_fallback; /* switch remote web to software frames now */
} TcCrashDecision;

/* A termination at now_us (monotonic). gpu_frame_surfaces is TRUE when the
 * terminated process showed at least one remote web surface that received
 * GPU frames. */
TcCrashDecision tc_crash_policy_note (TcCrashPolicy *policy, gint64 now_us, gboolean gpu_frame_surfaces);

/* How the operator set TILECAST_REMOTE_WEB_FRAMES. */
typedef enum {
  TC_FRAMES_AUTO,     /* unset or "auto": GPU frames, with the fallback */
  TC_FRAMES_GPU,      /* "gpu": GPU frames, no fallback */
  TC_FRAMES_SOFTWARE, /* "software": software frames from the start */
} TcFramesMode;

/* Unknown values read as AUTO; the caller logs them. */
TcFramesMode tc_frames_mode_parse (const char *value, gboolean *known);

/* The fallback file holds one line, "software <unix seconds>\n", the time the
 * fallback started. It is in force while 0 <= now - start < TC_FALLBACK_TTL_S.
 * Any other content is not in force (the caller deletes the file). */
gboolean tc_fallback_file_in_force (const char *contents, gint64 now_s);
char *tc_fallback_file_contents (gint64 now_s);
