#include "rw-replies.h"

struct _TcRwStale {
  GHashTable *due; /* surface id -> replies still due */
  guint max_ids;
  guint max_per_id;
};

TcRwStale *
tc_rw_stale_new (guint max_ids, guint max_per_id)
{
  TcRwStale *stale = g_new0 (TcRwStale, 1);
  stale->due = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);
  stale->max_ids = max_ids;
  stale->max_per_id = max_per_id;
  return stale;
}

void
tc_rw_stale_free (TcRwStale *stale)
{
  if (stale == NULL)
    return;
  g_hash_table_unref (stale->due);
  g_free (stale);
}

void
tc_rw_stale_clear (TcRwStale *stale)
{
  g_hash_table_remove_all (stale->due);
}

guint
tc_rw_stale_size (TcRwStale *stale)
{
  return g_hash_table_size (stale->due);
}

gboolean
tc_rw_stale_retire (TcRwStale *stale, const char *surface_id)
{
  guint due = GPOINTER_TO_UINT (g_hash_table_lookup (stale->due, surface_id));
  if (due == 0 && g_hash_table_size (stale->due) >= stale->max_ids)
    return FALSE;
  if (due >= stale->max_per_id)
    return FALSE;
  g_hash_table_insert (stale->due, g_strdup (surface_id), GUINT_TO_POINTER (due + 1));
  return TRUE;
}

TcRwReplyFate
tc_rw_reply_fate (TcRwStale *stale, const char *surface_id, TcRwSurfaceState state)
{
  /* In order: replies for let-go surfaces come before the reply for a new
   * surface with the same id. */
  guint due = GPOINTER_TO_UINT (g_hash_table_lookup (stale->due, surface_id));
  if (due > 0) {
    if (due == 1)
      g_hash_table_remove (stale->due, surface_id);
    else
      g_hash_table_insert (stale->due, g_strdup (surface_id), GUINT_TO_POINTER (due - 1));
    return TC_RW_REPLY_STALE;
  }
  switch (state) {
  case TC_RW_SURFACE_AWAITING:
    return TC_RW_REPLY_ANSWER;
  case TC_RW_SURFACE_TIMED_OUT:
    return TC_RW_REPLY_LATE;
  case TC_RW_SURFACE_LIVE:
  case TC_RW_SURFACE_NONE:
  default:
    return TC_RW_REPLY_VIOLATION;
  }
}

gboolean
tc_rw_event_for_surface (TcRwStale *stale, const char *surface_id, TcRwSurfaceState state)
{
  return state == TC_RW_SURFACE_LIVE && !g_hash_table_contains (stale->due, surface_id);
}
