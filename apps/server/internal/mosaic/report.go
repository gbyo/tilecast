package mosaic

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

// OtherValue groups everything a registry vocabulary or version pattern does
// not name. A private or unrecognized value is never sent as itself.
const OtherValue = "other"

// MaxWindow bounds one reliability window. Older observations are dropped,
// not queued: Mosaic keeps no offline backlog.
const MaxWindow = 7 * 24 * time.Hour

// Category names.
const (
	CategoryInstallation = "installation"
	CategoryReliability  = "reliability"
	CategoryFeatures     = "features"
)

// Window is a fixed UTC observation window.
type Window struct {
	Start time.Time
	End   time.Time
}

func parseWindowTime(value string) (time.Time, error) {
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return time.Time{}, err
	}
	if parsed.Location() != time.UTC || !strings.HasSuffix(value, "Z") || parsed.Second() != 0 || parsed.Nanosecond() != 0 {
		return time.Time{}, fmt.Errorf("window times are whole UTC minutes")
	}
	return parsed, nil
}

func formatWindowTime(value time.Time) string {
	return value.UTC().Truncate(time.Minute).Format(time.RFC3339)
}

// Report is an outgoing report under construction. Fields can only be set by
// registered metric ID, so the builder cannot add an unregistered field.
type Report struct {
	registry   *Registry
	policy     int
	header     map[string]any
	sections   map[string]map[string]any
	categories []string
	err        error
}

func newReport(registry *Registry, policy int, installationID, reportID string, window Window, categories []string) *Report {
	return &Report{
		registry: registry,
		policy:   policy,
		header: map[string]any{
			"schema":         registry.Schema,
			"policy":         policy,
			"installationId": installationID,
			"reportId":       reportID,
			"window": map[string]any{
				"start": formatWindowTime(window.Start),
				"end":   formatWindowTime(window.End),
			},
		},
		sections:   map[string]map[string]any{},
		categories: categories,
	}
}

func (r *Report) enabled(category string) bool {
	for _, name := range r.categories {
		if name == category {
			return true
		}
	}
	return false
}

// set stores a value at a metric's path. Unknown metrics, metrics of a
// category that is not enabled, and metrics introduced after the accepted
// policy version are refused; the first refusal is kept as the report error.
func (r *Report) set(id string, value any) {
	metric, ok := r.registry.Metric(id)
	if !ok {
		r.fail(fmt.Errorf("metric %s is not registered", id))
		return
	}
	if !r.enabled(metric.Category) || metric.Introduced.Policy > r.policy {
		return
	}
	parts := strings.Split(id, ".")
	section := r.sections[parts[0]]
	if section == nil {
		section = map[string]any{}
		r.sections[parts[0]] = section
	}
	current := section
	for _, part := range parts[1 : len(parts)-1] {
		next, _ := current[part].(map[string]any)
		if next == nil {
			next = map[string]any{}
			current[part] = next
		}
		current = next
	}
	current[parts[len(parts)-1]] = value
}

func (r *Report) fail(err error) {
	if r.err == nil {
		r.err = err
	}
}

// Document returns the report as a decoded JSON tree.
func (r *Report) Document() map[string]any {
	document := map[string]any{}
	for key, value := range r.header {
		document[key] = value
	}
	categories := make([]any, 0, len(r.categories))
	for _, category := range r.categories {
		categories = append(categories, category)
	}
	document["categories"] = categories
	for name, section := range r.sections {
		document[name] = section
	}
	return document
}

// Encode validates the report against the registry through a JSON round trip,
// which is exactly what the collector receives, and enforces the size limit.
func (r *Report) Encode() ([]byte, error) {
	if r.err != nil {
		return nil, r.err
	}
	body, err := json.Marshal(r.Document())
	if err != nil {
		return nil, err
	}
	if len(body) > r.registry.Limits.MaxReportBytes {
		return nil, fmt.Errorf("report is %d bytes, above the %d byte limit", len(body), r.registry.Limits.MaxReportBytes)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, err
	}
	if err := r.registry.Validate(decoded); err != nil {
		return nil, err
	}
	return body, nil
}

// counts builds a bounded counts object. Keys outside the allowlist are
// folded into "other" when the vocabulary has it, and dropped otherwise.
// Zero counts are kept only when keepZero is set, because a missing key means
// "not observed", not zero.
type counts map[string]int64

func (c counts) add(allowed []string, key string, value int64) {
	if !contains(allowed, key) {
		if !contains(allowed, OtherValue) {
			return
		}
		key = OtherValue
	}
	c[key] += value
}

func (c counts) document() map[string]any {
	out := make(map[string]any, len(c))
	for key, value := range c {
		out[key] = value
	}
	return out
}

// row is one entry of a rows metric.
type row struct {
	dimensions []string
	values     map[string]any
}

// boundRows merges rows past the registry limit into the row whose last
// dimension is "other", keeping the largest rows by weight. Merging uses the
// given function so sums stay sums and histograms stay mergeable.
func boundRows(rows []row, maxRows int, weight func(row) int64, merge func(into, from map[string]any)) []row {
	if len(rows) <= maxRows {
		sortRows(rows)
		return rows
	}
	sort.SliceStable(rows, func(i, j int) bool { return weight(rows[i]) > weight(rows[j]) })
	kept := append([]row(nil), rows[:maxRows-1]...)
	overflow := map[string]*row{}
	order := []string{}
	for _, item := range rows[maxRows-1:] {
		dimensions := append([]string(nil), item.dimensions...)
		dimensions[len(dimensions)-1] = OtherValue
		key := strings.Join(dimensions, "\x00")
		target := overflow[key]
		if target == nil {
			target = &row{dimensions: dimensions, values: map[string]any{}}
			overflow[key] = target
			order = append(order, key)
		}
		merge(target.values, item.values)
	}
	// Overflow rows can collide with kept rows that already say "other"; fold
	// them in so dimension tuples stay unique.
	for _, key := range order {
		item := overflow[key]
		merged := false
		for i := range kept {
			if strings.Join(kept[i].dimensions, "\x00") == key {
				merge(kept[i].values, item.values)
				merged = true
				break
			}
		}
		if !merged {
			kept = append(kept, *item)
		}
	}
	// Folding can still leave more rows than allowed when several families
	// overflow. Drop the lightest; their data is lost rather than misattributed.
	if len(kept) > maxRows {
		sort.SliceStable(kept, func(i, j int) bool { return weight(kept[i]) > weight(kept[j]) })
		kept = kept[:maxRows]
	}
	sortRows(kept)
	return kept
}

func sortRows(rows []row) {
	sort.SliceStable(rows, func(i, j int) bool {
		return strings.Join(rows[i].dimensions, "\x00") < strings.Join(rows[j].dimensions, "\x00")
	})
}

func rowsDocument(names []string, rows []row) []any {
	out := make([]any, 0, len(rows))
	for _, item := range rows {
		document := map[string]any{}
		for i, name := range names {
			document[name] = item.dimensions[i]
		}
		for key, value := range item.values {
			document[key] = value
		}
		out = append(out, document)
	}
	return out
}

// mergeValues adds integers, histograms and counts objects field by field.
func mergeValues(into, from map[string]any) {
	for key, value := range from {
		switch typed := value.(type) {
		case int64:
			current, _ := into[key].(int64)
			into[key] = current + typed
		case []int64:
			current, _ := into[key].([]int64)
			if current == nil {
				current = make([]int64, len(typed))
			}
			for i := range typed {
				if i < len(current) {
					current[i] += typed[i]
				}
			}
			into[key] = current
		case map[string]any:
			current, _ := into[key].(map[string]any)
			if current == nil {
				current = map[string]any{}
			}
			for name, raw := range typed {
				addition, _ := raw.(int64)
				existing, _ := current[name].(int64)
				current[name] = existing + addition
			}
			into[key] = current
		}
	}
}
