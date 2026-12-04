ALTER TABLE update_jobs RENAME COLUMN envelope_signature TO legacy_envelope_signature;
ALTER TABLE update_jobs ADD COLUMN envelope_signature BLOB CHECK (envelope_signature IS NULL OR length(envelope_signature) <= 4608);
UPDATE update_jobs SET envelope_signature = legacy_envelope_signature WHERE legacy_envelope_signature IS NOT NULL;
ALTER TABLE update_jobs DROP COLUMN legacy_envelope_signature;
