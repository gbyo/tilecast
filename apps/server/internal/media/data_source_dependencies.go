package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type dataSourceUsageQuerier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// dataSourceWidgetUsageWith is the canonical Widget -> Data Source dependency lookup.
// Release-defined Widgets are inspected according to their schema, including nested
// repeating_group controls. Legacy Widgets keep an exact-value recursive fallback because
// their provider-specific configuration predates declarative field metadata.
func (s *Service) dataSourceWidgetUsageWith(ctx context.Context, q dataSourceUsageQuerier, id uuid.UUID, excludeWidget *uuid.UUID) ([]DataSourceWidgetUsage, error) {
	rows, err := q.Query(ctx, `SELECT a.id,a.name,w.provider,w.configuration,w.managed_data_source_id FROM widgets w JOIN assets a ON a.id=w.asset_id AND a.deleted_at IS NULL ORDER BY lower(a.name),a.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	usage := []DataSourceWidgetUsage{}
	for rows.Next() {
		var item DataSourceWidgetUsage
		var configuration json.RawMessage
		var managedDataSourceID *uuid.UUID
		if err = rows.Scan(&item.ID, &item.Name, &item.Provider, &configuration, &managedDataSourceID); err != nil {
			return nil, err
		}
		if excludeWidget != nil && item.ID == *excludeWidget {
			continue
		}
		if s.widgetConfigurationReferencesDataSource(item.Provider, configuration, managedDataSourceID, id) {
			usage = append(usage, item)
		}
	}
	return usage, rows.Err()
}

func (s *Service) widgetConfigurationReferencesDataSource(provider string, raw json.RawMessage, managedDataSourceID *uuid.UUID, target uuid.UUID) bool {
	if managedDataSourceID != nil && *managedDataSourceID == target {
		return true
	}
	if definition, ok := s.definitions.Widget(provider); ok && !definition.LegacyEditor {
		for _, id := range s.definitions.WidgetDataSourceIDs(provider, raw) {
			if id == target {
				return true
			}
		}
		return false
	}
	var configuration map[string]any
	if json.Unmarshal(raw, &configuration) != nil {
		return false
	}
	return jsonValueContainsExactString(configuration, target.String())
}

func jsonValueContainsExactString(value any, target string) bool {
	switch typed := value.(type) {
	case string:
		return typed == target
	case []any:
		for _, item := range typed {
			if jsonValueContainsExactString(item, target) {
				return true
			}
		}
	case map[string]any:
		for _, item := range typed {
			if jsonValueContainsExactString(item, target) {
				return true
			}
		}
	}
	return false
}

func (s *Service) dataSourceHasExternalConsumersInTx(ctx context.Context, tx pgx.Tx, id, ownerWidget uuid.UUID) (bool, error) {
	widgets, err := s.dataSourceWidgetUsageWith(ctx, tx, id, &ownerWidget)
	if err != nil {
		return false, err
	}
	if len(widgets) > 0 {
		return true, nil
	}
	var bound bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM layout_draft_dependencies WHERE dependency_id=$1 AND dependency_type='data_source') OR EXISTS(SELECT 1 FROM layout_revision_dependencies WHERE dependency_id=$1 AND dependency_type='data_source')`, id).Scan(&bound)
	return bound, err
}

// lockWidgetDataSourcesInTx share-locks the Data Sources a Widget
// configuration names, until the save commits. A deletion of one of them
// locks its row FOR UPDATE before it reads the Widgets that use it, so a save
// and a deletion cannot pass each other.
func (s *Service) lockWidgetDataSourcesInTx(ctx context.Context, tx pgx.Tx, provider string, configuration json.RawMessage) error {
	ids := s.definitions.WidgetDataSourceIDs(provider, configuration)
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return bytes.Compare(a[:], b[:]) })
	for _, id := range ids {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM data_sources WHERE id=$1 AND deleted_at IS NULL FOR SHARE)`, id).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return &ConfigurationError{Err: errors.New("the chosen Data Source is no longer available")}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	return s.recheckWidgetFieldsInTx(ctx, tx, provider, configuration)
}

// recheckWidgetFieldsInTx repeats the field check of the normalizer under the
// lock. A plugin that removes an output field locks the row before it reads
// the Widgets that use the field, so the field can be gone since the first
// check.
func (s *Service) recheckWidgetFieldsInTx(ctx context.Context, tx pgx.Tx, provider string, configuration json.RawMessage) error {
	definition, ok := s.definitions.Widget(provider)
	if !ok || (definition.Component == nil && definition.LegacyEditor) {
		return nil
	}
	var values map[string]any
	if err := json.Unmarshal(configuration, &values); err != nil {
		return err
	}
	if err := s.checkDataSourceFields(ctx, tx, definition.ConfigurationSchema.Fields, values); err != nil {
		return &ConfigurationError{Err: err}
	}
	return nil
}
