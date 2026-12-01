-- +goose Up
-- +goose StatementBegin

-- Mosaic, the project usage and reliability reporting, keeps one row per
-- installation. Every installation starts pending: nothing is reported until
-- an administrator confirms a choice, and an upgrade never changes a choice
-- already made. The identity columns stay empty until reporting is enabled;
-- the application generates them with a cryptographic random source.
CREATE TABLE mosaic_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    consent text NOT NULL DEFAULT 'pending' CHECK (consent IN ('pending', 'enabled', 'declined')),
    installation_enabled boolean NOT NULL DEFAULT false,
    reliability_enabled boolean NOT NULL DEFAULT false,
    features_enabled boolean NOT NULL DEFAULT false,
    -- The dependent categories cannot be on while the parent is off.
    CHECK (installation_enabled OR NOT (reliability_enabled OR features_enabled)),
    CHECK ((consent = 'enabled') = installation_enabled),
    installation_enabled_at timestamptz,
    reliability_enabled_at timestamptz,
    features_enabled_at timestamptz,
    -- The consent policy version the decision covered. Fields introduced by a
    -- later policy are never sent until an administrator reviews it.
    policy_version integer NOT NULL DEFAULT 0 CHECK (policy_version >= 0),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    decided_at timestamptz,
    prompted_at timestamptz,
    installation_id text CHECK (installation_id IS NULL OR installation_id ~ '^[A-Za-z0-9_-]{22}$'),
    signing_key bytea CHECK (signing_key IS NULL OR octet_length(signing_key) = 32),
    CHECK ((installation_id IS NULL) = (signing_key IS NULL)),
    report_offset_minutes integer NOT NULL CHECK (report_offset_minutes BETWEEN 60 AND 1380),
    interval_hours integer NOT NULL DEFAULT 24 CHECK (interval_hours BETWEEN 24 AND 720),
    next_report_at timestamptz,
    last_window_end timestamptz,
    last_success_at timestamptz,
    last_attempt_at timestamptz,
    last_status text NOT NULL DEFAULT 'idle' CHECK (char_length(last_status) BETWEEN 1 AND 40),
    failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count BETWEEN 0 AND 1000),
    pending_report_id text CHECK (pending_report_id IS NULL OR pending_report_id ~ '^[A-Za-z0-9_-]{22}$'),
    pending_window_start timestamptz,
    pending_window_end timestamptz,
    CHECK ((pending_report_id IS NULL) = (pending_window_start IS NULL) AND (pending_report_id IS NULL) = (pending_window_end IS NULL)),
    lease_owner text,
    lease_expires_at timestamptz,
    last_manual_at timestamptz,
    deletion_installation_id text CHECK (deletion_installation_id IS NULL OR deletion_installation_id ~ '^[A-Za-z0-9_-]{22}$'),
    deletion_signing_key bytea CHECK (deletion_signing_key IS NULL OR octet_length(deletion_signing_key) = 32),
    CHECK ((deletion_installation_id IS NULL) = (deletion_signing_key IS NULL)),
    deletion_requested_at timestamptz,
    deletion_next_attempt_at timestamptz,
    deletion_attempts integer NOT NULL DEFAULT 0 CHECK (deletion_attempts BETWEEN 0 AND 1000),
    deletion_completed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO mosaic_state (report_offset_minutes) VALUES (60 + floor(random() * 1321)::integer);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE mosaic_state;
-- +goose StatementEnd
