package mosaic

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

func repositoryFile(t *testing.T, parts ...string) []byte {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate the test file")
	}
	raw, err := os.ReadFile(filepath.Join(append([]string{filepath.Dir(file), "..", "..", "..", ".."}, parts...)...))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// The collector validates against apps/mosaic/contract/metrics.json. The
// Server embeds a copy; they must be identical or the two sides disagree on
// what a valid report is.
func TestRegistryMatchesContract(t *testing.T) {
	contract := repositoryFile(t, "apps", "mosaic", "contract", "metrics.json")
	if !bytes.Equal(contract, registryJSON) {
		t.Fatal("internal/mosaic/metrics.json differs from apps/mosaic/contract/metrics.json; copy the contract file")
	}
}

// Built-in vocabularies are allowlists of public, first-party identifiers.
// A new release Widget, Data Source, bundled plugin or Player capability must
// be registered (and reviewed) before Mosaic can name it.
func TestVocabulariesCoverReleaseCatalog(t *testing.T) {
	registry := DefaultRegistry()
	catalog, err := contentdefs.Load()
	if err != nil {
		t.Fatal(err)
	}
	for _, widget := range catalog.Widgets {
		if !contains(registry.Vocabulary("widget"), widget.ID) {
			t.Errorf("release Widget %q is not in the widget vocabulary", widget.ID)
		}
	}
	for _, source := range catalog.DataSources {
		if !contains(registry.Vocabulary("dataSource"), source.ID) {
			t.Errorf("release Data Source %q is not in the dataSource vocabulary", source.ID)
		}
	}
	var bundled []string
	for _, definition := range plugins.Definitions() {
		bundled = append(bundled, definition.ID)
	}
	sort.Strings(bundled)
	got := registry.Vocabulary("bundledPlugin")
	sort.Strings(got)
	if strings.Join(got, ",") != strings.Join(bundled, ",") {
		t.Errorf("bundledPlugin vocabulary %v, bundled plugins %v", got, bundled)
	}
	var capabilities struct {
		Capabilities []struct {
			ID string `json:"id"`
		} `json:"capabilities"`
	}
	if err := json.Unmarshal(repositoryFile(t, "packages", "player-contracts", "player-capabilities.json"), &capabilities); err != nil {
		t.Fatal(err)
	}
	for _, capability := range capabilities.Capabilities {
		if !contains(registry.Vocabulary("playerCapability"), capability.ID) {
			t.Errorf("Player capability %q is not in the playerCapability vocabulary", capability.ID)
		}
	}
}

func TestRegistryDocumentsEveryMetric(t *testing.T) {
	for _, metric := range DefaultRegistry().Metrics {
		if metric.Introduced.Policy < 1 {
			t.Errorf("%s has no policy version", metric.ID)
		}
	}
}

func TestNamedFailureDiagnosticsRequireNewPolicy(t *testing.T) {
	registry := DefaultRegistry()
	for _, tc := range []struct {
		policy  int
		version string
		valid   bool
	}{
		{1, "other", false},
		{2, "other", true},
		{2, "1.6.0", false},
		{3, "other", true},
		{3, "1.6.0", true},
	} {
		report := validReport()
		report["policy"] = float64(tc.policy)
		report["categories"] = []any{"installation", "reliability"}
		report["reliability"] = map[string]any{
			"failureDiagnostics": []any{map[string]any{
				"family": "edge", "version": tc.version,
				"events": map[string]any{"renderer.failure": float64(1)},
			}},
		}
		if err := registry.Validate(report); (err == nil) != tc.valid {
			t.Errorf("policy %d version %s: %v (want valid=%v)", tc.policy, tc.version, err, tc.valid)
		}
	}
}

func validReport() map[string]any {
	return map[string]any{
		"schema": float64(1), "policy": float64(1),
		"installationId": "AAAAAAAAAAAAAAAAAAAAAA", "reportId": "BBBBBBBBBBBBBBBBBBBBBB",
		"window":     map[string]any{"start": "2026-11-29T00:00:00Z", "end": "2026-11-30T00:00:00Z"},
		"categories": []any{"installation"},
		"installation": map[string]any{
			"server":  map[string]any{"version": "0.27.0", "channel": "stable"},
			"screens": map[string]any{"registered": float64(4)},
		},
	}
}

func TestValidateRejectsUnregisteredAndOutOfRangeFields(t *testing.T) {
	registry := DefaultRegistry()
	if err := registry.Validate(validReport()); err != nil {
		t.Fatalf("valid report rejected: %v", err)
	}
	cases := map[string]func(map[string]any){
		"unknown top-level field": func(r map[string]any) { r["hostname"] = "school-server" },
		"MFA scope": func(r map[string]any) {
			r["categories"] = []any{"installation", "features"}
			r["features"] = map[string]any{"management": map[string]any{"mfaScope": "administrators"}}
		},
		"scheduled backups": func(r map[string]any) {
			r["categories"] = []any{"installation", "features"}
			r["features"] = map[string]any{"management": map[string]any{"scheduledBackups": true}}
		},
		"unknown nested field": func(r map[string]any) {
			r["installation"].(map[string]any)["server"].(map[string]any)["hostname"] = "x"
		},
		"screen name smuggled as a version": func(r map[string]any) {
			r["installation"].(map[string]any)["server"].(map[string]any)["version"] = "Lobby TV"
		},
		"value out of range": func(r map[string]any) {
			r["installation"].(map[string]any)["screens"].(map[string]any)["registered"] = float64(-1)
		},
		"fraction": func(r map[string]any) {
			r["installation"].(map[string]any)["screens"].(map[string]any)["registered"] = 1.5
		},
		"section of a disabled category": func(r map[string]any) {
			r["features"] = map[string]any{"content": map[string]any{"layouts": float64(1)}}
		},
		"dependent without parent": func(r map[string]any) { r["categories"] = []any{"reliability"} },
		"bad identifier":           func(r map[string]any) { r["installationId"] = "my-server.example.org" },
		"non-UTC window": func(r map[string]any) {
			r["window"] = map[string]any{"start": "2026-11-29T00:00:00+01:00", "end": "2026-11-30T00:00:00Z"}
		},
		"window too long": func(r map[string]any) {
			r["window"] = map[string]any{"start": "2026-11-01T00:00:00Z", "end": "2026-11-30T00:00:00Z"}
		},
		"future policy": func(r map[string]any) { r["policy"] = float64(99) },
		"unknown counts key": func(r map[string]any) {
			r["installation"].(map[string]any)["players"] = map[string]any{"families": map[string]any{"my-private-player": float64(1)}}
		},
		"too many rows": func(r map[string]any) {
			rows := []any{}
			for i := 0; i < 30; i++ {
				rows = append(rows, map[string]any{"family": "edge", "version": "0.1." + string(rune('0'+i%10)), "screens": float64(1)})
			}
			r["installation"].(map[string]any)["players"] = map[string]any{"versions": rows}
		},
		"repeated row": func(r map[string]any) {
			r["installation"].(map[string]any)["players"] = map[string]any{"versions": []any{
				map[string]any{"family": "edge", "version": "0.27.0", "screens": float64(1)},
				map[string]any{"family": "edge", "version": "0.27.0", "screens": float64(1)},
			}}
		},
		"unknown row field": func(r map[string]any) {
			r["installation"].(map[string]any)["players"] = map[string]any{"versions": []any{
				map[string]any{"family": "edge", "version": "0.27.0", "screens": float64(1), "screenName": "Lobby"},
			}}
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			report := validReport()
			mutate(report)
			if err := registry.Validate(report); err == nil {
				t.Fatal("report was accepted")
			}
		})
	}
}

// worstCaseReport fills every metric with the largest values and the most
// rows the registry allows.
func worstCaseReport(t *testing.T, registry *Registry) map[string]any {
	t.Helper()
	report := newReport(registry, registry.Policy, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB",
		Window{Start: time.Date(2026, 11, 23, 0, 0, 0, 0, time.UTC), End: time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)},
		[]string{CategoryInstallation, CategoryReliability, CategoryFeatures})
	longest := func(values []string) string {
		best := values[0]
		for _, value := range values {
			if len(value) > len(best) {
				best = value
			}
		}
		return best
	}
	var fieldValue func(field Field, index int) any
	fieldValue = func(field Field, index int) any {
		switch field.Type {
		case "enum":
			return field.keys[index%len(field.keys)]
		case "version":
			return "100.100." + strings.Repeat("9", 2) + string(rune('0'+index%10)) + "-beta.99"[:0] + ""
		case "packageId":
			// The longest accepted ID has four 63-character labels.
			// Keep IDs distinct across the bounded marketplace rows.
			label := strings.Repeat("a", 63)
			return string(rune('a'+index%26)) + label[1:] + "." + label + "." + label + "." + label
		case "integer":
			return int64(*field.Max)
		case "counts":
			object := map[string]any{}
			for _, key := range field.keys {
				object[key] = int64(*field.Max)
			}
			return object
		case "histogram":
			buckets := make([]int64, len(field.Bounds)+1)
			for i := range buckets {
				buckets[i] = int64(*field.Max)
			}
			return buckets
		}
		return nil
	}
	for _, metric := range registry.Metrics {
		switch metric.Type {
		case "enum":
			report.set(metric.ID, longest(metric.keys))
		case "version":
			report.set(metric.ID, "100.100.100-beta.99")
		case "boolean":
			report.set(metric.ID, false)
		case "integer":
			report.set(metric.ID, int64(*metric.Max))
		case "counts":
			object := map[string]any{}
			for _, key := range metric.keys {
				object[key] = int64(*metric.Max)
			}
			report.set(metric.ID, object)
		case "histogram":
			buckets := make([]int64, len(metric.Bounds)+1)
			for i := range buckets {
				buckets[i] = int64(*metric.Max)
			}
			report.set(metric.ID, buckets)
		case "rows":
			var rows []any
			for i := 0; i < metric.MaxRows; i++ {
				item := map[string]any{}
				for d, dimension := range metric.Dimensions {
					value := fieldValue(dimension, i)
					if dimension.Type == "version" {
						value = "100.100.1" + string(rune('0'+i/10)) + string(rune('0'+i%10)) + "-beta.99"
					}
					if dimension.Type == "enum" && d > 0 {
						value = dimension.keys[(i/10)%len(dimension.keys)]
					}
					item[dimension.Name] = value
				}
				for _, measure := range metric.Measures {
					item[measure.Name] = fieldValue(measure, i)
				}
				rows = append(rows, item)
			}
			report.set(metric.ID, rows)
		}
	}
	if report.err != nil {
		t.Fatal(report.err)
	}
	return report.Document()
}

// The registry's row and key limits must keep the largest valid report under
// the hard size limit, so a valid report is never refused for its size.
func TestWorstCaseReportFitsTheSizeLimit(t *testing.T) {
	registry := DefaultRegistry()
	document := worstCaseReport(t, registry)
	body, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	if err := registry.Validate(decoded); err != nil {
		t.Fatalf("worst-case report is invalid: %v", err)
	}
	t.Logf("worst-case report: %d bytes (limit %d)", len(body), registry.Limits.MaxReportBytes)
	if len(body) > registry.Limits.MaxReportBytes {
		t.Fatalf("worst-case report is %d bytes, above the %d byte limit", len(body), registry.Limits.MaxReportBytes)
	}
}

func TestReportBuilderRefusesUnregisteredMetrics(t *testing.T) {
	registry := DefaultRegistry()
	report := newReport(registry, 1, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB",
		Window{Start: time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC), End: time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)},
		[]string{CategoryInstallation})
	report.set("installation.server.hostname", "school")
	if _, err := report.Encode(); err == nil {
		t.Fatal("unregistered metric was encoded")
	}
}

func TestReportBuilderDropsDisabledCategoriesAndNewerPolicyFields(t *testing.T) {
	registry := DefaultRegistry()
	report := newReport(registry, 1, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB",
		Window{Start: time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC), End: time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)},
		[]string{CategoryInstallation})
	report.set("installation.screens.registered", int64(3))
	report.set("features.content.layouts", int64(9))
	report.set("reliability.coverage.screens", int64(3))
	body, err := report.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(body), "features") || strings.Contains(string(body), "reliability") {
		t.Fatalf("disabled categories leaked: %s", body)
	}
	// A metric from a later policy is held back until that policy is accepted.
	newer := *registry
	newer.byID = map[string]*Metric{}
	for id, metric := range registry.byID {
		copyMetric := *metric
		newer.byID[id] = &copyMetric
	}
	newer.byID["installation.screens.groups"].Introduced.Policy = 2
	newer.Policy = 2
	held := newReport(&newer, 1, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB",
		Window{Start: time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC), End: time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)},
		[]string{CategoryInstallation})
	held.set("installation.screens.groups", int64(2))
	if _, ok := held.Document()["installation"]; ok {
		t.Fatal("a field from an unaccepted policy was added")
	}
}

func TestBoundRowsMergesOverflowIntoOther(t *testing.T) {
	var rows []row
	for i := 0; i < 30; i++ {
		rows = append(rows, row{dimensions: []string{"edge", "0.1." + string(rune('a'+i))}, values: map[string]any{"screens": int64(i + 1)}})
	}
	bounded := boundRows(rows, 5, weightOf("screens"), mergeValues)
	if len(bounded) != 5 {
		t.Fatalf("rows = %d", len(bounded))
	}
	var total int64
	var other bool
	for _, item := range bounded {
		total += item.values["screens"].(int64)
		if item.dimensions[1] == OtherValue {
			other = true
		}
	}
	if total != 465 || !other {
		t.Fatalf("total %d other %v: overflow must be merged, not dropped", total, other)
	}
}

func TestCategoryRules(t *testing.T) {
	valid := []Categories{
		{Installation: true},
		{Installation: true, Reliability: true},
		{Installation: true, Features: true},
		{Installation: true, Reliability: true, Features: true},
		{},
	}
	for _, choice := range valid {
		if err := choice.Validate(); err != nil {
			t.Errorf("%+v rejected", choice)
		}
	}
	for _, choice := range []Categories{{Reliability: true}, {Features: true}, {Reliability: true, Features: true}} {
		if err := choice.Validate(); err == nil {
			t.Errorf("%+v accepted without installation statistics", choice)
		}
	}
	if got := (Categories{Reliability: true}).list(); len(got) != 0 {
		t.Errorf("a dependent category was listed without its parent: %v", got)
	}
}

func TestScheduleAndWindows(t *testing.T) {
	now := time.Date(2026, 11, 30, 10, 0, 0, 0, time.UTC)
	next := nextReport(now, 90, 24, nil, nil)
	if want := time.Date(2026, 12, 1, 1, 30, 0, 0, time.UTC); !next.Equal(want) {
		t.Fatalf("next = %v, want %v", next, want)
	}
	if next := nextReport(now, 11*60, 24, nil, nil); !next.Equal(time.Date(2026, 11, 30, 11, 0, 0, 0, time.UTC)) {
		t.Fatalf("same-day offset = %v", next)
	}
	last := time.Date(2026, 11, 30, 1, 30, 0, 0, time.UTC)
	if next := nextReport(now, 90, 72, &last, nil); !next.Equal(time.Date(2026, 12, 3, 1, 30, 0, 0, time.UTC)) {
		t.Fatalf("72h interval = %v", next)
	}
	window, ok := reportWindow(now, nil)
	if !ok || !window.Start.Equal(time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)) || !window.End.Equal(time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("first window = %+v", window)
	}
	lastEnd := time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)
	if _, ok := reportWindow(now, &lastEnd); ok {
		t.Fatal("the same window was offered twice")
	}
	old := time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	window, _ = reportWindow(now, &old)
	if window.End.Sub(window.Start) != MaxWindow {
		t.Fatalf("an offline gap must not build a backlog: %v", window.End.Sub(window.Start))
	}
	// Windows that follow each other never overlap.
	first, _ := reportWindow(now, nil)
	second, _ := reportWindow(now.Add(24*time.Hour), &first.End)
	if second.Start.Before(first.End) {
		t.Fatal("windows overlap")
	}
	enabled := time.Date(2026, 11, 29, 14, 2, 0, 0, time.UTC)
	if got := categoryStart(window, &enabled); !got.Equal(time.Date(2026, 11, 29, 14, 5, 0, 0, time.UTC)) {
		t.Fatalf("category start = %v; counters must start after consent", got)
	}
	if got := categoryStart(window, nil); !got.Equal(window.End) {
		t.Fatal("a disabled category must have an empty window")
	}
}

func TestBackoffIsBoundedAndJittered(t *testing.T) {
	maximum := func(limit time.Duration) time.Duration { return limit }
	previous := time.Duration(0)
	for failures := 0; failures < 30; failures++ {
		delay := backoff(failures, maximum)
		if delay < time.Minute || delay > backoffCap || delay < previous {
			t.Fatalf("failures %d: delay %v", failures, delay)
		}
		previous = delay
	}
	if backoff(0, func(time.Duration) time.Duration { return 0 }) < time.Minute {
		t.Fatal("no tight retry loop")
	}
	if clampRetryAfter(time.Second) != time.Minute || clampRetryAfter(365*24*time.Hour) != retryAfterCap {
		t.Fatal("Retry-After is not clamped")
	}
	if parseRetryAfter("120", time.Now()) != 2*time.Minute {
		t.Fatal("Retry-After seconds")
	}
	when := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	if parseRetryAfter(when.Add(time.Hour).Format(http.TimeFormat), when) != time.Hour {
		t.Fatal("Retry-After date")
	}
}

func TestSignatureVerifiesWithStandardEd25519(t *testing.T) {
	identity, err := newIdentity()
	if err != nil {
		t.Fatal(err)
	}
	body := []byte(`{"a":1}`)
	request, _ := http.NewRequest(http.MethodPost, "https://mosaic.example/v1/reports", bytes.NewReader(body))
	now := time.Unix(1_800_000_000, 0)
	if err := identity.sign(request, body, now); err != nil {
		t.Fatal(err)
	}
	key, _ := base64.RawURLEncoding.DecodeString(request.Header.Get(HeaderKey))
	signature, _ := base64.RawURLEncoding.DecodeString(request.Header.Get(HeaderSignature))
	if !ed25519.Verify(key, signingMessage("POST", "/v1/reports", now.Unix(), body), signature) {
		t.Fatal("signature does not verify")
	}
	if ed25519.Verify(key, signingMessage("POST", "/v1/delete", now.Unix(), body), signature) {
		t.Fatal("signature verifies for another path")
	}
	if ed25519.Verify(key, signingMessage("POST", "/v1/reports", now.Unix(), []byte(`{"a":2}`)), signature) {
		t.Fatal("signature verifies for another body")
	}
	second, _ := newIdentity()
	if second.InstallationID == identity.InstallationID || bytes.Equal(second.Seed, identity.Seed) {
		t.Fatal("identities are not random")
	}
}

func TestEndpointValidation(t *testing.T) {
	if got, _ := validateEndpoint("https://attacker.example", true); got != ProductionEndpoint {
		t.Fatal("a release build accepted an endpoint override")
	}
	for _, accepted := range []string{"https://mosaic-staging.example", "http://127.0.0.1:8787", "http://localhost:8787"} {
		if _, err := validateEndpoint(accepted, false); err != nil {
			t.Errorf("%s rejected: %v", accepted, err)
		}
	}
	for _, rejected := range []string{"http://mosaic.example", "ftp://x", "https://user:pw@x.example", "https://x.example/path", "https://x.example?q=1"} {
		if _, err := validateEndpoint(rejected, false); err == nil {
			t.Errorf("%s accepted", rejected)
		}
	}
}

func TestHostFactsAreMappedToVocabularies(t *testing.T) {
	files := map[string]string{
		"/etc/os-release": "NAME=\"Ubuntu\"\nID=ubuntu\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"my-secret-host\"\n",
		"/proc/meminfo":   "MemTotal:        8058812 kB\nMemFree: 1 kB\n",
	}
	reader := hostReader{
		readFile: func(path string) ([]byte, error) {
			if value, ok := files[path]; ok {
				return []byte(value), nil
			}
			return nil, os.ErrNotExist
		},
		exists: func(path string) bool { return path == "/.dockerenv" },
		goos:   "linux", goarch: "arm64", cpus: 6,
	}
	facts := reader.facts()
	if facts.Distribution != "ubuntu" || facts.DistributionMajor != 24 || facts.InstallMethod != "container" ||
		facts.Architecture != "arm64" || cpuBucket(facts.CPUs) != "5-8" || memoryBucket(facts.MemoryBytes) != "4-8" {
		t.Fatalf("facts = %+v", facts)
	}
	files["/etc/os-release"] = "ID=my-company-linux\nVERSION_ID=7\n"
	if facts := reader.facts(); facts.Distribution != OtherValue || facts.DistributionMajor != -1 {
		t.Fatalf("an unknown distribution must be other without a version: %+v", facts)
	}
}

func TestPlayerFamilyClassification(t *testing.T) {
	cases := map[[2]string]string{
		{"edge", "linux"}:           "edge",
		{"", "linux"}:               "electron-linux",
		{"", "fire-tv"}:             "android",
		{"", "android-tv"}:          "android",
		{"", "browser"}:             "browser",
		{"", "windows"}:             "windows",
		{"", "macos"}:               "unknown",
		{"something-new", "linux"}:  "electron-linux",
		{"", "my custom platform"}:  "unknown",
		{"windows", "windows"}:      "windows",
		{"electron-linux", "linux"}: "electron-linux",
	}
	for input, want := range cases {
		if got := playerFamily(input[0], input[1]); got != want {
			t.Errorf("playerFamily(%q, %q) = %q, want %q", input[0], input[1], got, want)
		}
	}
}

func TestPlaybackOverflowDeduplicatesScreensAndPreservesFamilies(t *testing.T) {
	var rows []row
	screens := map[string]map[string]bool{}
	for _, family := range []string{"edge", "android"} {
		for _, version := range []string{"1.5.0", "1.6.0", OtherValue} {
			rows = append(rows, row{dimensions: []string{family, version}, values: map[string]any{"observed": int64(60)}})
			screens[family+"\x00"+version] = map[string]bool{family + "-screen": true}
		}
	}
	bounded := boundPlaybackRows(rows, screens, 4)
	var total int64
	families := map[string]bool{}
	for _, item := range bounded {
		total += item.values["observed"].(int64)
		families[item.dimensions[0]] = true
		if item.values["screens"] != int64(1) {
			t.Fatalf("screen counted twice after folding: %+v", item)
		}
	}
	if len(bounded) > 4 || total != 360 || len(families) != 2 {
		t.Fatalf("overflow dropped observations: %+v", bounded)
	}
}

func TestDiagnosticOverflowPreservesEventsAndFamilies(t *testing.T) {
	var rows []row
	for _, family := range []string{"edge", "android"} {
		for _, version := range []string{"1.5.0", "1.6.0", "1.7.0", OtherValue} {
			item := row{dimensions: []string{family, version}, values: map[string]any{}}
			addCount(item.values, "events", "renderer.process_failed", 1)
			addCount(item.values, "failureCodes", "renderer_failure", 1)
			rows = append(rows, item)
		}
	}
	bounded := boundDiagnosticRows(rows, 6)
	var total int64
	families := map[string]bool{}
	for _, item := range bounded {
		families[item.dimensions[0]] = true
		count := item.values["events"].(map[string]any)["renderer.process_failed"].(int64)
		if item.values["failureCodes"].(map[string]any)["renderer_failure"] != count {
			t.Fatal("failure-code breakdown drifted")
		}
		total += count
	}
	if len(bounded) > 6 || len(families) != 2 || total != 8 {
		t.Fatalf("diagnostic overflow: %+v", bounded)
	}
}
