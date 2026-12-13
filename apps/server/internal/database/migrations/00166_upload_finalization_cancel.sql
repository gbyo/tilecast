-- +goose Up
-- Cancellation takes the same advisory lock as finalization. An interrupted
-- finalizer can leave a journaled file without an asset, so allow the locked
-- cancellation to reach its terminal state and clean up both objects.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tilecast_valid_upload_transition(old_status TEXT, new_status TEXT) RETURNS BOOLEAN
LANGUAGE SQL IMMUTABLE AS $$
    SELECT old_status = new_status OR (old_status, new_status) IN (
        ('pending','uploading'),('pending','finalizing'),('pending','cancelled'),('pending','expired'),('pending','failed'),
        ('uploading','finalizing'),('uploading','cancelled'),('uploading','expired'),('uploading','failed'),
        ('finalizing','finalized'),('finalizing','failed'),('finalizing','cancelled')
    );
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tilecast_valid_upload_transition(old_status TEXT, new_status TEXT) RETURNS BOOLEAN
LANGUAGE SQL IMMUTABLE AS $$
    SELECT old_status = new_status OR (old_status, new_status) IN (
        ('pending','uploading'),('pending','finalizing'),('pending','cancelled'),('pending','expired'),('pending','failed'),
        ('uploading','finalizing'),('uploading','cancelled'),('uploading','expired'),('uploading','failed'),
        ('finalizing','finalized'),('finalizing','failed')
    );
$$;
-- +goose StatementEnd
