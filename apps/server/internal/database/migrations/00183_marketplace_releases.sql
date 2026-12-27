-- +goose Up

-- The release history of each Marketplace listing, read from the GitHub
-- releases of the listed repository. The digest is recorded when a release is
-- first verified, so a tag that moves later never changes what installs. A row
-- with a problem holds no version: that release could not be verified. A
-- withdrawn row is a verified release that the publisher took down.
CREATE TABLE marketplace_release_cache (
    organization_id uuid NOT NULL
        REFERENCES organization_settings(id)
        ON DELETE CASCADE,
    package_id text NOT NULL
        CHECK (char_length(package_id) BETWEEN 1 AND 128),
    repository text NOT NULL
        CHECK (char_length(repository) BETWEEN 1 AND 512),
    tag text NOT NULL
        CHECK (char_length(tag) BETWEEN 1 AND 256),
    published_at timestamptz,
    version text NOT NULL DEFAULT '',
    manifest_api integer NOT NULL DEFAULT 0,
    tilecast_range text NOT NULL DEFAULT '',
    oci text NOT NULL DEFAULT '',
    digest text NOT NULL DEFAULT '',
    problem text NOT NULL DEFAULT ''
        CHECK (char_length(problem) BETWEEN 0 AND 512),
    withdrawn boolean NOT NULL DEFAULT false,
    checked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, package_id, tag),
    CHECK ((version = '') = (problem <> ''))
);

-- +goose Down
DROP TABLE marketplace_release_cache;
