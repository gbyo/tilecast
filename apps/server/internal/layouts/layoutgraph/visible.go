// Package layoutgraph contains the published Layout dependency queries used
// by playback. The full dependency index remains the authority for editing
// and deletion protection.
package layoutgraph

// VisibleDependencies is a SQL relation with the same columns as
// layout_revision_dependencies. It excludes references that occur only in
// hidden placements, but retains the canvas background and the Data Source of
// a details page.
const VisibleDependencies = `(
	SELECT d.revision_id,d.dependency_type,d.dependency_id
	FROM layout_revision_dependencies d
	JOIN layout_revisions r ON r.id=d.revision_id
	WHERE (d.dependency_type='asset' AND r.document->'canvas'->>'backgroundAssetId'=d.dependency_id::text)
	OR (d.dependency_type='data_source' AND r.document->'interaction'->'record'->>'dataSourceId'=d.dependency_id::text)
	OR EXISTS (
		SELECT 1 FROM jsonb_array_elements(r.document->'placements') AS p(placement)
		WHERE placement->'visible'='true'::jsonb
		AND d.dependency_id::text=CASE d.dependency_type
			WHEN 'asset' THEN placement->>'assetId'
			WHEN 'widget' THEN placement->>'widgetId'
			WHEN 'playlist' THEN placement->>'playlistId'
			WHEN 'data_source' THEN placement->'primitive'->'binding'->>'dataSourceId'
			WHEN 'font' THEN placement->'primitive'->>'fontId'
		END
	)
)`
