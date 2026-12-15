-- +goose Up

-- A screen that joins a sync group moves its schedules onto the group. Record
-- whether the join created the group target, so leaving the group can remove
-- the target it added without touching one the group already had.
ALTER TABLE screen_group_membership_schedule_snapshots
    ADD COLUMN added_group_target BOOLEAN NOT NULL DEFAULT FALSE;

-- +goose Down

ALTER TABLE screen_group_membership_schedule_snapshots
    DROP COLUMN added_group_target;
