-- +goose Up
-- A row opens one capability of one form to every account. Only submit can be opened: a submitter
-- sees their own records, so an open form shows nobody another person's answers.
CREATE TABLE form_open_grants (
    data_source_id UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    capability TEXT NOT NULL CHECK (capability = 'submit'),
    granted_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (data_source_id, capability)
);

-- A title that a person wrote stays when the answers change. Every title so far is one.
ALTER TABLE form_records ADD COLUMN title_by_person BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE form_records SET title_by_person = TRUE WHERE btrim(display_title) <> '';

-- Give submissions without a title the title the Server now derives from their answers: the first
-- short text, else the first long text, else the label of the first single choice.
WITH titled AS (
UPDATE form_records record SET display_title = derived.title
FROM (
    SELECT DISTINCT ON (candidate.id) candidate.id, candidate.title
    FROM (
        SELECT r.id, field.position, field.value->>'control' AS control,
            btrim(left(btrim(regexp_replace(
                CASE WHEN field.value->>'control' = 'select' THEN COALESCE((
                    SELECT option.value->>'label'
                    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(field.value->'options') = 'array' THEN field.value->'options' ELSE '[]'::jsonb END) AS option(value)
                    WHERE option.value->>'value' = r.values->>(field.value->>'key') LIMIT 1), '')
                ELSE r.values->>(field.value->>'key') END,
                '\s+', ' ', 'g')), 120)) AS title
        FROM form_records r
        JOIN form_revisions revision ON revision.id = r.revision_id
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(revision.schema->'fields') = 'array' THEN revision.schema->'fields' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS field(value, position)
        WHERE btrim(r.display_title) = ''
          AND field.value->>'control' IN ('short_text', 'long_text', 'select')
    ) candidate
    WHERE candidate.title <> ''
    ORDER BY candidate.id,
        CASE candidate.control WHEN 'short_text' THEN 0 WHEN 'long_text' THEN 1 ELSE 2 END,
        candidate.position
) derived
WHERE record.id = derived.id
RETURNING record.data_source_id
)
-- Make their forms due, so the worker publishes the new titles.
UPDATE data_source_refresh_states SET next_refresh_at = now()
WHERE data_source_id IN (SELECT data_source_id FROM titled);

-- +goose Down
ALTER TABLE form_records DROP COLUMN title_by_person;
DROP TABLE form_open_grants;
