-- +goose Up
-- +goose StatementBegin

-- When the notified event happened, as the notification event reports it.
-- created_at is when the delivery was queued, which is later for a backdated
-- incident. NULL means the row was queued before this column existed; readers
-- use created_at for those rows.
ALTER TABLE notification_deliveries ADD COLUMN occurred_at TIMESTAMPTZ;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE notification_deliveries DROP COLUMN occurred_at;
-- +goose StatementEnd
