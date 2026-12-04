-- +goose Up
-- An ETag is reusable only under the trust policy that checked the listing.
-- Existing rows have no identity and refresh once after upgrade.
ALTER TABLE update_provider_state ADD COLUMN trust_policy text;

-- +goose Down
UPDATE update_provider_state SET etag = NULL;
ALTER TABLE update_provider_state DROP COLUMN trust_policy;
