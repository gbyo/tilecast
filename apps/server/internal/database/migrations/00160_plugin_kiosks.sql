-- Plugin kiosks (docs/adr/plugin-access-and-sessions.md, "Kiosk"). A kiosk
-- is a shared device that shows one plugin page without a personal account.
-- The Server stores only SHA-256 hashes of the enrollment code and of the
-- kiosk credential.

-- +goose Up
CREATE TABLE plugin_kiosks (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    plugin_id text NOT NULL CHECK (length(plugin_id) BETWEEN 1 AND 100),
    page_id text NOT NULL CHECK (page_id ~ '^[a-z][a-z0-9_]{0,31}$'),
    instance_id uuid REFERENCES plugin_instances(id) ON DELETE CASCADE,
    capabilities text[] NOT NULL CHECK (cardinality(capabilities) BETWEEN 1 AND 32),
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    revoked_by uuid REFERENCES users(id) ON DELETE SET NULL,
    enrollment_hash text UNIQUE CHECK (enrollment_hash ~ '^[0-9a-f]{64}$'),
    enrollment_expires_at timestamptz,
    enrolled_at timestamptz,
    credential_hash text UNIQUE CHECK (credential_hash ~ '^[0-9a-f]{64}$'),
    csrf_token text,
    last_used_at timestamptz,
    CHECK (expires_at <= created_at + interval '365 days'),
    CHECK ((enrollment_hash IS NULL) = (enrollment_expires_at IS NULL))
);

CREATE INDEX plugin_kiosks_plugin ON plugin_kiosks (plugin_id, created_at DESC);

ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_calling_surface_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_calling_surface_check
    CHECK (calling_surface IN ('studio','cli','mcp','api','system','legacy','kiosk'));

-- +goose Down
UPDATE audit_logs SET calling_surface='system' WHERE calling_surface='kiosk';
ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_calling_surface_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_calling_surface_check
    CHECK (calling_surface IN ('studio','cli','mcp','api','system','legacy'));
DROP TABLE plugin_kiosks;
