/*
 * Late created/rejected replies from the remote web helper (src/rw-replies.c).
 * Field case (Dec 2026): a web process crash loop reloaded the runtime every
 * 1.1 s; each new document created rw-0 again before the helper's answer for
 * the previous rw-0 arrived, and the renderer disconnected the helper with
 * "reply for no request".
 */
#include "rw-replies.h"

static void
test_reload_reuses_id (void)
{
  TcRwStale *stale = tc_rw_stale_new (64, 8);
  /* Document 1 creates rw-0 and crashes before the created reply: the
   * reload lets rw-0 go. */
  g_assert_true (tc_rw_stale_retire (stale, "rw-0"));
  /* Document 2 creates rw-0 again. The helper's answers come in order: the
   * first is for document 1's surface and is dropped. */
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-0", TC_RW_SURFACE_AWAITING), ==, TC_RW_REPLY_STALE);
  /* Events of the old surface between the two answers do not reach the new
   * surface. */
  g_assert_false (tc_rw_event_for_surface (stale, "rw-0", TC_RW_SURFACE_AWAITING));
  /* The second answer is the new surface's. */
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-0", TC_RW_SURFACE_AWAITING), ==, TC_RW_REPLY_ANSWER);
  g_assert_true (tc_rw_event_for_surface (stale, "rw-0", TC_RW_SURFACE_LIVE));
  g_assert_cmpuint (tc_rw_stale_size (stale), ==, 0);
  tc_rw_stale_free (stale);
}

static void
test_repeated_reloads (void)
{
  TcRwStale *stale = tc_rw_stale_new (64, 8);
  /* Three documents in a row let rw-0 go before any answer came. */
  for (guint i = 0; i < 3; i++)
    g_assert_true (tc_rw_stale_retire (stale, "rw-0"));
  for (guint i = 0; i < 3; i++) {
    g_assert_false (tc_rw_event_for_surface (stale, "rw-0", TC_RW_SURFACE_LIVE));
    g_assert_cmpint (tc_rw_reply_fate (stale, "rw-0", TC_RW_SURFACE_AWAITING), ==, TC_RW_REPLY_STALE);
  }
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-0", TC_RW_SURFACE_AWAITING), ==, TC_RW_REPLY_ANSWER);
  tc_rw_stale_free (stale);
}

static void
test_destroy_before_answer (void)
{
  TcRwStale *stale = tc_rw_stale_new (64, 8);
  /* The runtime destroyed rw-3 before its answer; no new rw-3 exists. */
  g_assert_true (tc_rw_stale_retire (stale, "rw-3"));
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-3", TC_RW_SURFACE_NONE), ==, TC_RW_REPLY_STALE);
  /* A second answer for rw-3 was never asked for. */
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-3", TC_RW_SURFACE_NONE), ==, TC_RW_REPLY_VIOLATION);
  tc_rw_stale_free (stale);
}

static void
test_timeout_then_answer (void)
{
  TcRwStale *stale = tc_rw_stale_new (64, 8);
  /* The create timed out; the helper answered later. */
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-1", TC_RW_SURFACE_TIMED_OUT), ==, TC_RW_REPLY_LATE);
  g_assert_false (tc_rw_event_for_surface (stale, "rw-1", TC_RW_SURFACE_TIMED_OUT));
  tc_rw_stale_free (stale);
}

static void
test_violations (void)
{
  TcRwStale *stale = tc_rw_stale_new (64, 8);
  /* A reply for a surface that never existed, or a second reply for a live
   * surface, is still a protocol violation. */
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-9", TC_RW_SURFACE_NONE), ==, TC_RW_REPLY_VIOLATION);
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-9", TC_RW_SURFACE_LIVE), ==, TC_RW_REPLY_VIOLATION);
  g_assert_false (tc_rw_event_for_surface (stale, "rw-9", TC_RW_SURFACE_NONE));
  tc_rw_stale_free (stale);
}

static void
test_bounds_and_clear (void)
{
  TcRwStale *stale = tc_rw_stale_new (2, 3);
  g_assert_true (tc_rw_stale_retire (stale, "rw-0"));
  g_assert_true (tc_rw_stale_retire (stale, "rw-1"));
  g_assert_false (tc_rw_stale_retire (stale, "rw-2")); /* too many ids */
  g_assert_true (tc_rw_stale_retire (stale, "rw-0"));
  g_assert_true (tc_rw_stale_retire (stale, "rw-0"));
  g_assert_false (tc_rw_stale_retire (stale, "rw-0")); /* too many for one id */
  /* A new connection owes nothing. */
  tc_rw_stale_clear (stale);
  g_assert_cmpuint (tc_rw_stale_size (stale), ==, 0);
  g_assert_cmpint (tc_rw_reply_fate (stale, "rw-0", TC_RW_SURFACE_AWAITING), ==, TC_RW_REPLY_ANSWER);
  tc_rw_stale_free (stale);
}

int
main (int argc, char **argv)
{
  g_test_init (&argc, &argv, NULL);
  g_test_add_func ("/rw-replies/reload-reuses-id", test_reload_reuses_id);
  g_test_add_func ("/rw-replies/repeated-reloads", test_repeated_reloads);
  g_test_add_func ("/rw-replies/destroy-before-answer", test_destroy_before_answer);
  g_test_add_func ("/rw-replies/timeout-then-answer", test_timeout_then_answer);
  g_test_add_func ("/rw-replies/violations", test_violations);
  g_test_add_func ("/rw-replies/bounds-and-clear", test_bounds_and_clear);
  return g_test_run ();
}
