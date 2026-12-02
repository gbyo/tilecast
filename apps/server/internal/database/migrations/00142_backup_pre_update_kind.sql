-- +goose Up
-- +goose StatementBegin
-- A Tilecast Managed update keeps the archive it can roll back to as its own
-- kind, so Studio can show it as a recovery point.
ALTER TABLE backup_archives DROP CONSTRAINT backup_archives_kind_check;
ALTER TABLE backup_archives ADD CONSTRAINT backup_archives_kind_check
    CHECK (kind IN ('manual', 'scheduled', 'pre_restore', 'imported', 'pre_update'));
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
UPDATE backup_archives SET kind = 'manual' WHERE kind = 'pre_update';
ALTER TABLE backup_archives DROP CONSTRAINT backup_archives_kind_check;
ALTER TABLE backup_archives ADD CONSTRAINT backup_archives_kind_check
    CHECK (kind IN ('manual', 'scheduled', 'pre_restore', 'imported'));
-- +goose StatementEnd
