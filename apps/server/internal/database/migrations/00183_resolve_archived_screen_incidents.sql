-- +goose Up
-- Archiving a screen now closes its active incidents. Close the incidents of
-- screens that were archived before this change, which nothing can recover.
UPDATE incidents i SET status='resolved',resolved_at=now(),
    recovery_mode=COALESCE(i.recovery_mode,'manual'),
    resolution_reason=COALESCE(NULLIF(i.resolution_reason,''),'The screen pairing was revoked.'),
    updated_at=now()
FROM screens s
WHERE s.id=i.primary_screen_id AND s.archived_at IS NOT NULL
  AND i.status IN('open','acknowledged');

-- +goose Down
-- The earlier statuses are not recorded, so the incidents stay resolved.
SELECT 1;
