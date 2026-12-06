package mosaic

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
)

// metrics.json is a byte-for-byte copy of apps/mosaic/contract/metrics.json,
// the registry the collector validates against. TestRegistryMatchesContract
// fails when the copies drift.
//
//go:embed metrics.json
var registryJSON []byte

// Registry is the Mosaic metric registry: the outbound allowlist. A field
// that the registry does not describe cannot be added to a report.
type Registry struct {
	RegistryVersion int                 `json:"registryVersion"`
	Schema          int                 `json:"schema"`
	Policy          int                 `json:"policy"`
	Limits          RegistryLimits      `json:"limits"`
	Patterns        map[string]string   `json:"patterns"`
	Categories      []RegistryCategory  `json:"categories"`
	Vocabularies    map[string][]string `json:"vocabularies"`
	Metrics         []Metric            `json:"metrics"`

	byID     map[string]*Metric
	patterns map[string]*regexp.Regexp
	tree     *node
}

type RegistryLimits struct {
	MaxReportBytes    int `json:"maxReportBytes"`
	TargetReportBytes int `json:"targetReportBytes"`
}

type RegistryCategory struct {
	ID          string `json:"id"`
	Required    bool   `json:"required"`
	Requires    string `json:"requires"`
	Description string `json:"description"`
}

// Metric is one registered field. Type selects which of the bound fields
// apply.
type Metric struct {
	ID         string          `json:"id"`
	Category   string          `json:"category"`
	Type       string          `json:"type"`
	Vocabulary string          `json:"vocabulary,omitempty"`
	Keys       json.RawMessage `json:"keys,omitempty"`
	Min        *float64        `json:"min,omitempty"`
	Max        *float64        `json:"max,omitempty"`
	Bounds     []float64       `json:"bounds,omitempty"`
	MaxRows    int             `json:"maxRows,omitempty"`
	// DropOverflow marks rows whose dimensions have no "other" value: rows
	// past the limit are dropped rather than merged.
	DropOverflow bool    `json:"dropOverflow,omitempty"`
	Dimensions   []Field `json:"dimensions,omitempty"`
	Measures     []Field `json:"measures,omitempty"`
	Description  string  `json:"description"`
	Purpose      string  `json:"purpose"`
	Source       string  `json:"source"`
	Unit         string  `json:"unit"`
	Aggregation  string  `json:"aggregation"`
	Availability string  `json:"availability"`
	Retention    string  `json:"retention"`
	Public       bool    `json:"public"`
	Introduced   struct {
		Schema int `json:"schema"`
		Policy int `json:"policy"`
	} `json:"introduced"`

	keys []string
}

// Field is a row dimension or measure.
type Field struct {
	Name       string          `json:"name"`
	Type       string          `json:"type"`
	Vocabulary string          `json:"vocabulary,omitempty"`
	Keys       json.RawMessage `json:"keys,omitempty"`
	AllowOther bool            `json:"allowOther,omitempty"`
	// NamedVersionPolicy requires additional consent before a version
	// dimension can carry anything other than the unversioned bucket.
	NamedVersionPolicy int       `json:"namedVersionPolicy,omitempty"`
	Min                *float64  `json:"min,omitempty"`
	Max                *float64  `json:"max,omitempty"`
	Bounds             []float64 `json:"bounds,omitempty"`

	keys []string
}

type node struct {
	children map[string]*node
	metric   *Metric
}

var defaultRegistry = mustLoadRegistry(registryJSON)

// DefaultRegistry returns the embedded registry.
func DefaultRegistry() *Registry { return defaultRegistry }

func mustLoadRegistry(raw []byte) *Registry {
	registry, err := LoadRegistry(raw)
	if err != nil {
		panic(fmt.Sprintf("mosaic registry is invalid: %v", err))
	}
	return registry
}

// LoadRegistry parses and checks a registry document.
func LoadRegistry(raw []byte) (*Registry, error) {
	var registry Registry
	if err := json.Unmarshal(raw, &registry); err != nil {
		return nil, err
	}
	registry.byID = map[string]*Metric{}
	registry.patterns = map[string]*regexp.Regexp{}
	for name, pattern := range registry.Patterns {
		compiled, err := regexp.Compile(pattern)
		if err != nil {
			return nil, fmt.Errorf("pattern %s: %w", name, err)
		}
		registry.patterns[name] = compiled
	}
	for _, required := range []string{"id", "version", "packageId"} {
		if registry.patterns[required] == nil {
			return nil, fmt.Errorf("pattern %s is missing", required)
		}
	}
	categories := map[string]bool{}
	for _, category := range registry.Categories {
		categories[category.ID] = true
	}
	registry.tree = &node{children: map[string]*node{}}
	for index := range registry.Metrics {
		metric := &registry.Metrics[index]
		if _, exists := registry.byID[metric.ID]; exists {
			return nil, fmt.Errorf("metric %s is registered twice", metric.ID)
		}
		if !categories[metric.Category] || !strings.HasPrefix(metric.ID, metric.Category+".") {
			return nil, fmt.Errorf("metric %s does not belong to a registered category", metric.ID)
		}
		if metric.Description == "" || metric.Purpose == "" || metric.Source == "" || metric.Unit == "" || metric.Aggregation == "" || metric.Availability == "" {
			return nil, fmt.Errorf("metric %s is not fully documented", metric.ID)
		}
		if metric.Retention != "snapshot" && metric.Retention != "window" {
			return nil, fmt.Errorf("metric %s has unknown retention %q", metric.ID, metric.Retention)
		}
		if metric.Introduced.Schema < 1 || metric.Introduced.Schema > registry.Schema || metric.Introduced.Policy < 1 || metric.Introduced.Policy > registry.Policy {
			return nil, fmt.Errorf("metric %s has an invalid introduction version", metric.ID)
		}
		if err := registry.prepareMetric(metric); err != nil {
			return nil, fmt.Errorf("metric %s: %w", metric.ID, err)
		}
		registry.byID[metric.ID] = metric
		current := registry.tree
		parts := strings.Split(metric.ID, ".")
		for i, part := range parts {
			if current.metric != nil {
				return nil, fmt.Errorf("metric %s is nested under another metric", metric.ID)
			}
			child := current.children[part]
			if child == nil {
				child = &node{children: map[string]*node{}}
				current.children[part] = child
			}
			current = child
			if i == len(parts)-1 {
				if len(current.children) > 0 {
					return nil, fmt.Errorf("metric %s has nested metrics", metric.ID)
				}
				current.metric = metric
			}
		}
	}
	return &registry, nil
}

func (r *Registry) resolveKeys(vocabulary string, keys json.RawMessage) ([]string, error) {
	if vocabulary != "" {
		values, ok := r.Vocabularies[vocabulary]
		if !ok {
			return nil, fmt.Errorf("vocabulary %s is not registered", vocabulary)
		}
		return values, nil
	}
	if len(keys) == 0 {
		return nil, nil
	}
	var name string
	if json.Unmarshal(keys, &name) == nil {
		values, ok := r.Vocabularies[name]
		if !ok {
			return nil, fmt.Errorf("vocabulary %s is not registered", name)
		}
		return values, nil
	}
	var inline []string
	if err := json.Unmarshal(keys, &inline); err != nil || len(inline) == 0 {
		return nil, fmt.Errorf("keys must name a vocabulary or list values")
	}
	return inline, nil
}

func (r *Registry) prepareMetric(metric *Metric) error {
	switch metric.Type {
	case "enum":
		keys, err := r.resolveKeys(metric.Vocabulary, metric.Keys)
		if err != nil || len(keys) == 0 {
			return fmt.Errorf("enum needs values: %v", err)
		}
		metric.keys = keys
	case "counts":
		keys, err := r.resolveKeys(metric.Vocabulary, metric.Keys)
		if err != nil || len(keys) == 0 || metric.Max == nil {
			return fmt.Errorf("counts needs keys and max: %v", err)
		}
		metric.keys = keys
	case "integer":
		if metric.Min == nil || metric.Max == nil {
			return fmt.Errorf("integer needs min and max")
		}
	case "histogram":
		if len(metric.Bounds) == 0 || metric.Max == nil || !sort.Float64sAreSorted(metric.Bounds) {
			return fmt.Errorf("histogram needs sorted bounds and max")
		}
	case "boolean", "version":
	case "rows":
		if metric.MaxRows < 1 || len(metric.Dimensions) == 0 {
			return fmt.Errorf("rows need maxRows and dimensions")
		}
		for i := range metric.Dimensions {
			field := &metric.Dimensions[i]
			if field.NamedVersionPolicy != 0 &&
				(field.Type != "version" || !field.AllowOther || field.NamedVersionPolicy <= metric.Introduced.Policy || field.NamedVersionPolicy > r.Policy) {
				return fmt.Errorf("field %s has an invalid named version policy", field.Name)
			}
			if err := r.prepareField(&metric.Dimensions[i], true); err != nil {
				return err
			}
		}
		for i := range metric.Measures {
			if err := r.prepareField(&metric.Measures[i], false); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("unknown type %q", metric.Type)
	}
	return nil
}

func (r *Registry) prepareField(field *Field, dimension bool) error {
	switch field.Type {
	case "enum":
		keys, err := r.resolveKeys(field.Vocabulary, field.Keys)
		if err != nil || len(keys) == 0 {
			return fmt.Errorf("field %s needs values", field.Name)
		}
		field.keys = keys
	case "version", "packageId":
	case "integer":
		if dimension || field.Min == nil || field.Max == nil {
			return fmt.Errorf("field %s: integer measures need min and max", field.Name)
		}
	case "counts":
		keys, err := r.resolveKeys(field.Vocabulary, field.Keys)
		if dimension || err != nil || len(keys) == 0 || field.Max == nil {
			return fmt.Errorf("field %s: counts measures need keys and max", field.Name)
		}
		field.keys = keys
	case "histogram":
		if dimension || len(field.Bounds) == 0 || field.Max == nil {
			return fmt.Errorf("field %s: histogram measures need bounds and max", field.Name)
		}
	default:
		return fmt.Errorf("field %s has unknown type %q", field.Name, field.Type)
	}
	return nil
}

// Metric returns a registered metric.
func (r *Registry) Metric(id string) (*Metric, bool) {
	metric, ok := r.byID[id]
	return metric, ok
}

// Keys returns the allowed keys of an enum or counts metric.
func (m *Metric) AllowedKeys() []string { return append([]string(nil), m.keys...) }

// Vocabulary returns a registered vocabulary.
func (r *Registry) Vocabulary(name string) []string {
	return append([]string(nil), r.Vocabularies[name]...)
}

// ValidationError explains why a report does not match the registry. It names
// a path, never a value, so it is safe to log.
type ValidationError struct {
	Path   string
	Reason string
}

func (e *ValidationError) Error() string { return e.Path + ": " + e.Reason }

func invalid(path, reason string) error { return &ValidationError{Path: path, Reason: reason} }

var envelopeKeys = map[string]bool{
	"schema": true, "policy": true, "installationId": true, "reportId": true,
	"window": true, "categories": true, "installation": true, "reliability": true, "features": true,
}

// Validate checks a decoded report against the registry: every key must be
// registered, every value bounded, and every section must belong to a listed
// category that the report's policy version covers. The collector runs the
// same rules.
func (r *Registry) Validate(report map[string]any) error {
	for key := range report {
		if !envelopeKeys[key] {
			return invalid(key, "is not a registered field")
		}
	}
	schema, ok := wholeNumber(report["schema"])
	if !ok || int(schema) != r.Schema {
		return invalid("schema", "is not the supported schema version")
	}
	policy, ok := wholeNumber(report["policy"])
	if !ok || policy < 1 || int(policy) > r.Policy {
		return invalid("policy", "is not a known policy version")
	}
	for _, key := range []string{"installationId", "reportId"} {
		value, ok := report[key].(string)
		if !ok || !r.patterns["id"].MatchString(value) {
			return invalid(key, "is not a valid identifier")
		}
	}
	if err := validateWindow(report["window"]); err != nil {
		return err
	}
	rawCategories, ok := report["categories"].([]any)
	if !ok || len(rawCategories) == 0 || len(rawCategories) > len(r.Categories) {
		return invalid("categories", "must list enabled categories")
	}
	listed := map[string]bool{}
	for _, raw := range rawCategories {
		name, ok := raw.(string)
		if !ok || listed[name] || r.tree.children[name] == nil {
			return invalid("categories", "contains an unknown or repeated category")
		}
		listed[name] = true
	}
	for _, category := range r.Categories {
		if category.Required && !listed[category.ID] {
			return invalid("categories", "must include "+category.ID)
		}
		if category.Requires != "" && listed[category.ID] && !listed[category.Requires] {
			return invalid("categories", category.ID+" requires "+category.Requires)
		}
	}
	for name, child := range r.tree.children {
		value, present := report[name]
		if !present {
			continue
		}
		if !listed[name] {
			return invalid(name, "belongs to a category that is not enabled")
		}
		if err := r.validateNode(name, child, value, int(policy)); err != nil {
			return err
		}
	}
	return nil
}

func validateWindow(raw any) error {
	window, ok := raw.(map[string]any)
	if !ok || len(window) != 2 {
		return invalid("window", "must have start and end")
	}
	start, startOK := window["start"].(string)
	end, endOK := window["end"].(string)
	if !startOK || !endOK {
		return invalid("window", "must have start and end")
	}
	startTime, err := parseWindowTime(start)
	if err != nil {
		return invalid("window.start", "is not a UTC minute")
	}
	endTime, err := parseWindowTime(end)
	if err != nil {
		return invalid("window.end", "is not a UTC minute")
	}
	if startTime.After(endTime) || endTime.Sub(startTime) > MaxWindow {
		return invalid("window", "is out of range")
	}
	return nil
}

func (r *Registry) validateNode(path string, current *node, value any, policy int) error {
	if current.metric != nil {
		if current.metric.Introduced.Policy > policy {
			return invalid(path, "was introduced after the accepted policy version")
		}
		return r.validateMetric(path, current.metric, value, policy)
	}
	object, ok := value.(map[string]any)
	if !ok {
		return invalid(path, "must be an object")
	}
	for key, child := range object {
		next := current.children[key]
		if next == nil {
			return invalid(path+"."+key, "is not a registered field")
		}
		if err := r.validateNode(path+"."+key, next, child, policy); err != nil {
			return err
		}
	}
	return nil
}

func (r *Registry) validateMetric(path string, metric *Metric, value any, policy int) error {
	switch metric.Type {
	case "enum":
		return validateEnum(path, metric.keys, value)
	case "version":
		return r.validateVersion(path, value, false)
	case "boolean":
		if _, ok := value.(bool); !ok {
			return invalid(path, "must be a boolean")
		}
		return nil
	case "integer":
		return validateInteger(path, value, *metric.Min, *metric.Max)
	case "counts":
		return validateCounts(path, metric.keys, *metric.Max, value)
	case "histogram":
		return validateHistogram(path, metric.Bounds, *metric.Max, value)
	case "rows":
		return r.validateRows(path, metric, value, policy)
	}
	return invalid(path, "has an unsupported type")
}

func (r *Registry) validateRows(path string, metric *Metric, value any, policy int) error {
	rows, ok := value.([]any)
	if !ok || len(rows) > metric.MaxRows {
		return invalid(path, "must be a bounded list")
	}
	seen := map[string]bool{}
	for index, raw := range rows {
		rowPath := fmt.Sprintf("%s[%d]", path, index)
		row, ok := raw.(map[string]any)
		if !ok {
			return invalid(rowPath, "must be an object")
		}
		known := map[string]*Field{}
		for i := range metric.Dimensions {
			known[metric.Dimensions[i].Name] = &metric.Dimensions[i]
		}
		for i := range metric.Measures {
			known[metric.Measures[i].Name] = &metric.Measures[i]
		}
		for key := range row {
			if known[key] == nil {
				return invalid(rowPath+"."+key, "is not a registered field")
			}
		}
		identity := make([]string, 0, len(metric.Dimensions))
		for i := range metric.Dimensions {
			dimension := &metric.Dimensions[i]
			dimensionValue, present := row[dimension.Name]
			if !present {
				return invalid(rowPath+"."+dimension.Name, "is required")
			}
			if err := r.validateField(rowPath+"."+dimension.Name, dimension, dimensionValue); err != nil {
				return err
			}
			if policy < dimension.NamedVersionPolicy && dimensionValue != OtherValue {
				return invalid(rowPath+"."+dimension.Name, "named versions require newer policy consent")
			}
			identity = append(identity, dimensionValue.(string))
		}
		key := strings.Join(identity, "\x00")
		if seen[key] {
			return invalid(rowPath, "repeats a row")
		}
		seen[key] = true
		for i := range metric.Measures {
			measure := &metric.Measures[i]
			measureValue, present := row[measure.Name]
			if !present {
				continue
			}
			if err := r.validateField(rowPath+"."+measure.Name, measure, measureValue); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *Registry) validateField(path string, field *Field, value any) error {
	switch field.Type {
	case "enum":
		return validateEnum(path, field.keys, value)
	case "version":
		return r.validateVersion(path, value, field.AllowOther)
	case "packageId":
		text, ok := value.(string)
		if !ok || !r.patterns["packageId"].MatchString(text) {
			return invalid(path, "is not a package identifier")
		}
		return nil
	case "integer":
		return validateInteger(path, value, *field.Min, *field.Max)
	case "counts":
		return validateCounts(path, field.keys, *field.Max, value)
	case "histogram":
		return validateHistogram(path, field.Bounds, *field.Max, value)
	}
	return invalid(path, "has an unsupported type")
}

func (r *Registry) validateVersion(path string, value any, allowOther bool) error {
	text, ok := value.(string)
	if !ok || !(r.patterns["version"].MatchString(text) || allowOther && text == OtherValue) {
		return invalid(path, "is not a release version")
	}
	return nil
}

func validateEnum(path string, allowed []string, value any) error {
	text, ok := value.(string)
	if !ok || !contains(allowed, text) {
		return invalid(path, "is not an allowed value")
	}
	return nil
}

func validateInteger(path string, value any, minimum, maximum float64) error {
	number, ok := wholeNumber(value)
	if !ok || number < minimum || number > maximum {
		return invalid(path, "is out of range")
	}
	return nil
}

func validateCounts(path string, allowed []string, maximum float64, value any) error {
	object, ok := value.(map[string]any)
	if !ok || len(object) > len(allowed) {
		return invalid(path, "must be an object of counts")
	}
	for key, raw := range object {
		if !contains(allowed, key) {
			return invalid(path+"."+key, "is not an allowed key")
		}
		number, ok := wholeNumber(raw)
		if !ok || number < 0 || number > maximum {
			return invalid(path+"."+key, "is out of range")
		}
	}
	return nil
}

func validateHistogram(path string, bounds []float64, maximum float64, value any) error {
	buckets, ok := value.([]any)
	if !ok || len(buckets) != len(bounds)+1 {
		return invalid(path, "must have one count per bucket")
	}
	for index, raw := range buckets {
		number, ok := wholeNumber(raw)
		if !ok || number < 0 || number > maximum {
			return invalid(fmt.Sprintf("%s[%d]", path, index), "is out of range")
		}
	}
	return nil
}

// wholeNumber accepts the JSON number forms a decoder produces and rejects
// fractions, NaN and infinities.
func wholeNumber(value any) (float64, bool) {
	var number float64
	switch typed := value.(type) {
	case float64:
		number = typed
	case int:
		number = float64(typed)
	case int64:
		number = float64(typed)
	case json.Number:
		parsed, err := typed.Float64()
		if err != nil {
			return 0, false
		}
		number = parsed
	default:
		return 0, false
	}
	if math.IsNaN(number) || math.IsInf(number, 0) || number != math.Trunc(number) {
		return 0, false
	}
	return number, true
}

func contains(values []string, value string) bool {
	for _, candidate := range values {
		if candidate == value {
			return true
		}
	}
	return false
}
