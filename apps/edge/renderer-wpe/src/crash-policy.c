#include "crash-policy.h"

#include <stdlib.h>
#include <string.h>

TcCrashDecision
tc_crash_policy_note (TcCrashPolicy *policy, gint64 now_us, gboolean gpu_frame_surfaces)
{
  TcCrashDecision decision = { 0, FALSE };
  if (policy->last_us == 0 || now_us - policy->last_us >= TC_CRASH_STABLE_US)
    policy->consecutive = 0;
  policy->last_us = now_us;
  policy->consecutive++;
  if (gpu_frame_surfaces) {
    if (policy->gpu_frame_crashes == 0 || now_us - policy->last_gpu_us >= TC_CRASH_STABLE_US)
      policy->gpu_frame_crashes = 0;
    policy->last_gpu_us = now_us;
    policy->gpu_frame_crashes++;
  }
  if (policy->consecutive > 1) {
    guint exponent = MIN (policy->consecutive - 2, 15u);
    guint64 delay = (guint64) 1000u << exponent;
    decision.delay_ms = (guint) MIN (delay, (guint64) TC_CRASH_MAX_DELAY_MS);
  }
  if (policy->gpu_frame_crashes >= TC_CRASH_FALLBACK_COUNT) {
    decision.frame_fallback = TRUE;
    /* Count again from zero: a further request is a no-op for the caller. */
    policy->gpu_frame_crashes = 0;
  }
  return decision;
}

TcFramesMode
tc_frames_mode_parse (const char *value, gboolean *known)
{
  *known = TRUE;
  if (value == NULL || value[0] == '\0' || strcmp (value, "auto") == 0)
    return TC_FRAMES_AUTO;
  if (strcmp (value, "gpu") == 0)
    return TC_FRAMES_GPU;
  if (strcmp (value, "software") == 0)
    return TC_FRAMES_SOFTWARE;
  *known = FALSE;
  return TC_FRAMES_AUTO;
}

gboolean
tc_fallback_file_in_force (const char *contents, gint64 now_s)
{
  if (contents == NULL || !g_str_has_prefix (contents, "software "))
    return FALSE;
  const char *number = contents + strlen ("software ");
  if (!g_ascii_isdigit (number[0]))
    return FALSE;
  char *end = NULL;
  guint64 start = g_ascii_strtoull (number, &end, 10);
  if (end == number || (*end != '\0' && strcmp (end, "\n") != 0) || start > (guint64) G_MAXINT64)
    return FALSE;
  gint64 age = now_s - (gint64) start;
  return age >= 0 && age < TC_FALLBACK_TTL_S;
}

char *
tc_fallback_file_contents (gint64 now_s)
{
  return g_strdup_printf ("software %" G_GINT64_FORMAT "\n", now_s);
}
