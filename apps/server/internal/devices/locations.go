package devices

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/coreevents"
	"github.com/tilecast/tilecast/apps/server/internal/ids"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
)

type Location struct {
	ID           uuid.UUID `json:"id"`
	Name         string    `json:"name"`
	AddressLine1 string    `json:"addressLine1"`
	AddressLine2 string    `json:"addressLine2"`
	City         string    `json:"city"`
	State        string    `json:"state"`
	PostalCode   string    `json:"postalCode"`
	Country      string    `json:"country"`
	Latitude     *float64  `json:"latitude,omitempty"`
	Longitude    *float64  `json:"longitude,omitempty"`
	ScreenCount  int       `json:"screenCount"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

type LocationInput struct {
	Name         string   `json:"name"`
	AddressLine1 string   `json:"addressLine1"`
	AddressLine2 string   `json:"addressLine2"`
	City         string   `json:"city"`
	State        string   `json:"state"`
	PostalCode   string   `json:"postalCode"`
	Country      string   `json:"country"`
	Latitude     *float64 `json:"latitude"`
	Longitude    *float64 `json:"longitude"`
}

const locationSelect = `SELECT l.id,l.name,l.address_line_1,l.address_line_2,l.city,l.state,l.postal_code,l.country,l.latitude,l.longitude,
	(SELECT count(*) FROM screens s WHERE s.location_id=l.id AND s.archived_at IS NULL),l.created_at,l.updated_at FROM locations l`

func normalizeLocationInput(input LocationInput) (LocationInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.AddressLine1 = strings.TrimSpace(input.AddressLine1)
	input.AddressLine2 = strings.TrimSpace(input.AddressLine2)
	input.City = strings.TrimSpace(input.City)
	input.State = strings.TrimSpace(input.State)
	input.PostalCode = strings.TrimSpace(input.PostalCode)
	input.Country = strings.TrimSpace(input.Country)
	if len(input.Name) < 1 || len(input.Name) > 120 || len(input.AddressLine1) > 240 ||
		len(input.AddressLine2) > 240 || len(input.City) > 120 || len(input.State) > 120 ||
		len(input.PostalCode) > 40 || len(input.Country) > 120 {
		return LocationInput{}, invalid.New("location details are invalid")
	}
	if input.Latitude != nil && (*input.Latitude < -90 || *input.Latitude > 90) {
		return LocationInput{}, invalid.New("latitude must be between -90 and 90")
	}
	if input.Longitude != nil && (*input.Longitude < -180 || *input.Longitude > 180) {
		return LocationInput{}, invalid.New("longitude must be between -180 and 180")
	}
	return input, nil
}

func scanLocation(row scanner) (Location, error) {
	var location Location
	err := row.Scan(&location.ID, &location.Name, &location.AddressLine1, &location.AddressLine2, &location.City, &location.State, &location.PostalCode, &location.Country, &location.Latitude, &location.Longitude, &location.ScreenCount, &location.CreatedAt, &location.UpdatedAt)
	return location, err
}

// ListLocations lists the locations visible to access. A restricted account
// sees its granted locations and the locations of screens it reaches, and
// each screen count counts only those screens: the organization's full
// catalog is not its business.
func (s *Service) ListLocations(ctx context.Context, access authz.ScreenAccess) ([]Location, error) {
	query := locationSelect + ` ORDER BY lower(l.name),l.id`
	args := []any{}
	if !access.All {
		query = `SELECT l.id,l.name,l.address_line_1,l.address_line_2,l.city,l.state,l.postal_code,l.country,l.latitude,l.longitude,
	(SELECT count(*) FROM screens s WHERE s.location_id=l.id AND s.archived_at IS NULL AND ` + access.ScreenSQL("s", "$1") + `),l.created_at,l.updated_at FROM locations l
	WHERE ` + access.LocationVisibleSQL("l", "$1") + ` ORDER BY lower(l.name),l.id`
		args = append(args, access.UserID)
	}
	rows, err := s.db.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list locations: %w", err)
	}
	defer rows.Close()
	items := []Location{}
	for rows.Next() {
		item, scanErr := scanLocation(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) GetLocation(ctx context.Context, id uuid.UUID) (Location, error) {
	item, err := scanLocation(s.db.QueryRow(ctx, locationSelect+` WHERE l.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Location{}, ErrNotFound
	}
	return item, err
}

func (s *Service) CreateLocation(ctx context.Context, userID uuid.UUID, input LocationInput) (Location, error) {
	input, err := normalizeLocationInput(input)
	if err != nil {
		return Location{}, err
	}
	var id uuid.UUID
	err = s.db.QueryRow(ctx, `INSERT INTO locations(id,organization_id,name,address_line_1,address_line_2,city,state,postal_code,country,latitude,longitude)
		SELECT $10,id,$1,$2,$3,$4,$5,$6,$7,$8,$9 FROM organization_settings WHERE singleton=TRUE RETURNING id`,
		input.Name, input.AddressLine1, input.AddressLine2, input.City, input.State, input.PostalCode, input.Country, input.Latitude, input.Longitude, ids.New(ctx)).Scan(&id)
	if err != nil {
		var postgresError *pgconn.PgError
		if errors.As(err, &postgresError) && postgresError.Code == "23505" {
			return Location{}, ErrConflict
		}
		return Location{}, fmt.Errorf("create location: %w", err)
	}
	_, _ = s.db.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id) VALUES($1,$2,'location.created','location',$3)`, uuid.New(), userID, id.String())
	return s.GetLocation(ctx, id)
}

func (s *Service) UpdateLocation(ctx context.Context, id, userID uuid.UUID, input LocationInput) (Location, error) {
	input, err := normalizeLocationInput(input)
	if err != nil {
		return Location{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Location{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var previousName string
	if err := tx.QueryRow(ctx, `SELECT name FROM locations WHERE id=$1 FOR UPDATE`, id).Scan(&previousName); errors.Is(err, pgx.ErrNoRows) {
		return Location{}, ErrNotFound
	} else if err != nil {
		return Location{}, fmt.Errorf("read location: %w", err)
	}
	_, err = tx.Exec(ctx, `UPDATE locations SET name=$2,address_line_1=$3,address_line_2=$4,city=$5,state=$6,postal_code=$7,country=$8,latitude=$9,longitude=$10,updated_at=now() WHERE id=$1`,
		id, input.Name, input.AddressLine1, input.AddressLine2, input.City, input.State, input.PostalCode, input.Country, input.Latitude, input.Longitude)
	if err != nil {
		var postgresError *pgconn.PgError
		if errors.As(err, &postgresError) && postgresError.Code == "23505" {
			return Location{}, ErrConflict
		}
		return Location{}, fmt.Errorf("update location: %w", err)
	}
	// Player configuration carries the location name, so a rename needs a
	// newer configuration revision on every screen at this location.
	type revision struct {
		screen uuid.UUID
		value  int64
	}
	var revisions []revision
	if previousName != input.Name {
		rows, err := tx.Query(ctx, `UPDATE screen_config_state SET config_revision=config_revision+1,changed_at=now(),change_reason='location.renamed' WHERE screen_id IN (SELECT id FROM screens WHERE location_id=$1 AND archived_at IS NULL) RETURNING screen_id,config_revision`, id)
		if err != nil {
			return Location{}, fmt.Errorf("advance location screen configuration: %w", err)
		}
		for rows.Next() {
			var r revision
			if err := rows.Scan(&r.screen, &r.value); err != nil {
				rows.Close()
				return Location{}, err
			}
			revisions = append(revisions, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return Location{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Location{}, err
	}
	for _, r := range revisions {
		s.ConfigChanged(r.screen, r.value)
	}
	_, _ = s.db.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id) VALUES($1,$2,'location.updated','location',$3)`, uuid.New(), userID, id.String())
	return s.GetLocation(ctx, id)
}

func (s *Service) DeleteLocation(ctx context.Context, id, userID uuid.UUID) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	// Archived rows must never keep a reusable location alive. This also cleans
	// up installations upgraded from versions that only hid revoked screens.
	if _, err := tx.Exec(ctx, `UPDATE screens SET location_id=NULL,updated_at=now() WHERE location_id=$1 AND archived_at IS NOT NULL`, id); err != nil {
		return fmt.Errorf("detach archived screens from location: %w", err)
	}
	var assigned int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM screens WHERE location_id=$1 AND archived_at IS NULL`, id).Scan(&assigned); err != nil {
		return err
	}
	if assigned > 0 {
		return ErrConflict
	}
	// A schedule with this location as a target must be disabled. It can
	// still reach other screens through its other targets.
	rows, err := tx.Query(ctx, `UPDATE schedules SET enabled=FALSE,updated_at=now()
		WHERE deleted_at IS NULL AND enabled AND id IN (
			SELECT schedule_id FROM schedule_targets WHERE target_type='location' AND location_id=$1)
		RETURNING id`, id)
	if err != nil {
		return fmt.Errorf("disable location schedules: %w", err)
	}
	disabled, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return fmt.Errorf("read disabled schedules: %w", err)
	}
	rows, err = tx.Query(ctx, `SELECT DISTINCT screen_id FROM schedule_target_screens WHERE schedule_id=ANY($1)`, disabled)
	if err != nil {
		return fmt.Errorf("read affected schedule screens: %w", err)
	}
	affected, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return fmt.Errorf("read affected schedule screens: %w", err)
	}
	if err := coreevents.EmitSchedules(ctx, tx, s.events, coreevents.ScheduleDisabled, true, s.now(), disabled...); err != nil {
		return fmt.Errorf("emit schedule events: %w", err)
	}
	changes, err := manifestchanges.BumpScreens(ctx, tx, affected, "location.deleted")
	if err != nil {
		return fmt.Errorf("advance affected screen manifests: %w", err)
	}
	result, err := tx.Exec(ctx, `DELETE FROM locations WHERE id=$1`, id)
	if err != nil {
		return fmt.Errorf("delete location: %w", err)
	}
	if result.RowsAffected() != 1 {
		return ErrNotFound
	}
	if _, err := tx.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id) VALUES($1,$2,'location.deleted','location',$3)`, uuid.New(), userID, id.String()); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	for _, change := range changes {
		s.ManifestChanged(change.ScreenID, change.Version)
	}
	return nil
}
