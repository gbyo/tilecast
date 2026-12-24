/*
 * The web-process termination policy (src/crash-policy.c): bounded reload
 * backoff and the remote web frame fallback. Field case: a Sandy Bridge
 * (Gen6) display reloaded the runtime every 1.1 s, with no limit, while a
 * Website received GPU frames.
 */
#include "crash-policy.h"

#define S(seconds) ((gint64) (seconds) * G_USEC_PER_SEC)

static void
test_backoff (void)
{
  TcCrashPolicy policy = { 0 };
  /* 1.1 s apart, as in the field log. */
  guint expected[] = { 0, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000 };
  gint64 now = S (1000);
  for (guint i = 0; i < G_N_ELEMENTS (expected); i++) {
    /* The next termination comes 1.1 s after the delayed reload. */
    if (i > 0)
      now += expected[i - 1] * (gint64) 1000 + S (1) + 100000;
    TcCrashDecision decision = tc_crash_policy_note (&policy, now, FALSE);
    g_assert_cmpuint (decision.delay_ms, ==, expected[i]);
    g_assert_false (decision.frame_fallback);
  }
  /* Many terminations never overflow the delay. */
  for (guint i = 0; i < 100; i++) {
    now += S (31);
    g_assert_cmpuint (tc_crash_policy_note (&policy, now, FALSE).delay_ms, ==, TC_CRASH_MAX_DELAY_MS);
  }
}

static void
test_stable_runtime_resets (void)
{
  TcCrashPolicy policy = { 0 };
  g_assert_cmpuint (tc_crash_policy_note (&policy, S (10), FALSE).delay_ms, ==, 0);
  g_assert_cmpuint (tc_crash_policy_note (&policy, S (12), FALSE).delay_ms, ==, 1000);
  /* A runtime that stays up for a minute starts the count again. */
  g_assert_cmpuint (tc_crash_policy_note (&policy, S (72), FALSE).delay_ms, ==, 0);
  g_assert_cmpuint (tc_crash_policy_note (&policy, S (73), FALSE).delay_ms, ==, 1000);
}

static void
test_frame_fallback (void)
{
  TcCrashPolicy policy = { 0 };
  /* One crash with GPU frames is not enough evidence. */
  g_assert_false (tc_crash_policy_note (&policy, S (10), TRUE).frame_fallback);
  /* A crash with no remote web surface does not count toward the fallback. */
  g_assert_false (tc_crash_policy_note (&policy, S (11), FALSE).frame_fallback);
  g_assert_true (tc_crash_policy_note (&policy, S (12), TRUE).frame_fallback);
  /* Crashes a minute or more apart do not add up. */
  TcCrashPolicy spaced = { 0 };
  for (guint i = 0; i < 5; i++)
    g_assert_false (tc_crash_policy_note (&spaced, S (100 + 61 * i), TRUE).frame_fallback);
  /* Non-GPU crashes do not bridge the qualifying GPU termination window. */
  TcCrashPolicy interleaved = { 0 };
  g_assert_false (tc_crash_policy_note (&interleaved, S (10), TRUE).frame_fallback);
  g_assert_false (tc_crash_policy_note (&interleaved, S (50), FALSE).frame_fallback);
  g_assert_false (tc_crash_policy_note (&interleaved, S (90), TRUE).frame_fallback);
  g_assert_true (tc_crash_policy_note (&interleaved, S (149), TRUE).frame_fallback);
  TcCrashPolicy boundary = { 0 };
  g_assert_false (tc_crash_policy_note (&boundary, S (10), TRUE).frame_fallback);
  g_assert_false (tc_crash_policy_note (&boundary, S (40), FALSE).frame_fallback);
  g_assert_false (tc_crash_policy_note (&boundary, S (70), TRUE).frame_fallback);
  /* Crashes without remote web never ask for the fallback. */
  TcCrashPolicy runtime_only = { 0 };
  for (guint i = 0; i < 10; i++)
    g_assert_false (tc_crash_policy_note (&runtime_only, S (10 + i), FALSE).frame_fallback);
}

static void
test_frames_mode (void)
{
  gboolean known = FALSE;
  g_assert_cmpint (tc_frames_mode_parse (NULL, &known), ==, TC_FRAMES_AUTO);
  g_assert_true (known);
  g_assert_cmpint (tc_frames_mode_parse ("auto", &known), ==, TC_FRAMES_AUTO);
  g_assert_cmpint (tc_frames_mode_parse ("gpu", &known), ==, TC_FRAMES_GPU);
  g_assert_cmpint (tc_frames_mode_parse ("software", &known), ==, TC_FRAMES_SOFTWARE);
  g_assert_true (known);
  g_assert_cmpint (tc_frames_mode_parse ("SOFTWARE", &known), ==, TC_FRAMES_AUTO);
  g_assert_false (known);
}

static void
test_fallback_file (void)
{
  g_autofree char *contents = tc_fallback_file_contents (1765900000);
  g_assert_cmpstr (contents, ==, "software 1765900000\n");
  g_assert_true (tc_fallback_file_in_force (contents, 1765900000));
  g_assert_true (tc_fallback_file_in_force (contents, 1765900000 + TC_FALLBACK_TTL_S - 1));
  g_assert_false (tc_fallback_file_in_force (contents, 1765900000 + TC_FALLBACK_TTL_S));
  /* A start in the future (clock moved back) is not in force. */
  g_assert_false (tc_fallback_file_in_force (contents, 1765899999));
  g_assert_true (tc_fallback_file_in_force ("software 1765900000", 1765900001));
  const char *invalid[] = { "", "software", "software \n", "software -5\n", "software 12x\n",
                            "software 1765900000\n\n", "gpu 1765900000\n", "software 99999999999999999999\n" };
  for (guint i = 0; i < G_N_ELEMENTS (invalid); i++)
    g_assert_false (tc_fallback_file_in_force (invalid[i], 1765900000));
  g_assert_false (tc_fallback_file_in_force (NULL, 1765900000));
}

int
main (int argc, char **argv)
{
  g_test_init (&argc, &argv, NULL);
  g_test_add_func ("/crash-policy/backoff", test_backoff);
  g_test_add_func ("/crash-policy/stable-runtime-resets", test_stable_runtime_resets);
  g_test_add_func ("/crash-policy/frame-fallback", test_frame_fallback);
  g_test_add_func ("/crash-policy/frames-mode", test_frames_mode);
  g_test_add_func ("/crash-policy/fallback-file", test_fallback_file);
  return g_test_run ();
}
