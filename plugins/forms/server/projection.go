package server

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// RebuildProjection recomputes the cached typed-dataset payload for a form (one dataset per
// saved view, then the results of each choice question) and invalidates affected manifests. Only records that are both in a view's
// included states and output-eligible reach the payload, so unapproved records and their
// attachments never enter a manifest. Time-window filtering is applied at projection time and the
// refresh state is rescheduled to the next boundary so signage updates without a Player round trip
// and stays correct offline.
func (s *Service) RebuildProjection(ctx context.Context, formID uuid.UUID) error {
	timezone, err := s.host.Organization.Timezone(ctx)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	// Rebuilds of one form take turns. Otherwise a rebuild that read before another response arrived
	// could write last and leave that response out.
	if err := s.syncConfiguration(ctx, tx, formID, nil); err != nil {
		return err
	}
	views, err := s.listViews(ctx, tx, formID)
	if err != nil {
		return err
	}
	schema, specs, err := s.publishedOutput(ctx, tx, formID)
	if err != nil {
		return err
	}

	// One time for every filter and for the next wake, taken after the lock. now() is when the
	// transaction began, so a date that passed during the wait would count as neither.
	var now time.Time
	if err := tx.QueryRow(ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return err
	}
	var nextBoundary *time.Time
	noteBoundary := func(candidate *time.Time) {
		if candidate == nil || !candidate.After(now) {
			return
		}
		if nextBoundary == nil || candidate.Before(*nextBoundary) {
			value := *candidate
			nextBoundary = &value
		}
	}

	payload := plugin.TypedDatasetPayload{Datasets: []plugin.TypedDataset{}}
	for _, view := range views {
		dataset, err := s.projectView(ctx, tx, formID, view, specs, now, timezone, noteBoundary)
		if err != nil {
			return err
		}
		payload.Datasets = append(payload.Datasets, dataset)
	}
	// Results come after the views, because a Widget that names no dataset reads the first one.
	results, err := s.projectResults(ctx, tx, formID, schema, len(views), now)
	if err != nil {
		return err
	}
	payload.Datasets = append(payload.Datasets, results...)

	// Schedule a wake at the next start or end among eligible records, so the worker can expire
	// them and results count them on time even when no view includes them.
	var nextStart, nextExpiry *time.Time
	var ready int
	if err := tx.QueryRow(ctx, `SELECT min(display_at) FILTER (WHERE display_at>$2), min(expires_at) FILTER (WHERE expires_at>$2),
			count(*) FILTER (WHERE (display_at IS NULL OR display_at<=$2) AND (expires_at IS NULL OR expires_at>$2))
		FROM form_records WHERE data_source_id=$1 AND deleted_at IS NULL AND eligible`, formID, now).Scan(&nextStart, &nextExpiry, &ready); err != nil {
		return err
	}
	noteBoundary(nextStart)
	noteBoundary(nextExpiry)

	if err := s.host.DataSources.WriteProjectionInTx(ctx, tx, formID, plugin.ProjectionWrite{
		Payload:     payload,
		ItemCount:   ready,
		NextRefresh: nextBoundary,
	}); err != nil {
		return err
	}
	// Invalidate through the normal Data Source revision path inside the
	// same transaction; the notification runs after commit.
	afterCommit, err := s.host.DataSources.InvalidateDataSourceInTx(ctx, tx, formID, "form.projected")
	if err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	afterCommit()
	return nil
}

// publishedOutput returns a form's published questions and its output fields in form order. A form
// without a published revision has neither.
func (s *Service) publishedOutput(ctx context.Context, q rowQuerier, formID uuid.UUID) (FormSchema, []FormFieldSpec, error) {
	revision, err := s.loadPublishedRevision(ctx, q, formID)
	if errors.Is(err, ErrNotFound) {
		return FormSchema{}, nil, nil
	}
	if err != nil {
		return FormSchema{}, nil, err
	}
	return revision.Schema, outputFieldSpecs(revision.Schema), nil
}

// viewOutputKeys resolves the fields a view's dataset carries. A selected field that the form has not
// published yet is left out. An automatic view takes the form's
// own fields first, then the synthetic record fields, up to the most one dataset can carry.
func viewOutputKeys(view View, specs []FormFieldSpec) []string {
	available := specKeys(specs)
	if len(view.OutputFields) == 0 {
		return available[:min(len(available), maxViewOutputFields)]
	}
	keys := make([]string, 0, len(view.OutputFields))
	for _, key := range view.OutputFields {
		if slices.Contains(available, key) {
			keys = append(keys, key)
		}
	}
	return keys
}

// projectView builds one typed dataset for a saved view. noteBoundary is called with every future
// display/expiry timestamp among candidate records so the caller can schedule the next rebuild.
func (s *Service) projectView(ctx context.Context, q rowQuerier, formID uuid.UUID, view View, specs []FormFieldSpec, now time.Time, timezone *time.Location, noteBoundary func(*time.Time)) (plugin.TypedDataset, error) {
	dataset := plugin.TypedDataset{ID: view.Key, Label: view.Name, Kind: "records", Records: []plugin.TypedRecord{}, Fields: []plugin.DataSourceField{}}
	outputFields := viewOutputKeys(view, specs)
	byKey := make(map[string]FormFieldSpec, len(specs))
	for _, spec := range specs {
		byKey[spec.Key] = spec
	}
	for _, key := range outputFields {
		dataset.Fields = append(dataset.Fields, byKey[key].dataSourceField())
	}

	// Candidate records: in the view's included states AND output-eligible. This is the safety
	// invariant — no unapproved record can ever reach the payload.
	rows, err := q.Query(ctx, `SELECT id,state_key,values,display_title,priority,display_at,expires_at,created_at
		FROM form_records
		WHERE data_source_id=$1 AND deleted_at IS NULL AND eligible AND state_key = ANY($2)
		ORDER BY priority DESC,created_at DESC`, formID, includedStates(view))
	if err != nil {
		return plugin.TypedDataset{}, err
	}
	defer rows.Close()

	type candidate struct {
		id          uuid.UUID
		state       string
		values      map[string]any
		displayText string
		priority    int
		displayAt   *time.Time
		expiresAt   *time.Time
		createdAt   time.Time
	}
	candidates := []candidate{}
	for rows.Next() {
		var c candidate
		var valuesRaw []byte
		if err := rows.Scan(&c.id, &c.state, &valuesRaw, &c.displayText, &c.priority, &c.displayAt, &c.expiresAt, &c.createdAt); err != nil {
			return plugin.TypedDataset{}, err
		}
		c.values = map[string]any{}
		if len(valuesRaw) > 0 {
			_ = json.Unmarshal(valuesRaw, &c.values)
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		return plugin.TypedDataset{}, err
	}

	resolve := func(c candidate, field string) any {
		switch field {
		case "state":
			return c.state
		case "displayTitle":
			return c.displayText
		case "priority":
			return c.priority
		case "submittedAt":
			return c.createdAt.Format(time.RFC3339)
		case "displayAt":
			if c.displayAt != nil {
				return c.displayAt.Format(time.RFC3339)
			}
			return nil
		case "expiresAt":
			if c.expiresAt != nil {
				return c.expiresAt.Format(time.RFC3339)
			}
			return nil
		default:
			return c.values[field]
		}
	}
	// A date without a time begins at midnight in the organization's time zone. A response whose end
	// is a date shows through that day, so its end is the midnight after it.
	resolveTime := func(c candidate, field string, end bool) *time.Time {
		switch field {
		case "displayAt":
			return c.displayAt
		case "expiresAt":
			return c.expiresAt
		default:
			if text, ok := c.values[field].(string); ok {
				if parsed, err := time.Parse(time.RFC3339, text); err == nil {
					return &parsed
				}
				if parsed, err := time.ParseInLocation("2006-01-02", text, timezone); err == nil {
					if end {
						parsed = parsed.AddDate(0, 0, 1)
					}
					return &parsed
				}
			}
			return nil
		}
	}

	filtered := candidates[:0]
	for _, c := range candidates {
		// A response shows only between its own dates, whatever the view filters. The worker moves
		// an overdue response to the expired state, but a workflow may not have that state. A view
		// that includes the expired state shows what already ended on purpose.
		noteBoundary(c.displayAt)
		noteBoundary(c.expiresAt)
		if c.displayAt != nil && c.displayAt.After(now) {
			continue
		}
		if c.expiresAt != nil && !c.expiresAt.After(now) && c.state != expiredStateKey {
			continue
		}
		// Record every future window boundary so the worker can reschedule a rebuild.
		if view.TimeFilter.Enabled {
			if view.TimeFilter.StartBeforeNow && view.TimeFilter.StartField != "" {
				noteBoundary(resolveTime(c, view.TimeFilter.StartField, false))
			}
			if view.TimeFilter.EndAfterNow && view.TimeFilter.EndField != "" {
				noteBoundary(resolveTime(c, view.TimeFilter.EndField, true))
			}
		}
		if !passesFieldFilters(resolve, c, view.FieldFilters) {
			continue
		}
		if !passesTimeFilter(c, view.TimeFilter, resolveTime, now) {
			continue
		}
		filtered = append(filtered, c)
	}

	sortCandidates(filtered, view.Sort, resolve)
	if view.RecordLimit > 0 && len(filtered) > view.RecordLimit {
		filtered = filtered[:view.RecordLimit]
	}

	for _, c := range filtered {
		values := map[string]string{}
		for _, key := range outputFields {
			values[key] = stringifyValue(resolve(c, key))
		}
		dataset.Records = append(dataset.Records, plugin.TypedRecord{ID: c.id.String(), Values: values})
	}
	return dataset, nil
}

func includedStates(view View) []string {
	if len(view.IncludedStates) == 0 {
		// A view with no explicit states still only ever shows eligible records; scope to the
		// canonical approved state so an empty configuration does not accidentally show nothing.
		return []string{"approved"}
	}
	return view.IncludedStates
}

// passesFieldFilters applies the bounded operator set over a record's resolved values.
func passesFieldFilters[T any](resolve func(T, string) any, c T, filters []FieldFilter) bool {
	for _, filter := range filters {
		actual := stringifyValue(resolve(c, filter.Field))
		switch filter.Operator {
		case "equals":
			if actual != filter.Value {
				return false
			}
		case "not_equals":
			if actual == filter.Value {
				return false
			}
		case "contains":
			if !strings.Contains(strings.ToLower(actual), strings.ToLower(filter.Value)) {
				return false
			}
		case "empty":
			if strings.TrimSpace(actual) != "" {
				return false
			}
		case "not_empty":
			if strings.TrimSpace(actual) == "" {
				return false
			}
		case "greater_than":
			if !numericCompare(actual, filter.Value, true) {
				return false
			}
		case "less_than":
			if !numericCompare(actual, filter.Value, false) {
				return false
			}
		}
	}
	return true
}

func numericCompare(actual, expected string, greater bool) bool {
	a, err1 := strconv.ParseFloat(strings.TrimSpace(actual), 64)
	b, err2 := strconv.ParseFloat(strings.TrimSpace(expected), 64)
	if err1 != nil || err2 != nil {
		return false
	}
	if greater {
		return a > b
	}
	return a < b
}

func passesTimeFilter[T any](c T, filter TimeFilter, resolveTime func(T, string, bool) *time.Time, now time.Time) bool {
	if !filter.Enabled {
		return true
	}
	if filter.StartBeforeNow && filter.StartField != "" {
		start := resolveTime(c, filter.StartField, false)
		if start != nil && start.After(now) {
			return false
		}
	}
	if filter.EndAfterNow && filter.EndField != "" {
		end := resolveTime(c, filter.EndField, true)
		if end != nil && !end.After(now) {
			return false
		}
	}
	return true
}

func sortCandidates[T any](items []T, rules []SortRule, resolve func(T, string) any) {
	if len(rules) == 0 {
		return
	}
	sort.SliceStable(items, func(i, j int) bool {
		for _, rule := range rules {
			a := stringifyValue(resolve(items[i], rule.Field))
			b := stringifyValue(resolve(items[j], rule.Field))
			if a == b {
				continue
			}
			less := a < b
			if af, err1 := strconv.ParseFloat(a, 64); err1 == nil {
				if bf, err2 := strconv.ParseFloat(b, 64); err2 == nil {
					less = af < bf
				}
			}
			// Two answers can name the same day with different UTC offsets.
			if at, err1 := time.Parse(time.RFC3339, a); err1 == nil {
				if bt, err2 := time.Parse(time.RFC3339, b); err2 == nil {
					if at.Equal(bt) {
						continue
					}
					less = at.Before(bt)
				}
			}
			if rule.Direction == "desc" {
				return !less
			}
			return less
		}
		return false
	})
}
