package mosaic

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// DB is the subset of the pgx pool Mosaic uses.
type DB interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Begin(ctx context.Context) (pgx.Tx, error)
}

// buildInput fixes everything a report depends on besides the database, so a
// preview and a transmission for the same state produce the same document.
type buildInput struct {
	InstallationID string
	ReportID       string
	Policy         int
	Window         Window
	Categories     []string
	// ReliabilityStart and FeaturesStart are where window-based counters of
	// each category begin: the later of the window start and the moment the
	// category was enabled. Nothing before consent is ever counted.
	ReliabilityStart time.Time
	FeaturesStart    time.Time
}

type collector struct {
	db       DB
	registry *Registry
	host     func() hostFacts
	settings func(context.Context) (map[string]any, error)
	// listed reports whether a package ID is in the official marketplace
	// catalog. Nil means the catalog is unavailable and no package is named.
	listed  func(context.Context, string) bool
	started time.Time
	version string
	channel string
}

func (c *collector) build(ctx context.Context, in buildInput) (*Report, error) {
	report := newReport(c.registry, in.Policy, in.InstallationID, in.ReportID, in.Window, in.Categories)
	if err := c.installation(ctx, report, in); err != nil {
		return nil, fmt.Errorf("installation statistics: %w", err)
	}
	if report.enabled(CategoryReliability) && in.ReliabilityStart.Before(in.Window.End) {
		if err := c.reliability(ctx, report, Window{Start: in.ReliabilityStart, End: in.Window.End}, in.ReliabilityStart.After(in.Window.Start)); err != nil {
			return nil, fmt.Errorf("reliability: %w", err)
		}
	}
	if report.enabled(CategoryFeatures) {
		if err := c.features(ctx, report, Window{Start: in.FeaturesStart, End: in.Window.End}); err != nil {
			return nil, fmt.Errorf("feature usage: %w", err)
		}
	}
	return report, report.err
}

// normalizeVersion keeps only release version strings.
func (c *collector) normalizeVersion(raw string) string {
	return c.registry.normalizeVersion(raw)
}

func (r *Registry) normalizeVersion(raw string) string {
	value := strings.TrimSpace(raw)
	value = strings.TrimPrefix(value, "v")
	if r.patterns["version"].MatchString(value) {
		return value
	}
	return OtherValue
}

// PlaybackRelease accepts only the same bounded, anonymous release identity
// Mosaic can send. Missing or non-release identifiers remain unattributed.
func PlaybackRelease(family, version string) (string, string, bool) {
	registry := DefaultRegistry()
	version = registry.normalizeVersion(version)
	return family, version, version != OtherValue && family != "unknown" && contains(registry.Vocabulary("playerFamily"), family)
}

// playerFamily mirrors Studio's screenPlayerLabel: the reported family wins;
// Linux screens that predate family reporting are the legacy Electron Player.
// Unknown native platforms stay unknown instead of being guessed.
func playerFamily(reported, platform string) string {
	switch reported {
	case "edge", "electron-linux", "android", "windows", "browser":
		return reported
	}
	normalized := strings.ToLower(platform)
	switch {
	case normalized == "linux":
		return "electron-linux"
	case normalized == "browser":
		return "browser"
	case normalized == "windows":
		return "windows"
	case strings.Contains(normalized, "android") || strings.Contains(normalized, "fire") || strings.Contains(normalized, "google"):
		return "android"
	}
	return "unknown"
}

const activeScreens = `s.archived_at IS NULL AND s.deleted_at IS NULL`

func (c *collector) installation(ctx context.Context, report *Report, in buildInput) error {
	end := time.Now().UTC()
	if c.channel == "stable" || c.channel == "beta" {
		report.set("installation.server.channel", c.channel)
		if version := c.normalizeVersion(c.version); version != OtherValue {
			report.set("installation.server.version", version)
		}
	}
	host := c.host()
	report.set("installation.server.os", host.OS)
	report.set("installation.server.architecture", host.Architecture)
	report.set("installation.server.cpus", cpuBucket(host.CPUs))
	report.set("installation.server.installMethod", host.InstallMethod)
	if host.Distribution != "" {
		report.set("installation.server.distribution", host.Distribution)
		if host.DistributionMajor >= 0 && host.Distribution != OtherValue {
			report.set("installation.server.distributionMajor", host.DistributionMajor)
		}
	}
	if host.MemoryBytes > 0 {
		report.set("installation.server.memory", memoryBucket(host.MemoryBytes))
	}
	if !c.started.IsZero() {
		report.set("installation.server.uptime", uptimeBucket(time.Since(c.started)))
	}

	var serverVersion int
	var createdAt *time.Time
	if err := c.db.QueryRow(ctx, `SELECT current_setting('server_version_num')::int, (SELECT min(created_at) FROM organization_settings)`).Scan(&serverVersion, &createdAt); err != nil {
		return err
	}
	report.set("installation.server.databaseMajor", serverVersion/10000)
	if createdAt != nil {
		report.set("installation.server.age", ageBucket(end.Sub(*createdAt)))
	}

	var registered, active1, active7, active30 int64
	if err := c.db.QueryRow(ctx, `SELECT count(*),
		count(*) FILTER (WHERE s.last_heartbeat_at > $1::timestamptz - interval '1 day' AND s.last_heartbeat_at <= $1),
		count(*) FILTER (WHERE s.last_heartbeat_at > $1::timestamptz - interval '7 days' AND s.last_heartbeat_at <= $1),
		count(*) FILTER (WHERE s.last_heartbeat_at > $1::timestamptz - interval '30 days' AND s.last_heartbeat_at <= $1)
		FROM screens s WHERE `+activeScreens, end).Scan(&registered, &active1, &active7, &active30); err != nil {
		return err
	}
	report.set("installation.screens.registered", registered)
	report.set("installation.screens.active1d", active1)
	report.set("installation.screens.active7d", active7)
	report.set("installation.screens.active30d", active30)
	report.set("installation.screens.size", deploymentSize(registered))

	var groups int64
	if err := c.db.QueryRow(ctx, `SELECT count(*) FROM screen_groups WHERE deleted_at IS NULL`).Scan(&groups); err != nil {
		return err
	}
	report.set("installation.screens.groups", groups)

	rows, err := c.db.Query(ctx, `SELECT COALESCE(ps.player_family,''), s.platform, COALESCE(ps.player_architecture,''), s.player_version,
		ps.android_sdk, greatest(s.screen_width, s.screen_height), count(*)
		FROM screens s LEFT JOIN screen_player_status ps ON ps.screen_id = s.id
		WHERE `+activeScreens+`
		GROUP BY 1, 2, 3, 4, 5, 6`)
	if err != nil {
		return err
	}
	families := counts{}
	sdk := counts{}
	resolutions := counts{}
	versionRows := map[string]*row{}
	architectureRows := map[string]*row{}
	familyKeys := c.registry.Vocabulary("playerFamily")
	for rows.Next() {
		var reported, platform, architecture, playerVersion string
		var androidSDK *int
		var edge int
		var screens int64
		if err := rows.Scan(&reported, &platform, &architecture, &playerVersion, &androidSDK, &edge, &screens); err != nil {
			rows.Close()
			return err
		}
		family := playerFamily(reported, platform)
		families.add(familyKeys, family, screens)
		resolutions.add(c.registry.Vocabulary("resolutionBucket"), resolutionBucket(edge, 0), screens)
		if family == "android" && androidSDK != nil {
			if bucket, ok := androidSDKBucket(*androidSDK); ok {
				sdk.add(c.registry.Vocabulary("androidSdkBucket"), bucket, screens)
			}
		}
		version := c.normalizeVersion(playerVersion)
		addRowCount(versionRows, []string{family, version}, "screens", screens)
		if family == "edge" || family == "windows" {
			if architecture != "x86_64" && architecture != "aarch64" {
				architecture = "unknown"
			}
			addRowCount(architectureRows, []string{family, architecture}, "screens", screens)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	report.set("installation.players.families", families.document())
	report.set("installation.players.resolutions", resolutions.document())
	if len(sdk) > 0 {
		report.set("installation.players.androidSdk", sdk.document())
	}
	versionsMetric, _ := c.registry.Metric("installation.players.versions")
	report.set("installation.players.versions", rowsDocument([]string{"family", "version"},
		boundRows(rowList(versionRows), versionsMetric.MaxRows, weightOf("screens"), mergeValues)))
	architecturesMetric, _ := c.registry.Metric("installation.players.architectures")
	report.set("installation.players.architectures", rowsDocument([]string{"family", "architecture"},
		boundRows(rowList(architectureRows), architecturesMetric.MaxRows, weightOf("screens"), mergeValues)))

	capabilities := counts{}
	capabilityKeys := c.registry.Vocabulary("playerCapability")
	capabilityRows, err := c.db.Query(ctx, `SELECT capability, count(*)
		FROM screens s
		JOIN screen_player_status ps ON ps.screen_id = s.id AND jsonb_typeof(ps.player_capabilities) = 'object'
		CROSS JOIN LATERAL jsonb_object_keys(ps.player_capabilities) AS capability
		WHERE `+activeScreens+`
		GROUP BY capability`)
	if err != nil {
		return err
	}
	for capabilityRows.Next() {
		var capability string
		var screens int64
		if err := capabilityRows.Scan(&capability, &screens); err != nil {
			capabilityRows.Close()
			return err
		}
		if contains(capabilityKeys, capability) {
			capabilities[capability] += screens
		}
	}
	capabilityRows.Close()
	if err := capabilityRows.Err(); err != nil {
		return err
	}
	report.set("installation.players.capabilities", capabilities.document())
	return nil
}

func addRowCount(rows map[string]*row, dimensions []string, measure string, value int64) {
	key := strings.Join(dimensions, "\x00")
	item := rows[key]
	if item == nil {
		item = &row{dimensions: dimensions, values: map[string]any{}}
		rows[key] = item
	}
	current, _ := item.values[measure].(int64)
	item.values[measure] = current + value
}

func rowList(rows map[string]*row) []row {
	out := make([]row, 0, len(rows))
	for _, item := range rows {
		out = append(out, *item)
	}
	return out
}

func weightOf(measure string) func(row) int64 {
	return func(item row) int64 {
		value, _ := item.values[measure].(int64)
		return value
	}
}

// Validate observation identity before grouping; arbitrary metadata never
// becomes a report dimension. Legacy events remain unversioned.
const activityReleaseJoin = `LEFT JOIN LATERAL (
	SELECT e.metadata->>'observedPlayerFamily' AS family, e.metadata->>'observedPlayerVersion' AS version
	WHERE e.metadata->>'observedPlayerFamily' = ANY($4::text[])
		AND e.metadata->>'observedPlayerFamily' <> 'unknown'
		AND e.metadata->>'observedPlayerVersion' ~ $5
) observed_release ON true`

// reliability sums five-minute rollups, latest diagnostics snapshots and
// allowlisted Activity events in the window. Every measure is a sum or a
// mergeable histogram; nothing averages a percentile.
func (c *collector) reliability(ctx context.Context, report *Report, window Window, partial bool) error {
	playbackMetric, _ := c.registry.Metric("reliability.playback")
	devicesMetric, _ := c.registry.Metric("reliability.devices")
	histogram := func(id string) []float64 {
		metric, _ := c.registry.Metric(id)
		return metric.Bounds
	}
	roundTrip, dns, tls, firstByte := histogram("reliability.connectivity.roundTrip"), histogram("reliability.connectivity.dns"),
		histogram("reliability.connectivity.tls"), histogram("reliability.connectivity.firstByte")
	driftBounds := fieldBounds(devicesMetric, "drift")
	thermalKeys := c.registry.Vocabulary("thermalState")
	eventKeys := c.registry.Vocabulary("reliabilityEvent")

	rows, err := c.db.Query(ctx, `SELECT COALESCE(ps.player_family,''), s.platform,
		r.connected_seconds, r.disconnected_seconds,
		r.cache_hits, r.cache_misses, r.cache_eviction_count, r.integrity_failure_count, r.download_resume_count, r.download_failure_count, r.downloaded_bytes,
		r.socket_reconnect_count, r.network_interface_change_count, r.http_request_count, r.http_failure_count, r.http_client_error_count,
		r.http_server_error_count, r.request_retry_count, r.unexpected_reboot_count,
		r.average_round_trip_ms, r.dns_resolve_p95_ms, r.tls_handshake_p95_ms, r.time_to_first_byte_p95_ms, r.sync_drift_max_ms, r.thermal_distribution
		FROM screen_telemetry_rollups r
		JOIN screens s ON s.id = r.screen_id
		LEFT JOIN screen_player_status ps ON ps.screen_id = r.screen_id
		WHERE r.bucket_start >= $1 AND r.bucket_start < $2`, window.Start, window.End)
	if err != nil {
		return err
	}
	playback := map[string]*row{}
	playbackScreens := map[string]map[string]bool{}
	devices := map[string]*row{}
	connectivity := map[string]any{}
	cache := map[string]any{}
	var downloadedBytes int64
	add := func(values map[string]any, name string, value int64) {
		current, _ := values[name].(int64)
		values[name] = current + value
	}
	deviceRow := func(family string) *row {
		item := devices[family]
		if item == nil {
			item = &row{dimensions: []string{family}, values: map[string]any{}}
			devices[family] = item
		}
		return item
	}
	for rows.Next() {
		var reported, platform string
		var connected, disconnected int64
		var hits, misses, evictions, integrity, resumes, downloadFailures, downloaded int64
		var reconnects, interfaceChanges, requests, failures, clientErrors, serverErrors, retries, reboots int64
		var rtt *float32
		var dnsP95, tlsP95, firstByteP95, drift *int32
		var thermalRaw []byte
		if err := rows.Scan(&reported, &platform, &connected, &disconnected,
			&hits, &misses, &evictions, &integrity, &resumes, &downloadFailures, &downloaded,
			&reconnects, &interfaceChanges, &requests, &failures, &clientErrors, &serverErrors, &retries, &reboots,
			&rtt, &dnsP95, &tlsP95, &firstByteP95, &drift, &thermalRaw); err != nil {
			rows.Close()
			return err
		}

		add(connectivity, "connected", connected)
		add(connectivity, "disconnected", disconnected)
		add(connectivity, "reconnects", reconnects)
		add(connectivity, "interfaceChanges", interfaceChanges)
		add(connectivity, "requests", requests)
		add(connectivity, "failures", failures)
		add(connectivity, "clientErrors", clientErrors)
		add(connectivity, "serverErrors", serverErrors)
		add(connectivity, "retries", retries)
		if rtt != nil {
			addHistogram(connectivity, "roundTrip", roundTrip, float64(*rtt))
		}
		if dnsP95 != nil {
			addHistogram(connectivity, "dns", dns, float64(*dnsP95))
		}
		if tlsP95 != nil {
			addHistogram(connectivity, "tls", tls, float64(*tlsP95))
		}
		if firstByteP95 != nil {
			addHistogram(connectivity, "firstByte", firstByte, float64(*firstByteP95))
		}

		add(cache, "hits", hits)
		add(cache, "misses", misses)
		add(cache, "evictions", evictions)
		add(cache, "integrityFailures", integrity)
		add(cache, "downloadResumes", resumes)
		add(cache, "downloadFailures", downloadFailures)
		downloadedBytes += downloaded

		device := deviceRow(playerFamily(reported, platform))
		add(device.values, "unexpectedReboots", reboots)
		if drift != nil {
			value := float64(*drift)
			if value < 0 {
				value = -value
			}
			addHistogram(device.values, "drift", driftBounds, value)
		}
		if len(thermalRaw) > 0 {
			var thermal map[string]float64
			if json.Unmarshal(thermalRaw, &thermal) == nil {
				for state, seconds := range thermal {
					if contains(thermalKeys, state) && seconds > 0 {
						addCount(device.values, "thermal", state, int64(seconds))
					}
				}
			}
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	cache["downloadedMiB"] = downloadedBytes / (1 << 20)

	// Playback counters are attributed from one consistent database snapshot.
	// The ordinary rollup is retained for Studio and non-playback metrics.
	// Unattributed samples (including pre-upgrade data) are its remainder.
	playbackRow := func(screenID, family, version string) *row {
		rowKey := family + "\x00" + version
		item := playback[rowKey]
		if item == nil {
			item = &row{dimensions: []string{family, version}, values: map[string]any{}}
			playback[rowKey] = item
			playbackScreens[rowKey] = map[string]bool{}
		}
		playbackScreens[rowKey][screenID] = true
		return item
	}
	if err := c.playbackReleases(ctx, window, playbackRow); err != nil {
		return err
	}

	eventRows, err := c.db.Query(ctx, `SELECT e.screen_id::text, COALESCE(observed_release.family,ps.player_family,''), s.platform, COALESCE(observed_release.version,'other'), e.event_type, count(*)
		FROM player_activity_events e
		JOIN screens s ON s.id = e.screen_id
		LEFT JOIN screen_player_status ps ON ps.screen_id = e.screen_id
		`+activityReleaseJoin+`
		WHERE e.occurred_at >= $1 AND e.occurred_at < $2 AND e.event_type = ANY($3)
		GROUP BY 1, 2, 3, 4, 5`, window.Start, window.End, eventKeys, c.registry.Vocabulary("playerFamily"), c.registry.patterns["version"].String())
	if err != nil {
		return err
	}
	for eventRows.Next() {
		var screenID, reported, platform, version, eventType string
		var total int64
		if err := eventRows.Scan(&screenID, &reported, &platform, &version, &eventType, &total); err != nil {
			eventRows.Close()
			return err
		}
		// Release-linked Activity counts are an expansion of policy 2.
		item := playbackRow(screenID, playerFamily(reported, platform), c.activityReportVersion(report, version))
		addCount(item.values, "events", eventType, total)
	}
	eventRows.Close()
	if err := eventRows.Err(); err != nil {
		return err
	}
	covered := map[string]bool{}
	for key := range playback {
		for screen := range playbackScreens[key] {
			covered[screen] = true
		}
	}
	if err := c.deviceSnapshots(ctx, window, deviceRow); err != nil {
		return err
	}
	for _, item := range devices {
		if _, ok := item.values["screens"]; !ok {
			item.values["screens"] = int64(0)
		}
	}
	var deviceRows []row
	for _, item := range rowList(devices) {
		if item.values["screens"].(int64) > 0 {
			deviceRows = append(deviceRows, item)
		}
	}

	report.set("reliability.coverage.screens", int64(len(covered)))
	report.set("reliability.coverage.partial", partial)
	report.set("reliability.playback", rowsDocument([]string{"family", "version"},
		boundPlaybackRows(rowList(playback), playbackScreens, playbackMetric.MaxRows)))
	for name, value := range connectivity {
		report.set("reliability.connectivity."+name, value)
	}
	for name, value := range cache {
		report.set("reliability.cache."+name, value)
	}
	report.set("reliability.devices", rowsDocument([]string{"family"}, keepHeaviest(deviceRows, devicesMetric.MaxRows, weightOf("screens"))))
	if report.policy >= 2 {
		if err := c.failureDiagnostics(ctx, report, window); err != nil {
			return err
		}
	}
	if err := c.updates(ctx, report, window); err != nil {
		return err
	}
	return c.serverReliability(ctx, report, window)
}

// failureDiagnostics exports only fixed vocabulary values, not free-form
// messages, content identifiers, or other Activity metadata. Classification
// happens in SQL before grouping, so even arbitrary input has bounded groups.
func (c *collector) failureDiagnostics(ctx context.Context, report *Report, window Window) error {
	rows, err := c.db.Query(ctx, `SELECT COALESCE(observed_release.family,ps.player_family,''), s.platform, COALESCE(observed_release.version,'other'), e.event_type,
		CASE WHEN COALESCE(e.failure_code,'') = '' THEN ''
			WHEN e.failure_code = ANY($6::text[]) THEN e.failure_code ELSE 'other' END,
		CASE WHEN COALESCE(e.metadata->>'stallReason','') = '' THEN ''
			WHEN e.metadata->>'stallReason' = ANY($7::text[]) THEN e.metadata->>'stallReason' ELSE 'other' END,
		count(*)
		FROM player_activity_events e
		JOIN screens s ON s.id = e.screen_id
		LEFT JOIN screen_player_status ps ON ps.screen_id = e.screen_id
		`+activityReleaseJoin+`
		WHERE e.occurred_at >= $1 AND e.occurred_at < $2 AND e.event_type = ANY($3::text[])
		GROUP BY 1, 2, 3, 4, 5, 6`, window.Start, window.End,
		c.registry.Vocabulary("diagnosticEvent"), c.registry.Vocabulary("playerFamily"), c.registry.patterns["version"].String(), c.registry.Vocabulary("diagnosticFailureCode"),
		c.registry.Vocabulary("diagnosticStallReason"))
	if err != nil {
		return err
	}
	defer rows.Close()
	items := map[string]*row{}
	for rows.Next() {
		var reported, platform, version, event, code, reason string
		var total int64
		if err := rows.Scan(&reported, &platform, &version, &event, &code, &reason, &total); err != nil {
			return err
		}
		family := playerFamily(reported, platform)
		version = c.activityReportVersion(report, version)
		key := family + "\x00" + version
		item := items[key]
		if item == nil {
			item = &row{dimensions: []string{family, version}, values: map[string]any{}}
			items[key] = item
		}
		addCount(item.values, "events", event, total)
		if code != "" {
			addCount(item.values, "failureCodes", code, total)
		}
		if reason != "" {
			addCount(item.values, "stallReasons", reason, total)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(items) != 0 {
		metric, _ := c.registry.Metric("reliability.failureDiagnostics")
		result := boundDiagnosticRows(rowList(items), metric.MaxRows)
		report.set("reliability.failureDiagnostics", rowsDocument([]string{"family", "version"}, result))
	}
	return nil
}

// Policy 2 and earlier permit Activity counts by family, not producing release.
// Keep the existing unversioned wire format until the new policy is accepted.
func (c *collector) activityReportVersion(report *Report, version string) string {
	if report.policy < 3 {
		return OtherValue
	}
	return c.normalizeVersion(version)
}

// Reserve one overflow row per family. Keep the named releases with the most
// events; merge the remainder into that family's unknown-version bucket.
func boundDiagnosticRows(rows []row, maxRows int) []row {
	sortRows(rows)
	if len(rows) <= maxRows {
		return rows
	}
	weight := func(item row) int64 {
		var total int64
		for _, count := range item.values["events"].(map[string]any) {
			total += count.(int64)
		}
		return total
	}
	families := map[string]bool{}
	for _, item := range rows {
		families[item.dimensions[0]] = true
	}
	sort.SliceStable(rows, func(i, j int) bool { return weight(rows[i]) > weight(rows[j]) })
	kept := []row{}
	overflow := map[string]*row{}
	for _, item := range rows {
		family, version := item.dimensions[0], item.dimensions[1]
		if version != OtherValue && len(kept) < maxRows-len(families) {
			kept = append(kept, item)
			continue
		}
		if overflow[family] == nil {
			overflow[family] = &row{dimensions: []string{family, OtherValue}, values: map[string]any{}}
		}
		mergeValues(overflow[family].values, item.values)
	}
	kept = append(kept, rowList(overflow)...)
	sortRows(kept)
	return kept
}

// keepHeaviest bounds rows whose dimensions have no "other" value by keeping
// the rows with the most weight. The rest are dropped, never misattributed.
func keepHeaviest(rows []row, maxRows int, weight func(row) int64) []row {
	if len(rows) > maxRows {
		sort.SliceStable(rows, func(i, j int) bool { return weight(rows[i]) > weight(rows[j]) })
		rows = rows[:maxRows]
	}
	sortRows(rows)
	return rows
}

func fieldBounds(metric *Metric, name string) []float64 {
	for _, field := range metric.Measures {
		if field.Name == name {
			return field.Bounds
		}
	}
	return nil
}

func addHistogram(values map[string]any, name string, bounds []float64, value float64) {
	histogram, _ := values[name].([]int64)
	if histogram == nil {
		histogram = make([]int64, len(bounds)+1)
	}
	histogram[histogramIndex(bounds, value)]++
	values[name] = histogram
}

func addCount(values map[string]any, name, key string, value int64) {
	object, _ := values[name].(map[string]any)
	if object == nil {
		object = map[string]any{}
	}
	current, _ := object[key].(int64)
	object[key] = current + value
	values[name] = object
}

// deviceSnapshots adds per-family screen state from the latest diagnostics:
// renderer state, network link, decode path, refresh rate, shutdown reason
// and startup time. Only screens with contact in the window count.
func (c *collector) deviceSnapshots(ctx context.Context, window Window, deviceRow func(string) *row) error {
	firstFrameBounds := func() []float64 {
		metric, _ := c.registry.Metric("reliability.devices")
		return fieldBounds(metric, "startupFirstFrame")
	}()
	rows, err := c.db.Query(ctx, `SELECT COALESCE(ps.player_family,''), s.platform,
		ps.renderer_restart_count IS NOT NULL, ps.safe_mode_reason IS NOT NULL,
		ps.last_renderer_restart_at >= $1 AND ps.last_renderer_restart_at < $2,
		COALESCE(ts.network_link_type,''), COALESCE(ts.video_decoder_path,''), ts.display_refresh_hz,
		COALESCE(ts.last_shutdown_reason,''), ts.startup_first_frame_ms
		FROM screens s
		LEFT JOIN screen_player_status ps ON ps.screen_id = s.id
		LEFT JOIN screen_telemetry_snapshots ts ON ts.screen_id = s.id
		WHERE `+activeScreens+` AND s.last_heartbeat_at >= $1`, window.Start, window.End)
	if err != nil {
		return err
	}
	defer rows.Close()
	links, paths, reasons := c.registry.Vocabulary("networkLink"), c.registry.Vocabulary("decoderPath"), c.registry.Vocabulary("shutdownReason")
	for rows.Next() {
		var reported, platform, link, path, reason string
		var reporting, safeMode bool
		var restarted *bool
		var refresh *float32
		var firstFrame *int64
		if err := rows.Scan(&reported, &platform, &reporting, &safeMode, &restarted, &link, &path, &refresh, &reason, &firstFrame); err != nil {
			return err
		}
		item := deviceRow(playerFamily(reported, platform))
		values := item.values
		current, _ := values["screens"].(int64)
		values["screens"] = current + 1
		if reporting {
			addValue(values, "rendererReporting", 1)
			addValue(values, "safeMode", boolCount(safeMode))
			addValue(values, "rendererRestarted", boolCount(restarted != nil && *restarted))
		}
		if contains(links, link) {
			addCount(values, "networkLinks", link, 1)
		}
		if contains(paths, path) {
			addCount(values, "decoderPaths", path, 1)
		}
		if contains(reasons, reason) {
			addCount(values, "shutdownReasons", reason, 1)
		}
		if refresh != nil && *refresh > 0 {
			addCount(values, "refreshRates", refreshRateBucket(float64(*refresh)), 1)
		}
		if firstFrame != nil {
			addHistogram(values, "startupFirstFrame", firstFrameBounds, float64(*firstFrame))
		}
	}
	return rows.Err()
}

func addValue(values map[string]any, name string, value int64) {
	current, _ := values[name].(int64)
	values[name] = current + value
}

func boolCount(value bool) int64 {
	if value {
		return 1
	}
	return 0
}

func refreshRateBucket(hz float64) string {
	switch {
	case hz < 30:
		return "<30"
	case hz < 50:
		return "30-49"
	case hz < 62:
		return "50-61"
	case hz < 120:
		return "62-119"
	}
	return "120+"
}

// updates counts terminal update outcomes. Only durable terminal states in
// screen_update_states count; an update that is still running is not a
// success or a failure yet.
func (c *collector) updates(ctx context.Context, report *Report, window Window) error {
	rows, err := c.db.Query(ctx, `SELECT pr.player_family, pr.version_name, pr.channel, st.state,
		CASE
			WHEN st.state <> 'failed' THEN ''
			WHEN st.reconnect_at IS NOT NULL THEN 'reconnect'
			WHEN st.install_started_at IS NOT NULL THEN 'install'
			WHEN st.downloaded_at IS NOT NULL THEN 'verification'
			WHEN st.download_started_at IS NOT NULL THEN 'download'
			ELSE 'other'
		END,
		count(*)
		FROM screen_update_states st
		JOIN update_deployments d ON d.id = st.deployment_id
		JOIN player_releases pr ON pr.id = d.release_id
		WHERE COALESCE(st.completed_at, CASE WHEN st.state = 'failed' THEN st.updated_at END) >= $1
			AND COALESCE(st.completed_at, CASE WHEN st.state = 'failed' THEN st.updated_at END) < $2
			AND st.state IN ('succeeded','failed','cancelled','incompatible','already_current')
		GROUP BY 1, 2, 3, 4, 5`, window.Start, window.End)
	if err != nil {
		return err
	}
	outcomeKey := map[string]string{"succeeded": "succeeded", "failed": "failed", "cancelled": "cancelled", "incompatible": "incompatible", "already_current": "alreadyCurrent"}
	items := map[string]*row{}
	for rows.Next() {
		var family, versionName, channel, state, stage string
		var total int64
		if err := rows.Scan(&family, &versionName, &channel, &state, &stage, &total); err != nil {
			rows.Close()
			return err
		}
		if channel != "stable" && channel != "beta" {
			continue
		}
		family = playerFamily(family, "")
		key := strings.Join([]string{family, c.normalizeVersion(versionName), channel}, "\x00")
		item := items[key]
		if item == nil {
			item = &row{dimensions: []string{family, c.normalizeVersion(versionName), channel}, values: map[string]any{}}
			items[key] = item
		}
		addCount(item.values, "outcomes", outcomeKey[state], total)
		if stage != "" {
			addCount(item.values, "failedAt", stage, total)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	metric, _ := c.registry.Metric("reliability.updates")
	weight := func(item row) int64 {
		var total int64
		outcomes, _ := item.values["outcomes"].(map[string]any)
		for _, value := range outcomes {
			number, _ := value.(int64)
			total += number
		}
		return total
	}
	report.set("reliability.updates", rowsDocument([]string{"family", "target", "channel"},
		boundRowsByLastVersion(rowList(items), metric.MaxRows, weight)))
	return nil
}

// boundRowsByLastVersion bounds update rows, whose version is the middle
// dimension, by temporarily moving it last.
func boundRowsByLastVersion(rows []row, maxRows int, weight func(row) int64) []row {
	for i := range rows {
		rows[i].dimensions = []string{rows[i].dimensions[0], rows[i].dimensions[2], rows[i].dimensions[1]}
	}
	bounded := boundRows(rows, maxRows, weight, mergeValues)
	for i := range bounded {
		bounded[i].dimensions = []string{bounded[i].dimensions[0], bounded[i].dimensions[2], bounded[i].dimensions[1]}
	}
	sortRows(bounded)
	return bounded
}

func (c *collector) serverReliability(ctx context.Context, report *Report, window Window) error {
	var mediaOK, mediaFailed, backupOK, backupFailed, sourcesHealthy, sourcesFailing int64
	err := c.db.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM media_jobs WHERE status='succeeded' AND completed_at >= $1 AND completed_at < $2),
		(SELECT count(*) FROM media_jobs WHERE status='failed' AND updated_at >= $1 AND updated_at < $2),
		(SELECT count(*) FROM backup_jobs WHERE kind='backup' AND status='succeeded' AND completed_at >= $1 AND completed_at < $2),
		(SELECT count(*) FROM backup_jobs WHERE kind='backup' AND status='failed' AND updated_at >= $1 AND updated_at < $2),
		(SELECT count(*) FROM data_source_refresh_states WHERE last_attempt_at >= $1 AND last_attempt_at < $2 AND last_success_at >= last_attempt_at),
		(SELECT count(*) FROM data_source_refresh_states WHERE last_attempt_at >= $1 AND last_attempt_at < $2 AND (last_success_at IS NULL OR last_success_at < last_attempt_at))`,
		window.Start, window.End).Scan(&mediaOK, &mediaFailed, &backupOK, &backupFailed, &sourcesHealthy, &sourcesFailing)
	if err != nil {
		return err
	}
	report.set("reliability.server.mediaJobs", map[string]any{"succeeded": mediaOK, "failed": mediaFailed})
	report.set("reliability.server.backups", map[string]any{"succeeded": backupOK, "failed": backupFailed})
	report.set("reliability.server.dataSources", map[string]any{"healthy": sourcesHealthy, "failing": sourcesFailing})
	return nil
}

func (c *collector) features(ctx context.Context, report *Report, window Window) error {
	var layouts, playlists, campaigns, spanGroups, locations, networks, customRoles, users, webhooks, tokens, policies, fonts int64
	err := c.db.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM layouts WHERE deleted_at IS NULL AND NOT is_template),
		(SELECT count(*) FROM playlists WHERE deleted_at IS NULL AND NOT system_managed),
		(SELECT count(*) FROM campaigns WHERE archived_at IS NULL),
		(SELECT count(*) FROM screen_groups WHERE deleted_at IS NULL AND display_mode = 'span'),
		(SELECT count(*) FROM locations),
		(SELECT count(*) FROM presentation_networks),
		(SELECT count(*) FROM roles WHERE NOT builtin),
		(SELECT count(*) FROM users WHERE active),
		(SELECT count(*) FROM notification_webhooks WHERE enabled AND deleted_at IS NULL),
		(SELECT count(*) FROM integration_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())),
		(SELECT count(*) FROM screen_player_policies) + (SELECT count(*) FROM screen_group_player_policies),
		(SELECT count(*) FROM font_families WHERE deleted_at IS NULL)`).Scan(&layouts, &playlists, &campaigns, &spanGroups, &locations, &networks, &customRoles, &users, &webhooks, &tokens, &policies, &fonts)
	if err != nil {
		return err
	}
	report.set("features.content.layouts", layouts)
	report.set("features.content.playlists", playlists)
	report.set("features.content.campaigns", campaigns)
	report.set("features.management.spanGroups", spanGroups)
	report.set("features.management.locations", locations)
	report.set("features.management.presentationNetworks", networks)
	report.set("features.management.customRoles", customRoles)
	report.set("features.management.users", userBucket(users))
	report.set("features.management.webhooks", webhooks)
	report.set("features.management.integrationTokens", tokens)
	report.set("features.management.playerPolicies", policies)
	report.set("features.management.customFonts", fonts)

	if err := c.groupCounts(ctx, report, "features.content.assets", `SELECT type, count(*) FROM assets WHERE deleted_at IS NULL GROUP BY type`, nil); err != nil {
		return err
	}
	if err := c.groupCounts(ctx, report, "features.content.schedules", `SELECT type, count(*) FROM schedules WHERE deleted_at IS NULL AND enabled GROUP BY type`, nil); err != nil {
		return err
	}
	if err := c.groupCounts(ctx, report, "features.content.videoCodecs", `SELECT COALESCE(video_codec,''), count(*) FROM assets WHERE deleted_at IS NULL AND type='video' AND video_codec IS NOT NULL GROUP BY 1`, videoCodecFamily); err != nil {
		return err
	}
	if err := c.groupCounts(ctx, report, "features.widgets", `SELECT w.provider, count(*) FROM widgets w JOIN assets a ON a.id = w.asset_id WHERE a.deleted_at IS NULL GROUP BY 1`, nil); err != nil {
		return err
	}
	if err := c.groupCounts(ctx, report, "features.dataSources", `SELECT provider, count(*) FROM data_sources WHERE deleted_at IS NULL AND NOT system_managed GROUP BY 1`, nil); err != nil {
		return err
	}
	if err := c.groupCounts(ctx, report, "features.plugins.bundled", `SELECT plugin_id, 1 FROM plugin_installations`, nil); err != nil {
		return err
	}

	sizes := make([]int64, 5)
	metric, _ := c.registry.Metric("features.content.mediaSizes")
	sizeRows, err := c.db.Query(ctx, `SELECT original_size FROM assets WHERE deleted_at IS NULL AND type IN ('image','video') AND original_size IS NOT NULL`)
	if err != nil {
		return err
	}
	for sizeRows.Next() {
		var size int64
		if err := sizeRows.Scan(&size); err != nil {
			sizeRows.Close()
			return err
		}
		sizes[histogramIndex(metric.Bounds, float64(size)/(1<<20))]++
	}
	sizeRows.Close()
	if err := sizeRows.Err(); err != nil {
		return err
	}
	report.set("features.content.mediaSizes", sizes)

	if err := c.packages(ctx, report); err != nil {
		return err
	}

	if c.settings != nil {
		values, err := c.settings(ctx)
		if err != nil {
			return err
		}
		if value, ok := values["content.review_policy"].(string); ok && contains(c.registry.Vocabulary("reviewPolicy"), value) {
			report.set("features.management.reviewPolicy", value)
		}
		for key, metricID := range map[string]string{
			"snapshots.enabled":     "features.management.snapshots",
			"notifications.enabled": "features.management.notifications",
		} {
			if value, ok := values[key].(bool); ok {
				report.set(metricID, value)
			}
		}
	}

	// Usage counters cover only time after the category was enabled. With no
	// such time in this window they are omitted, not reported as zero.
	if !window.Start.Before(window.End) {
		return nil
	}
	if err := c.groupCounts(ctx, report, "features.usage.commands", `SELECT type, count(*) FROM player_commands WHERE created_at >= $1 AND created_at < $2 GROUP BY 1`, commandCategory, window.Start, window.End); err != nil {
		return err
	}
	var publications, liveView, takeovers, proofOfPlay, deployments int64
	if err := c.db.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM publication_history WHERE published_at >= $1 AND published_at < $2),
		(SELECT count(*) FROM screen_previews WHERE captured_at >= $1 AND captured_at < $2),
		(SELECT count(*) FROM takeovers WHERE activated_at >= $1 AND activated_at < $2),
		(SELECT count(DISTINCT screen_id) FROM expected_playback_windows WHERE match_evaluated_at >= $1 AND match_evaluated_at < $2),
		(SELECT count(*) FROM update_deployments WHERE created_at >= $1 AND created_at < $2)`,
		window.Start, window.End).Scan(&publications, &liveView, &takeovers, &proofOfPlay, &deployments); err != nil {
		return err
	}
	report.set("features.usage.publications", publications)
	report.set("features.usage.liveView", liveView)
	report.set("features.usage.takeovers", takeovers)
	report.set("features.usage.proofOfPlay", proofOfPlay)
	report.set("features.usage.updateDeployments", deployments)
	return nil
}

// groupCounts runs a (key, count) query and folds keys outside the metric's
// allowlist into "other", or drops them when the vocabulary has no "other".
func (c *collector) groupCounts(ctx context.Context, report *Report, metricID, query string, mapKey func(string) string, args ...any) error {
	metric, ok := c.registry.Metric(metricID)
	if !ok {
		return fmt.Errorf("metric %s is not registered", metricID)
	}
	allowed := metric.AllowedKeys()
	result := counts{}
	rows, err := c.db.Query(ctx, query, args...)
	if err != nil {
		return err
	}
	for rows.Next() {
		var key string
		var total int64
		if err := rows.Scan(&key, &total); err != nil {
			rows.Close()
			return err
		}
		if mapKey != nil {
			key = mapKey(key)
		}
		result.add(allowed, key, total)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if metric.Max != nil {
		for key, value := range result {
			if float64(value) > *metric.Max {
				result[key] = int64(*metric.Max)
			}
		}
	}
	report.set(metricID, result.document())
	return nil
}

// packages names a package only when it was installed from the marketplace
// and its identity is in the official catalog. Everything else is a count.
func (c *collector) packages(ctx context.Context, report *Report) error {
	rows, err := c.db.Query(ctx, `SELECT package_id, package_version, source_kind FROM installed_packages ORDER BY package_id`)
	if err != nil {
		return err
	}
	type installed struct{ id, version, source string }
	var all []installed
	for rows.Next() {
		var item installed
		if err := rows.Scan(&item.id, &item.version, &item.source); err != nil {
			rows.Close()
			return err
		}
		all = append(all, item)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	public := map[string]*row{}
	var private int64
	for _, item := range all {
		if item.source == "marketplace" && c.listed != nil && c.registry.patterns["packageId"].MatchString(item.id) && c.listed(ctx, item.id) {
			public[item.id] = &row{dimensions: []string{item.id, c.normalizeVersion(item.version)}, values: map[string]any{}}
			continue
		}
		private++
	}
	metric, _ := c.registry.Metric("features.plugins.marketplace")
	list := rowList(public)
	sortRows(list)
	if len(list) > metric.MaxRows {
		private += int64(len(list) - metric.MaxRows)
		list = list[:metric.MaxRows]
	}
	report.set("features.plugins.marketplace", rowsDocument([]string{"id", "version"}, list))
	report.set("features.plugins.private", private)
	return nil
}
