package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// FormInput creates a new Form Data Source.
type FormInput struct {
	Name        string
	Description string
	DraftSchema FormSchema
	Preset      string
}

// PresetPoll creates a form that needs no review, takes one response per person, and gives Widgets
// only the results of its questions.
const PresetPoll = "poll"

// DraftInput updates a form's editable draft schema.
type DraftInput struct {
	Schema FormSchema
}

// emptyPayload is the initial cached typed-dataset payload for a form with no records yet.
const emptyPayload = `{"datasets":[]}`

// newForm is everything a new form starts with.
type newForm struct {
	name, description string
	schema            FormSchema
	workflow          Workflow
	views             []View
	oneResponse       bool
	auditAction       string
	auditMetadata     map[string]any
}

// CreateForm provisions a Form Data Source: the parent data_sources row, the default workflow, a
// default "Approved" saved view, and the internally managed refresh state. The schema stays a draft
// that nobody can submit to until PublishRevision runs.
func (s *Service) CreateForm(ctx context.Context, user uuid.UUID, in FormInput) (Form, error) {
	name := strings.TrimSpace(in.Name)
	form := newForm{
		name: name, description: in.Description, schema: in.DraftSchema, workflow: defaultWorkflow(),
		// The view selects no fields, so it follows whatever the form publishes.
		views: []View{{Key: "approved", Name: "Approved", IncludedStates: []string{"approved"},
			FieldFilters: []FieldFilter{}, Sort: []SortRule{}, OutputFields: []string{}, RecordLimit: 100}},
		auditAction: "form.created", auditMetadata: map[string]any{"name": name},
	}
	switch in.Preset {
	case "":
	case PresetPoll:
		form.workflow, form.views, form.oneResponse = unreviewedWorkflow(), nil, true
	default:
		return Form{}, fmt.Errorf("%w: preset %q is unknown", ErrValidation, in.Preset)
	}
	return s.insertForm(ctx, user, form)
}

// DuplicateForm copies a form's draft, workflow, and saved views into a new unpublished form owned
// by the caller. Submissions, revisions, and access stay with the original.
func (s *Service) DuplicateForm(ctx context.Context, id, user uuid.UUID, name string) (Form, error) {
	source, err := s.GetForm(ctx, id, user)
	if err != nil {
		return Form{}, err
	}
	first, err := s.loadRevision(ctx, s.db, id, firstRevision)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return Form{}, err
	}
	for i, view := range source.Views {
		if err == nil && isSeededSelection(view, first.Schema) {
			source.Views[i].OutputFields = []string{}
		}
	}
	return s.insertForm(ctx, user, newForm{
		name: strings.TrimSpace(name), description: source.Description, schema: source.DraftSchema,
		workflow: source.Workflow, views: source.Views, oneResponse: source.OneResponsePerPerson,
		auditAction: "form.duplicated", auditMetadata: map[string]any{"name": strings.TrimSpace(name), "source": id.String()},
	})
}

// insertForm runs in one transaction so a form is never half-created.
func (s *Service) insertForm(ctx context.Context, user uuid.UUID, in newForm) (Form, error) {
	if in.name == "" || utf8.RuneCountInString(in.name) > 180 {
		return Form{}, fmt.Errorf("%w: name must be between 1 and 180 characters", ErrValidation)
	}
	if utf8.RuneCountInString(in.description) > 2000 {
		return Form{}, fmt.Errorf("%w: description must be at most 2000 characters", ErrValidation)
	}
	if in.schema.Fields == nil {
		in.schema.Fields = []FormField{}
	}
	if err := validateSchema(in.schema); err != nil {
		return Form{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Form{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err := s.host.Installation.LockInTx(ctx, tx); err != nil {
		return Form{}, err
	}
	configuration, err := json.Marshal(FormSourceConfig{OneResponsePerPerson: in.oneResponse})
	if err != nil {
		return Form{}, err
	}
	created, err := s.host.DataSources.CreateInTx(ctx, tx, plugin.DataSourceCreate{
		Name: in.name, Description: strings.TrimSpace(in.description),
		CreatedBy: user, Configuration: configuration,
		SeedRefresh: &plugin.RefreshSeed{
			Payload:   plugin.TypedDatasetPayload{Datasets: []plugin.TypedDataset{}},
			ItemCount: 0,
		},
	})
	if err != nil {
		return Form{}, err
	}
	id := created.ID
	if err := writeWorkflow(ctx, tx, id, in.workflow); err != nil {
		return Form{}, err
	}
	for _, view := range in.views {
		filters, _ := json.Marshal(view.FieldFilters)
		timeFilter, _ := json.Marshal(view.TimeFilter)
		sort, _ := json.Marshal(view.Sort)
		if _, err := tx.Exec(ctx, `INSERT INTO form_views(id,data_source_id,key,name,included_states,field_filters,time_filter,sort,output_fields,record_limit,position)
			VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11)`,
			uuid.New(), id, view.Key, view.Name, view.IncludedStates, string(filters), string(timeFilter), string(sort),
			view.OutputFields, view.RecordLimit, view.Position); err != nil {
			return Form{}, err
		}
	}
	if err := s.syncConfiguration(ctx, tx, id, &in.schema); err != nil {
		return Form{}, err
	}
	if err := s.recordAudit(ctx, tx, user, in.auditAction, id.String(), in.auditMetadata); err != nil {
		return Form{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Form{}, err
	}
	if err := s.RebuildProjection(ctx, id); err != nil {
		return Form{}, err
	}
	return s.GetForm(ctx, id, user)
}

// DeleteForm soft-deletes a form, which takes its submissions out of every list, inbox, and output.
// A form that a Widget or Layout uses is refused.
func (s *Service) DeleteForm(ctx context.Context, id, actor uuid.UUID) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	afterCommit, err := s.host.DataSources.DeleteInTx(ctx, tx, id)
	var inUse *plugin.DataSourceInUseError
	switch {
	case errors.Is(err, plugin.ErrNotFound):
		return ErrNotFound
	case errors.As(err, &inUse):
		return fmt.Errorf("%w: this form is used by %s", ErrInUse, strings.Join(inUse.UsedBy, ", "))
	case err != nil:
		return err
	}
	if err := s.recordAudit(ctx, tx, actor, "form.deleted", id.String(), nil); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	afterCommit()
	return nil
}

// MetadataInput updates the parent Data Source name and description of a form. Description is a
// pointer so an omitted field (nil) preserves the stored value, honoring the PATCH contract where
// only name is required.
type MetadataInput struct {
	Name        string
	Description *string
}

// UpdateMetadata edits only the parent data_sources name and (optionally) description for a form.
// Provider and configuration are never touched here. The caller must hold the manage capability.
func (s *Service) UpdateMetadata(ctx context.Context, id, user uuid.UUID, in MetadataInput) (Form, error) {
	if _, err := s.ensureForm(ctx, id); err != nil {
		return Form{}, err
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > 180 {
		return Form{}, fmt.Errorf("%w: name must be between 1 and 180 characters", ErrValidation)
	}
	var description *string
	if in.Description != nil {
		trimmed := strings.TrimSpace(*in.Description)
		if utf8.RuneCountInString(trimmed) > 2000 {
			return Form{}, fmt.Errorf("%w: description must be at most 2000 characters", ErrValidation)
		}
		description = &trimmed
	}
	// The metadata update and its audit event commit together: if auditing fails, the name and
	// description change is rolled back rather than silently unaudited. An omitted description
	// (nil) preserves the existing value via COALESCE.
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Form{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err := s.host.DataSources.UpdateMetadataInTx(ctx, tx, id, name, description); errors.Is(err, plugin.ErrNotFound) {
		return Form{}, ErrNotFound
	} else if err != nil {
		return Form{}, err
	}
	if err := s.recordAudit(ctx, tx, user, "form.metadata_updated", id.String(),
		map[string]any{"name": name}); err != nil {
		return Form{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Form{}, err
	}
	return s.GetForm(ctx, id, user)
}

// UpdateDraft replaces the editable draft schema without publishing it, so existing submissions
// are untouched until PublishRevision runs.
func (s *Service) UpdateDraft(ctx context.Context, id, user uuid.UUID, in DraftInput) (Form, error) {
	if _, err := s.ensureForm(ctx, id); err != nil {
		return Form{}, err
	}
	if in.Schema.Fields == nil {
		in.Schema.Fields = []FormField{}
	}
	if err := validateSchema(in.Schema); err != nil {
		return Form{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Form{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err := s.syncConfiguration(ctx, tx, id, &in.Schema); err != nil {
		return Form{}, err
	}
	if err := s.recordAudit(ctx, tx, user, "form.draft_updated", id.String(), nil); err != nil {
		return Form{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Form{}, err
	}
	return s.GetForm(ctx, id, user)
}

// PublishRevision snapshots the current draft into a new immutable revision and points the form
// at it. Older submissions keep referencing the revision they were created against.
func (s *Service) PublishRevision(ctx context.Context, id, user uuid.UUID) (Revision, error) {
	if _, err := s.ensureForm(ctx, id); err != nil {
		return Revision{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Revision{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	// This read locks the form, so a draft save or another publish waits instead of being
	// overwritten.
	raw, err := s.host.DataSources.ConfigurationInTx(ctx, tx, id)
	if errors.Is(err, plugin.ErrNotFound) {
		return Revision{}, ErrNotFound
	}
	if err != nil {
		return Revision{}, err
	}
	draft := draftSchemaFrom(raw)
	if err := validateSchema(draft); err != nil {
		return Revision{}, err
	}
	if err := s.preparePublish(ctx, tx, id, draft); err != nil {
		return Revision{}, err
	}
	revision, err := s.publishRevisionTx(ctx, tx, id, user, draft)
	if err != nil {
		return Revision{}, err
	}
	if err := s.syncConfiguration(ctx, tx, id, nil); err != nil {
		return Revision{}, err
	}
	if err := s.recordAudit(ctx, tx, user, "form.published", id.String(), map[string]any{"revision": revision.RevisionNumber}); err != nil {
		return Revision{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Revision{}, err
	}
	if err := s.RebuildProjection(ctx, id); err != nil {
		return Revision{}, err
	}
	return revision, nil
}

// preparePublish refuses a draft that would break content using the form, and moves a view that
// still has the field list it was created with to the automatic selection.
func (s *Service) preparePublish(ctx context.Context, tx pgx.Tx, id uuid.UUID, draft FormSchema) error {
	views, err := s.listViews(ctx, tx, id)
	if err != nil {
		return err
	}
	specs := outputFieldSpecs(draft)
	published, err := s.loadPublishedRevision(ctx, tx, id)
	if errors.Is(err, ErrNotFound) {
		return checkViewFields(views, specs) // nothing published, so nothing to compare with
	}
	if err != nil {
		return err
	}
	if schemasEquivalent(published.Schema, draft) {
		return fmt.Errorf("%w: the draft matches the published revision; there is nothing to publish", ErrValidation)
	}
	if err := s.checkFieldTypes(ctx, tx, id, draft); err != nil {
		return err
	}
	first, err := s.loadRevision(ctx, tx, id, firstRevision)
	if err != nil {
		return err
	}
	publishedSpecs := outputFieldSpecs(published.Schema)
	// Questions that no longer fit an automatic view. Only content that reads that view loses them.
	dropped := make([][]string, len(views))
	for i, view := range views {
		before := viewOutputKeys(view, publishedSpecs)
		if isSeededSelection(view, first.Schema) {
			views[i].OutputFields = []string{}
			if _, err := tx.Exec(ctx, `UPDATE form_views SET output_fields='{}',updated_at=now() WHERE id=$1`, view.ID); err != nil {
				return err
			}
		}
		if len(views[i].OutputFields) == 0 {
			dropped[i] = missingKeys(before, viewOutputKeys(views[i], specs))
		}
	}
	if err := checkViewFields(views, specs); err != nil {
		return err
	}
	// A removed question leaves every view.
	for _, key := range missingKeys(specKeys(publishedSpecs), specKeys(specs)) {
		if err := s.checkFieldUnused(ctx, tx, id, nil, key); err != nil {
			return err
		}
	}
	for _, key := range missingKeys(resultsUsageKeys(published.Schema, len(views)), resultsUsageKeys(draft, len(views))) {
		if err := s.checkFieldUnused(ctx, tx, id, nil, key); err != nil {
			return err
		}
	}
	for i, view := range views {
		datasets := []string{view.Key}
		if i == 0 {
			datasets = append(datasets, "") // content that names no dataset reads the first view
		}
		for _, key := range dropped[i] {
			if err := s.checkFieldUnused(ctx, tx, id, datasets, key); err != nil {
				return err
			}
		}
	}
	return nil
}

// checkFieldUnused refuses to take a field away from content that reads it from one of the
// datasets. Nil means any dataset.
func (s *Service) checkFieldUnused(ctx context.Context, tx pgx.Tx, id uuid.UUID, datasets []string, key string) error {
	usedBy, err := s.host.DataSources.FieldUsageInTx(ctx, tx, id, datasets, key)
	if err != nil {
		return err
	}
	if question, results := strings.CutPrefix(key, resultsPrefix); results && len(usedBy) > 0 {
		return fmt.Errorf("%w: question %q must keep its results because %s uses them", ErrValidation, question, strings.Join(usedBy, ", "))
	}
	if len(usedBy) > 0 {
		return fmt.Errorf("%w: field %q cannot leave the form's output because %s uses it", ErrValidation, key, strings.Join(usedBy, ", "))
	}
	return nil
}

// checkFieldTypes refuses a key that any earlier revision published with another output type. The
// answers stored under that key keep their old type, also after the field was removed.
func (s *Service) checkFieldTypes(ctx context.Context, tx pgx.Tx, id uuid.UUID, draft FormSchema) error {
	rows, err := tx.Query(ctx, `SELECT schema FROM form_revisions WHERE data_source_id=$1`, id)
	if err != nil {
		return err
	}
	schemas, err := pgx.CollectRows(rows, pgx.RowTo[[]byte])
	if err != nil {
		return err
	}
	publishedTypes := map[string]string{}
	for _, raw := range schemas {
		var schema FormSchema
		if err := json.Unmarshal(raw, &schema); err != nil {
			return err
		}
		for _, field := range schema.Fields {
			if typ := outputTypeFor(field.Control); typ != "" {
				publishedTypes[field.Key] = typ
			}
		}
	}
	for _, field := range draft.Fields {
		published, used := publishedTypes[field.Key]
		if typ := outputTypeFor(field.Control); used && typ != "" && typ != published {
			return fmt.Errorf("%w: field key %q already holds %s answers and cannot hold %s answers; use another key", ErrValidation, field.Key, published, typ)
		}
	}
	return nil
}

// checkViewFields refuses fields that a saved view selects, filters, or sorts by and the form
// does not have.
func checkViewFields(views []View, specs []FormFieldSpec) error {
	for _, view := range views {
		used := append([]string{}, view.OutputFields...)
		for _, filter := range view.FieldFilters {
			used = append(used, filter.Field)
		}
		for _, rule := range view.Sort {
			used = append(used, rule.Field)
		}
		if view.TimeFilter.Enabled {
			for _, key := range []string{view.TimeFilter.StartField, view.TimeFilter.EndField} {
				if key != "" {
					used = append(used, key)
				}
			}
		}
		if missing := missingKeys(used, specKeys(specs)); len(missing) > 0 {
			return fmt.Errorf("%w: field %q is used by the view %q; remove it from the view first", ErrValidation, missing[0], view.Name)
		}
	}
	return nil
}

func specKeys(specs []FormFieldSpec) []string {
	keys := make([]string, 0, len(specs))
	for _, spec := range specs {
		keys = append(keys, spec.Key)
	}
	return keys
}

// missingKeys returns the keys that are not in available, in order.
func missingKeys(keys, available []string) []string {
	missing := []string{}
	for _, key := range keys {
		if !slices.Contains(available, key) {
			missing = append(missing, key)
		}
	}
	return missing
}

// isSeededSelection reports whether a view still has the field list that older releases wrote when
// they created the form. Nobody chose that list, so it can follow the form.
func isSeededSelection(view View, first FormSchema) bool {
	return view.Key == "approved" && slices.Equal(view.OutputFields, viewOutputKeys(View{}, outputFieldSpecs(first)))
}

// schemasEquivalent reports whether two form schemas are identical after normalizing nil slices,
// so a publish that would create a byte-for-byte duplicate revision can be rejected.
func schemasEquivalent(a, b FormSchema) bool {
	return canonicalSchemaJSON(a) == canonicalSchemaJSON(b)
}

func canonicalSchemaJSON(schema FormSchema) string {
	normalized := schema
	fields := make([]FormField, len(schema.Fields))
	for i, field := range schema.Fields {
		if field.Options == nil {
			field.Options = []SelectOption{}
		}
		fields[i] = field
	}
	normalized.Fields = fields
	encoded, _ := json.Marshal(normalized)
	return string(encoded)
}

// publishRevisionTx inserts the next revision inside an open transaction.
func (s *Service) publishRevisionTx(ctx context.Context, tx pgx.Tx, id, user uuid.UUID, schema FormSchema) (Revision, error) {
	var next int
	if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(revision_number),0)+1 FROM form_revisions WHERE data_source_id=$1`, id).Scan(&next); err != nil {
		return Revision{}, err
	}
	if schema.Fields == nil {
		schema.Fields = []FormField{}
	}
	encoded, err := json.Marshal(schema)
	if err != nil {
		return Revision{}, err
	}
	revisionID := uuid.New()
	if _, err := tx.Exec(ctx, `INSERT INTO form_revisions(id,data_source_id,revision_number,title,description,schema,published_by)
		VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`, revisionID, id, next, schema.Title, schema.Description, string(encoded), user); err != nil {
		return Revision{}, err
	}
	return Revision{ID: revisionID, DataSourceID: id, RevisionNumber: next, Title: schema.Title, Description: schema.Description, Schema: schema}, nil
}

// configuration reads the stored summary of a form.
func (s *Service) configuration(ctx context.Context, id uuid.UUID) (json.RawMessage, error) {
	raw, err := s.host.DataSources.Configuration(ctx, id)
	if errors.Is(err, plugin.ErrNotFound) {
		return nil, ErrNotFound
	}
	return raw, err
}

func oneResponsePerPerson(raw json.RawMessage) bool {
	var config FormSourceConfig
	return json.Unmarshal(raw, &config) == nil && config.OneResponsePerPerson
}

func draftSchemaFrom(raw json.RawMessage) FormSchema {
	var config FormSourceConfig
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &config)
	}
	schema := FormSchema{Fields: []FormField{}}
	if len(config.DraftSchema) > 0 {
		_ = json.Unmarshal(config.DraftSchema, &schema)
	}
	if schema.Fields == nil {
		schema.Fields = []FormField{}
	}
	return schema
}

const (
	firstRevision  = "ORDER BY revision_number ASC"
	latestRevision = "ORDER BY revision_number DESC"
)

// loadPublishedRevision reads the latest published revision, or ErrNotFound if none.
func (s *Service) loadPublishedRevision(ctx context.Context, q rowQuerier, id uuid.UUID) (Revision, error) {
	return s.loadRevision(ctx, q, id, latestRevision)
}

func (s *Service) loadRevision(ctx context.Context, q rowQuerier, id uuid.UUID, order string) (Revision, error) {
	var revision Revision
	var schemaRaw []byte
	err := q.QueryRow(ctx, `SELECT id,data_source_id,revision_number,title,description,schema,published_at
		FROM form_revisions WHERE data_source_id=$1 `+order+` LIMIT 1`, id).
		Scan(&revision.ID, &revision.DataSourceID, &revision.RevisionNumber, &revision.Title, &revision.Description, &schemaRaw, &revision.PublishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Revision{}, ErrNotFound
	}
	if err != nil {
		return Revision{}, err
	}
	revision.Schema = FormSchema{Fields: []FormField{}}
	if len(schemaRaw) > 0 {
		_ = json.Unmarshal(schemaRaw, &revision.Schema)
	}
	return revision, nil
}

// loadRevisionByID loads a full revision (number, title, description, schema) by id. Used to attach
// the immutable revision a record was created against to its detail response.
func (s *Service) loadRevisionByID(ctx context.Context, q rowQuerier, revisionID uuid.UUID) (Revision, error) {
	var revision Revision
	var schemaRaw []byte
	err := q.QueryRow(ctx, `SELECT id,data_source_id,revision_number,title,description,schema,published_at
		FROM form_revisions WHERE id=$1`, revisionID).
		Scan(&revision.ID, &revision.DataSourceID, &revision.RevisionNumber, &revision.Title, &revision.Description, &schemaRaw, &revision.PublishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Revision{}, ErrNotFound
	}
	if err != nil {
		return Revision{}, err
	}
	revision.Schema = FormSchema{Fields: []FormField{}}
	if len(schemaRaw) > 0 {
		_ = json.Unmarshal(schemaRaw, &revision.Schema)
	}
	return revision, nil
}

// revisionSchema loads the schema for a specific revision id (used to validate record values).
func (s *Service) revisionSchema(ctx context.Context, q rowQuerier, revisionID uuid.UUID) (FormSchema, error) {
	var schemaRaw []byte
	err := q.QueryRow(ctx, `SELECT schema FROM form_revisions WHERE id=$1`, revisionID).Scan(&schemaRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		return FormSchema{}, ErrNotFound
	}
	if err != nil {
		return FormSchema{}, err
	}
	schema := FormSchema{Fields: []FormField{}}
	if len(schemaRaw) > 0 {
		_ = json.Unmarshal(schemaRaw, &schema)
	}
	return schema, nil
}

// GetForm returns the full form detail decorated with the caller's effective capabilities.
func (s *Service) GetForm(ctx context.Context, id, viewer uuid.UUID) (Form, error) {
	createdBy, err := s.ensureForm(ctx, id)
	if err != nil {
		return Form{}, err
	}
	record, err := s.host.DataSources.Get(ctx, id)
	if errors.Is(err, plugin.ErrNotFound) {
		return Form{}, ErrNotFound
	}
	if err != nil {
		return Form{}, err
	}
	form := Form{
		ID: id, CreatedBy: createdBy,
		Name: record.Name, Description: record.Description,
		CreatedAt: record.CreatedAt, UpdatedAt: record.UpdatedAt,
	}
	raw, err := s.configuration(ctx, id)
	if err != nil {
		return Form{}, err
	}
	form.DraftSchema, form.OneResponsePerPerson = draftSchemaFrom(raw), oneResponsePerPerson(raw)
	if published, err := s.loadPublishedRevision(ctx, s.db, id); err == nil {
		form.Published = &published
	} else if !errors.Is(err, ErrNotFound) {
		return Form{}, err
	}
	if form.Workflow, err = loadWorkflow(ctx, s.db, id); err != nil {
		return Form{}, err
	}
	if err := s.decorateWorkflowUsage(ctx, s.db, id, &form.Workflow); err != nil {
		return Form{}, err
	}
	if form.Views, err = s.listViews(ctx, s.db, id); err != nil {
		return Form{}, err
	}
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM form_open_grants WHERE data_source_id=$1 AND capability='submit')`, id).Scan(&form.EveryoneCanSubmit); err != nil {
		return Form{}, err
	}
	if form.Capabilities, err = s.grantedCapabilities(ctx, s.db, id, createdBy, viewer); err != nil {
		return Form{}, err
	}
	// Non-managers must never see unpublished draft edits. Narrow the visible draft to the
	// published schema so the UI can render one schema safely regardless of role.
	if !containsCapability(form.Capabilities, CapManage) {
		if form.Published != nil {
			form.DraftSchema = form.Published.Schema
		} else {
			form.DraftSchema = FormSchema{Fields: []FormField{}}
		}
	}
	return form, nil
}

func containsCapability(capabilities []Capability, want Capability) bool {
	for _, capability := range capabilities {
		if capability == want {
			return true
		}
	}
	return false
}
