-- +goose Up
-- +goose StatementBegin

-- Emergency Alerts moves to Plugin Manifest API 3. The host stores the alert
-- rules in plugin_instances and the monitor configuration in plugin_settings.
-- The legacy alert_rules and alert_rule_targets tables and the configuration
-- columns of alert_monitor stay, unread, for one release, so a downgrade or
-- an investigation can still see them. A later migration drops them.

-- The monitor row keeps only poll health. Each poll records whether
-- monitoring is on and how many rules are enabled, so status and removal
-- checks need no read of host storage.
ALTER TABLE alert_monitor
    ADD COLUMN monitoring boolean NOT NULL DEFAULT FALSE,
    ADD COLUMN enabled_rules integer NOT NULL DEFAULT 0 CHECK (enabled_rules >= 0);
UPDATE alert_monitor SET monitoring = enabled,
    enabled_rules = (SELECT count(*) FROM alert_rules WHERE enabled);

-- An activation can outlive its rule until the plugin ends its Takeover:
-- the host deletes the instance, and instance.changed@1 tells the plugin.
ALTER TABLE alert_activations DROP CONSTRAINT alert_activations_rule_id_fkey;

-- Each rule is copied with its ID, so activations, Takeover audit metadata,
-- and Player state IDs keep pointing at the same rule. An instance has one
-- target scope, so a rule that targeted screens and groups becomes two
-- rules: the original ID keeps the screens and a derived ID takes the
-- groups.
INSERT INTO plugin_instances (id, organization_id, plugin_id, kind, name, enabled, priority, target_scope,
                              configuration, created_by, updated_by, created_at, updated_at)
SELECT parts.id, r.organization_id, 'emergency_alerts', 'rule', parts.name, r.enabled, 0, parts.scope,
       jsonb_strip_nulls(jsonb_build_object(
           'eventNames', to_jsonb(r.event_names),
           'minimumSeverity', r.minimum_severity,
           'minimumUrgency', r.minimum_urgency,
           'responseMode', r.response_mode,
           'presentationMode', CASE WHEN r.response_mode = 'takeover' THEN r.presentation_mode ELSE 'builtin' END,
           'playlistId', CASE WHEN r.response_mode = 'takeover' AND r.presentation_mode = 'playlist'
               THEN r.playlist_id::text END,
           'maximumDurationMinutes', r.maximum_duration_minutes,
           'tickerDisplayMode', r.ticker_display_mode,
           'tickerHeightPx', r.ticker_height_px,
           'tickerSpeed', r.ticker_speed)),
       r.created_by, r.created_by, r.created_at, r.updated_at
FROM alert_rules r
CROSS JOIN LATERAL (
    SELECT EXISTS (SELECT 1 FROM alert_rule_targets t WHERE t.rule_id = r.id AND t.target_type = 'screen') AS screens,
           EXISTS (SELECT 1 FROM alert_rule_targets t WHERE t.rule_id = r.id AND t.target_type = 'group') AS groups
) has
CROSS JOIN LATERAL (
    SELECT r.id AS id, r.name AS name,
           CASE WHEN has.screens OR NOT has.groups THEN 'screens' ELSE 'sync_groups' END AS scope
    UNION ALL
    SELECT md5(r.id::text || ':groups')::uuid, left(r.name, 169) || ' (groups)', 'sync_groups'
    WHERE has.screens AND has.groups
) parts
ON CONFLICT (id) DO NOTHING;

INSERT INTO plugin_instance_targets (instance_id, target_type, target_id)
SELECT i.id, i.target_scope, coalesce(t.screen_id, t.screen_group_id)
FROM alert_rule_targets t
JOIN plugin_instances i ON i.plugin_id = 'emergency_alerts' AND (
       (i.id = t.rule_id AND i.target_scope = 'screens' AND t.target_type = 'screen')
    OR (i.id = t.rule_id AND i.target_scope = 'sync_groups' AND t.target_type = 'group')
    OR (i.id = md5(t.rule_id::text || ':groups')::uuid AND t.target_type = 'group'))
ON CONFLICT DO NOTHING;

-- The managed built-in presentation of each rule stays that rule's.
CREATE TABLE alert_rule_presentations (
    rule_id uuid PRIMARY KEY REFERENCES plugin_instances(id) ON DELETE CASCADE,
    data_source_id uuid REFERENCES data_sources(id) ON DELETE SET NULL,
    widget_id uuid REFERENCES assets(id) ON DELETE SET NULL,
    playlist_id uuid REFERENCES playlists(id) ON DELETE SET NULL
);
INSERT INTO alert_rule_presentations (rule_id, data_source_id, widget_id, playlist_id)
SELECT r.id, r.managed_data_source_id, r.managed_widget_id, r.managed_playlist_id
FROM alert_rules r
JOIN plugin_instances i ON i.id = r.id AND i.plugin_id = 'emergency_alerts'
WHERE r.managed_playlist_id IS NOT NULL OR r.managed_data_source_id IS NOT NULL OR r.managed_widget_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- An installation that used the plugin keeps its monitor. The NWS is now
-- reached through a host connection, so the upgrade makes the record an
-- operator makes on a new installation, and the settings choose it.
CREATE TEMPORARY TABLE emergency_alerts_upgrade ON COMMIT DROP AS
SELECT o.id AS organization_id, gen_random_uuid() AS connection_id, gen_random_uuid() AS settings_id,
       m.enabled, m.areas, m.zones, m.poll_interval_seconds, m.updated_by
FROM organization_settings o
JOIN alert_monitor m ON m.singleton
WHERE (EXISTS (SELECT 1 FROM plugin_installations p WHERE p.plugin_id = 'emergency_alerts')
       OR m.enabled OR EXISTS (SELECT 1 FROM alert_rules))
  AND NOT EXISTS (SELECT 1 FROM plugin_settings s WHERE s.plugin_id = 'emergency_alerts' AND s.scope = 'organization')
LIMIT 1;

INSERT INTO plugin_connections (id, organization_id, plugin_id, definition_id, name, created_by, updated_by)
SELECT connection_id, organization_id, 'emergency_alerts', 'nws', 'National Weather Service', updated_by, updated_by
FROM emergency_alerts_upgrade;

INSERT INTO plugin_settings (id, organization_id, plugin_id, scope, "values", updated_by)
SELECT settings_id, organization_id, 'emergency_alerts', 'organization',
       jsonb_build_object('enabled', enabled, 'connection', connection_id::text, 'areas', to_jsonb(areas),
                          'zones', to_jsonb(zones), 'pollIntervalSeconds', poll_interval_seconds),
       updated_by
FROM emergency_alerts_upgrade;

INSERT INTO plugin_connection_references (connection_id, plugin_id, owner_type, owner_id, settings_id, field_key, label)
SELECT connection_id, 'emergency_alerts', 'settings', settings_id, settings_id, 'connection', 'Emergency Alerts settings'
FROM emergency_alerts_upgrade;

-- A monitor that was polling or still has live activations needs its
-- first durable poll timer now, even when monitoring is disabled.
INSERT INTO plugin_deliveries (id, plugin_id, definition_version, installed_at, kind, source, subject, payload,
                               due_at, next_attempt_at)
SELECT gen_random_uuid(), 'emergency_alerts', 1, p.installed_at, 'timer', 'poll', 'timer:poll', ''::bytea, now(), now()
FROM plugin_installations p
JOIN alert_monitor m ON m.singleton
WHERE p.plugin_id = 'emergency_alerts'
  AND (m.enabled OR EXISTS (SELECT 1 FROM alert_activations WHERE cleared_at IS NULL))
ON CONFLICT DO NOTHING;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

-- The legacy rows were never changed, so a downgrade reads them again.
-- Changes made after the upgrade exist only in host storage.
DELETE FROM plugin_deliveries WHERE plugin_id = 'emergency_alerts';
DELETE FROM plugin_connection_references WHERE plugin_id = 'emergency_alerts';
DELETE FROM plugin_settings WHERE plugin_id = 'emergency_alerts';
DELETE FROM plugin_connections WHERE plugin_id = 'emergency_alerts';
DROP TABLE alert_rule_presentations;
DELETE FROM plugin_instances WHERE plugin_id = 'emergency_alerts';
DELETE FROM alert_activations a WHERE NOT EXISTS (SELECT 1 FROM alert_rules r WHERE r.id = a.rule_id);
ALTER TABLE alert_activations ADD CONSTRAINT alert_activations_rule_id_fkey
    FOREIGN KEY (rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE;
ALTER TABLE alert_monitor DROP COLUMN enabled_rules, DROP COLUMN monitoring;

-- +goose StatementEnd
