-- +goose Up
-- +goose StatementBegin
-- A delegated grant belongs to the grant that created it. Tilecast for
-- Apple Watch gets its own grant from the iPhone grant, so the two never
-- share one rotating refresh token.
ALTER TABLE api_grants ADD COLUMN parent_grant_id uuid REFERENCES api_grants(id) ON DELETE CASCADE;
ALTER TABLE api_grants ADD CONSTRAINT api_grants_parent_oauth CHECK (parent_grant_id IS NULL OR kind = 'oauth');
CREATE INDEX api_grants_parent_idx ON api_grants(parent_grant_id) WHERE parent_grant_id IS NOT NULL;

-- Every path that revokes a grant (sign-out, account security, refresh
-- reuse, a password change, deactivation) revokes its delegated grants in
-- the same statement.
CREATE FUNCTION tilecast_revoke_delegated_grants() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    UPDATE api_grants SET revoked_at = NEW.revoked_at
    WHERE parent_grant_id = NEW.id AND revoked_at IS NULL;
    RETURN NULL;
END;
$$;

CREATE TRIGGER api_grants_revoke_delegated AFTER UPDATE OF revoked_at ON api_grants
    FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
    EXECUTE FUNCTION tilecast_revoke_delegated_grants();
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
-- Without the parent link a later parent revocation could no longer reach a
-- delegated grant, so the delegated grants end here.
UPDATE api_grants SET revoked_at = now() WHERE parent_grant_id IS NOT NULL AND revoked_at IS NULL;
DROP TRIGGER IF EXISTS api_grants_revoke_delegated ON api_grants;
DROP FUNCTION IF EXISTS tilecast_revoke_delegated_grants();
DROP INDEX IF EXISTS api_grants_parent_idx;
ALTER TABLE api_grants DROP CONSTRAINT IF EXISTS api_grants_parent_oauth;
ALTER TABLE api_grants DROP COLUMN IF EXISTS parent_grant_id;
-- +goose StatementEnd
