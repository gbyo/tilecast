package layouts

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/ids"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
	"github.com/tilecast/tilecast/apps/server/internal/keyset"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

const MaxPreviewImageBytes = 500 * 1024

// LayoutPreviewCaptureVersion is the current Layout thumbnail pipeline:
// lifecycle-aware capture that waits for embedded V2 Widgets to settle.
// Persisted beside each stored preview; a missing or older version counts
// as stale so Studio regenerates the thumbnail once. Keep in sync with
// LAYOUT_PREVIEW_CAPTURE_VERSION in Studio.
const LayoutPreviewCaptureVersion = 1

type Notifier interface{ ManifestChanged(uuid.UUID, int64) }
type ManifestInvalidator interface {
	LayoutChanged(context.Context, uuid.UUID, string) error
}
type TransactionalManifestInvalidator interface {
	LayoutChangedInTx(context.Context, pgx.Tx, uuid.UUID, string) ([]manifestchanges.Change, error)
	NotifyManifestChanges([]manifestchanges.Change)
}
type Service struct {
	db               *pgxpool.Pool
	notifier         Notifier
	invalidator      ManifestInvalidator
	approvalGate     func(context.Context, pgx.Tx, string, uuid.UUID) error
	publicationGuard func(context.Context, uuid.UUID, uuid.UUID, int64) error
	definitions      contentdefs.Catalogs
}

func NewService(db *pgxpool.Pool) *Service {
	return &Service{db: db, definitions: contentdefs.MustLoad()}
}
func (s *Service) SetContentDefinitions(definitions contentdefs.Catalogs) {
	s.definitions = definitions
}
func (s *Service) SetNotifier(notifier Notifier) { s.notifier = notifier }
func (s *Service) SetManifestInvalidator(invalidator ManifestInvalidator) {
	s.invalidator = invalidator
}

// SetPublicationGuard lets the application-level editorial workflow own the
// authorization boundary while keeping this low-level service safe for any
// remaining callers.
func (s *Service) SetPublicationGuard(guard func(context.Context, uuid.UUID, uuid.UUID, int64) error) {
	s.publicationGuard = guard
}

// SetApprovalGate checks managed dependencies when a Layout is published.
func (s *Service) SetApprovalGate(gate func(context.Context, pgx.Tx, string, uuid.UUID) error) {
	s.approvalGate = gate
}

func (s *Service) gateManagedDependencies(ctx context.Context, tx pgx.Tx, deps []Dependency) error {
	refs := make([]approvals.Reference, 0, len(deps))
	for _, dep := range deps {
		refs = append(refs, approvals.Reference{Kind: dep.Type, ID: dep.ID})
	}
	return approvals.GateManagedReferencesTx(ctx, tx, s.approvalGate, refs)
}

func defaultDocument(orientation string, width, height int) Document {
	return Document{SchemaVersion: 2, Canvas: Canvas{Width: width, Height: height, Orientation: orientation, BackgroundColor: "#0E141B", SafeAreaPercent: 5}, Placements: []Placement{}}
}

func validateDetails(name, description, orientation string, width, height int) error {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 180 {
		return invalid.New("layout name must be between 1 and 180 characters")
	}
	if utf8.RuneCountInString(description) > 2000 {
		return invalid.New("layout description must be at most 2000 characters")
	}
	return ValidateDocument(defaultDocument(orientation, width, height))
}

func (s *Service) Create(ctx context.Context, userID uuid.UUID, name, description, orientation string, width, height int) (Layout, error) {
	return s.CreateWithID(ctx, ids.New(ctx), userID, name, description, orientation, width, height)
}

// CreateWithID creates a Layout with an ID that the caller chose. A caller that
// lost the answer can repeat the request: the same user then receives the
// Layout that the first request created, as it is now.
func (s *Service) CreateWithID(ctx context.Context, id, userID uuid.UUID, name, description, orientation string, width, height int) (Layout, error) {
	name, description = strings.TrimSpace(name), strings.TrimSpace(description)
	if err := validateDetails(name, description, orientation, width, height); err != nil {
		return Layout{}, err
	}
	var org uuid.UUID
	if err := s.db.QueryRow(ctx, `SELECT id FROM organization_settings WHERE singleton=TRUE`).Scan(&org); err != nil {
		return Layout{}, err
	}
	document := defaultDocument(orientation, width, height)
	encoded, _ := json.Marshal(document)
	inserted, err := s.db.Exec(ctx, `INSERT INTO layouts(id,organization_id,name,description,orientation,canvas_width,canvas_height,draft_document,created_by,updated_by)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) ON CONFLICT(id) DO NOTHING`, id, org, name, description, orientation, width, height, encoded, userID)
	if err != nil {
		return Layout{}, err
	}
	if inserted.RowsAffected() == 0 {
		var repeated bool
		if err = s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM layouts WHERE id=$1 AND created_by=$2 AND deleted_at IS NULL)`, id, userID).Scan(&repeated); err != nil {
			return Layout{}, err
		}
		if !repeated {
			return Layout{}, ErrIDInUse
		}
		return s.Get(ctx, id)
	}
	_ = s.audit(ctx, userID, "layout.created", id)
	return s.Get(ctx, id)
}

// List returns the Layouts, or the templates that people made from Layouts.
func (s *Service) List(ctx context.Context, search string, templates bool, page, pageSize int) (ListResult, error) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 30
	}
	if pageSize > 100 {
		pageSize = 100
	}
	search = strings.TrimSpace(search)
	var result ListResult
	result.Page, result.PageSize = page, pageSize
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM layouts WHERE deleted_at IS NULL AND is_template=$2 AND($1='' OR name ILIKE '%'||$1||'%')`, search, templates).Scan(&result.Total); err != nil {
		return result, err
	}
	rows, err := s.db.Query(ctx, layoutSummarySelect+` WHERE l.deleted_at IS NULL AND l.is_template=$4 AND($1='' OR l.name ILIKE '%'||$1||'%') ORDER BY l.updated_at DESC,l.id LIMIT $2 OFFSET $3`, search, pageSize, (page-1)*pageSize, templates)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	result.Items, err = scanLayoutSummaries(rows)
	return result, err
}

// ListPublishedFirst returns at most limit Layouts whose name matches search:
// published ones first, then the most recently changed, so a published Layout
// is never displaced by newer drafts.
func (s *Service) ListPublishedFirst(ctx context.Context, search string, limit int) ([]Summary, error) {
	rows, err := s.db.Query(ctx, layoutSummarySelect+` WHERE l.deleted_at IS NULL AND NOT l.is_template AND($1='' OR l.name ILIKE '%'||$1||'%')
		ORDER BY (l.published_revision_id IS NOT NULL) DESC,l.updated_at DESC,l.id LIMIT $2`, strings.TrimSpace(search), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanLayoutSummaries(rows)
}

// ListAfter is the keyset form of List for callers that need stable
// continuation: oldest first by creation, the id as the final tie-breaker,
// at most limit rows after the position.
func (s *Service) ListAfter(ctx context.Context, search string, after *keyset.After, limit int) ([]Summary, error) {
	args := []any{strings.TrimSpace(search)}
	position := keyset.Ascending(after, "l.created_at", "l.id", &args)
	args = append(args, limit)
	rows, err := s.db.Query(ctx, layoutSummarySelect+` WHERE l.deleted_at IS NULL AND NOT l.is_template AND($1='' OR l.name ILIKE '%'||$1||'%') AND `+position+` ORDER BY l.created_at,l.id LIMIT $`+strconv.Itoa(len(args)), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanLayoutSummaries(rows)
}

var interactiveLayout = layoutgraph.InteractiveLayout("l")

var layoutSummarySelect = `SELECT l.id,l.name,l.description,l.orientation,l.canvas_width,l.canvas_height,l.draft_revision,r.revision,r.published_at,CASE WHEN r.id IS NULL THEN FALSE ELSE l.draft_document IS DISTINCT FROM r.document END,l.created_at,l.updated_at,l.preview_image IS NOT NULL,l.preview_capture_version,` + interactiveLayout + `,(l.draft_document->'interaction'->'record'->>'dataSourceId')::uuid,COALESCE(r.document->'interaction'->'record'->>'dataSourceId','')<>'',l.is_template FROM layouts l LEFT JOIN layout_revisions r ON r.id=l.published_revision_id`

func scanLayoutSummaries(rows pgx.Rows) ([]Summary, error) {
	items := []Summary{}
	for rows.Next() {
		var item Summary
		var hasPreview bool
		if err := rows.Scan(&item.ID, &item.Name, &item.Description, &item.Orientation, &item.CanvasWidth, &item.CanvasHeight, &item.DraftRevision, &item.PublishedRevision, &item.PublishedAt, &item.HasUnpublishedChanges, &item.CreatedAt, &item.UpdatedAt, &hasPreview, &item.PreviewCaptureVersion, &item.Interactive, &item.RecordDataSourceID, &item.PublishedDetailsPage, &item.IsTemplate); err != nil {
			return nil, err
		}
		if hasPreview {
			item.PreviewImageURL = "/api/v1/layouts/" + item.ID.String() + "/preview-image"
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) Get(ctx context.Context, id uuid.UUID) (Layout, error) {
	var result Layout
	var raw []byte
	result.ID = id
	var hasPreview bool
	err := s.db.QueryRow(ctx, `SELECT l.name,l.description,l.orientation,l.canvas_width,l.canvas_height,l.draft_document,l.draft_revision,l.published_revision_id,r.revision,r.published_at,CASE WHEN r.id IS NULL THEN FALSE ELSE l.draft_document IS DISTINCT FROM r.document END,l.created_at,l.updated_at,l.preview_image IS NOT NULL,l.preview_capture_version,l.is_template FROM layouts l LEFT JOIN layout_revisions r ON r.id=l.published_revision_id WHERE l.id=$1 AND l.deleted_at IS NULL`, id).Scan(&result.Name, &result.Description, &result.Orientation, &result.CanvasWidth, &result.CanvasHeight, &raw, &result.DraftRevision, &result.PublishedRevisionID, &result.PublishedRevision, &result.PublishedAt, &result.HasUnpublishedChanges, &result.CreatedAt, &result.UpdatedAt, &hasPreview, &result.PreviewCaptureVersion, &result.IsTemplate)
	if errors.Is(err, pgx.ErrNoRows) {
		return Layout{}, ErrNotFound
	}
	if err != nil {
		return Layout{}, err
	}
	if err = json.Unmarshal(raw, &result.Draft); err != nil {
		return Layout{}, err
	}
	if hasPreview {
		result.PreviewImageURL = "/api/v1/layouts/" + result.ID.String() + "/preview-image"
	}
	result.Dependencies, err = s.draftDependencies(ctx, id)
	if err != nil {
		return Layout{}, err
	}
	result.Usage = Usage{Screens: []UsageItem{}, Schedules: []UsageItem{}, Campaigns: []UsageItem{}, LinkedFrom: []UsageItem{}, StartPageOf: []UsageItem{}}
	rows, err := s.db.Query(ctx, `SELECT DISTINCT sc.id,sc.name FROM screens sc LEFT JOIN screen_playlist_assignments a ON a.screen_id=sc.id LEFT JOIN screen_group_memberships m ON m.screen_id=sc.id LEFT JOIN screen_group_playlist_assignments ga ON ga.screen_group_id=m.screen_group_id WHERE a.layout_id=$1 OR ga.layout_id=$1 ORDER BY sc.name`, id)
	if err != nil {
		return Layout{}, err
	}
	for rows.Next() {
		var item UsageItem
		if err = rows.Scan(&item.ID, &item.Name); err != nil {
			rows.Close()
			return Layout{}, err
		}
		result.Usage.Screens = append(result.Usage.Screens, item)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return Layout{}, err
	}
	rows.Close()
	rows, err = s.db.Query(ctx, `SELECT id,name FROM schedules WHERE layout_id=$1 AND deleted_at IS NULL ORDER BY name`, id)
	if err != nil {
		return Layout{}, err
	}
	for rows.Next() {
		var item UsageItem
		if err = rows.Scan(&item.ID, &item.Name); err != nil {
			rows.Close()
			return Layout{}, err
		}
		result.Usage.Schedules = append(result.Usage.Schedules, item)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return Layout{}, err
	}
	rows.Close()
	campaignRows, err := s.db.Query(ctx, `SELECT DISTINCT c.id,c.name FROM campaigns c LEFT JOIN schedules s ON s.campaign_id=c.id AND s.layout_id=$1 AND s.deleted_at IS NULL WHERE c.archived_at IS NULL AND (s.id IS NOT NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.draft->'blocks')='array' THEN c.draft->'blocks' ELSE '[]'::jsonb END) block WHERE block->>'contentType'='layout' AND block->>'contentId'=$1::text)) ORDER BY c.name`, id)
	if err != nil {
		return Layout{}, err
	}
	defer campaignRows.Close()
	for campaignRows.Next() {
		var item UsageItem
		if err = campaignRows.Scan(&item.ID, &item.Name); err != nil {
			return Layout{}, err
		}
		result.Usage.Campaigns = append(result.Usage.Campaigns, item)
	}
	if err = campaignRows.Err(); err != nil {
		return Layout{}, err
	}
	if result.Usage.LinkedFrom, err = LinkedFrom(ctx, s.db, layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: id}); err != nil {
		return Layout{}, err
	}
	result.Usage.StartPageOf, err = usageItems(s.db.Query(ctx, `
		SELECT p.id,COALESCE(d.name,p.name) AS name
		FROM playlists p LEFT JOIN playlist_drafts d ON d.playlist_id=p.id
		WHERE p.deleted_at IS NULL AND (p.start_layout_id=$1 OR d.start_layout_id=$1)
		ORDER BY name,p.id`, id))
	return result, err
}

func (s *Service) UpdateDetails(ctx context.Context, id, userID uuid.UUID, name, description string) (Layout, error) {
	current, err := s.Get(ctx, id)
	if err != nil {
		return Layout{}, err
	}
	name, description = strings.TrimSpace(name), strings.TrimSpace(description)
	if err = validateDetails(name, description, current.Orientation, current.CanvasWidth, current.CanvasHeight); err != nil {
		return Layout{}, err
	}
	command, err := s.db.Exec(ctx, `UPDATE layouts SET name=$1,description=$2,updated_by=$3,updated_at=now() WHERE id=$4 AND deleted_at IS NULL`, name, description, userID, id)
	if err != nil {
		return Layout{}, err
	}
	if command.RowsAffected() == 0 {
		return Layout{}, ErrNotFound
	}
	_ = s.audit(ctx, userID, "layout.updated", id)
	return s.Get(ctx, id)
}

func (s *Service) SaveDraft(ctx context.Context, id, userID uuid.UUID, expected int64, document Document) (Layout, error) {
	return s.saveDraft(ctx, id, userID, expected, document, true)
}

// saveDraft stores the draft. A copy or an old revision can contain a link to
// content that was deleted, so those callers do not check link targets.
func (s *Service) saveDraft(ctx context.Context, id, userID uuid.UUID, expected int64, document Document, checkLinks bool) (Layout, error) {
	if err := ValidateDocument(document); err != nil {
		return Layout{}, err
	}
	deps := Dependencies(document)
	encoded, err := json.Marshal(document)
	if err != nil {
		return Layout{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Layout{}, err
	}
	defer tx.Rollback(ctx)
	// Validate inside the transaction: the share locks taken on referenced
	// Data Sources are held until the dependency rows commit, so a deletion
	// that checks usage afterwards sees this draft.
	if err := s.validateDependenciesTx(ctx, tx, deps); err != nil {
		return Layout{}, err
	}
	if checkLinks {
		if err := validateNewLinksTx(ctx, tx, id, document); err != nil {
			return Layout{}, err
		}
	}
	command, err := tx.Exec(ctx, `UPDATE layouts SET draft_document=$1,draft_revision=draft_revision+1,orientation=$2,canvas_width=$3,canvas_height=$4,preview_image=NULL,preview_content_type=NULL,preview_width=NULL,preview_height=NULL,preview_updated_at=NULL,preview_capture_version=NULL,updated_by=$5,updated_at=now() WHERE id=$6 AND deleted_at IS NULL AND draft_revision=$7`, encoded, document.Canvas.Orientation, document.Canvas.Width, document.Canvas.Height, userID, id, expected)
	if err != nil {
		return Layout{}, err
	}
	if command.RowsAffected() == 0 {
		var exists bool
		_ = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM layouts WHERE id=$1 AND deleted_at IS NULL)`, id).Scan(&exists)
		if !exists {
			return Layout{}, ErrNotFound
		}
		return Layout{}, ErrConflict
	}
	if err = s.replaceDraftDependencies(ctx, tx, id, deps); err != nil {
		return Layout{}, err
	}
	if err = replaceDraftLinksTx(ctx, tx, id, document); err != nil {
		return Layout{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Layout{}, err
	}
	return s.Get(ctx, id)
}

func validatePreviewImage(data []byte, canvasWidth, canvasHeight int) (int, int, error) {
	if len(data) < 1 || len(data) > MaxPreviewImageBytes {
		return 0, 0, invalid.Errorf("layout preview image must be between 1 and %d bytes", MaxPreviewImageBytes)
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 960 || config.Height > 960 {
		return 0, 0, invalid.New("layout preview image must be a JPEG no larger than 960 by 960")
	}
	difference := config.Width*canvasHeight - config.Height*canvasWidth
	if difference < 0 {
		difference = -difference
	}
	if difference*200 > config.Width*canvasHeight {
		return 0, 0, invalid.New("layout preview image aspect ratio must match the Layout canvas")
	}
	return config.Width, config.Height, nil
}

func (s *Service) StorePreviewImage(ctx context.Context, id, userID uuid.UUID, expectedRevision int64, data []byte) error {
	var canvasWidth, canvasHeight int
	if err := s.db.QueryRow(ctx, `SELECT canvas_width,canvas_height FROM layouts WHERE id=$1 AND deleted_at IS NULL`, id).Scan(&canvasWidth, &canvasHeight); errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	width, height, err := validatePreviewImage(data, canvasWidth, canvasHeight)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	tag, err := tx.Exec(ctx, `UPDATE layouts SET preview_image=$2,preview_content_type='image/jpeg',preview_width=$3,preview_height=$4,preview_updated_at=now(),preview_capture_version=$6 WHERE id=$1 AND deleted_at IS NULL AND draft_revision=$5`, id, data, width, height, expectedRevision, LayoutPreviewCaptureVersion)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		var exists bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM layouts WHERE id=$1 AND deleted_at IS NULL)`, id).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}
		return ErrConflict
	}
	if _, err = tx.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id)VALUES($1,$2,'layout.preview.updated','layout',$3)`, uuid.New(), userID, id.String()); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) PreviewImage(ctx context.Context, id uuid.UUID) (PreviewImage, error) {
	var image PreviewImage
	err := s.db.QueryRow(ctx, `SELECT preview_image,preview_content_type,preview_width,preview_height,preview_updated_at FROM layouts WHERE id=$1 AND deleted_at IS NULL AND preview_image IS NOT NULL`, id).Scan(&image.Data, &image.ContentType, &image.Width, &image.Height, &image.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return PreviewImage{}, ErrNotFound
	}
	return image, err
}

func (s *Service) Publish(ctx context.Context, id, userID uuid.UUID, expected int64) (Revision, error) {
	if s.publicationGuard != nil {
		if err := s.publicationGuard(ctx, id, userID, expected); err != nil {
			return Revision{}, err
		}
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Revision{}, err
	}
	defer tx.Rollback(ctx)
	if err = layoutgraph.LockPublication(ctx, tx); err != nil {
		return Revision{}, err
	}
	var raw []byte
	var current int64
	var template bool
	// Publishing changes the revision pointer, not the Layout identity.
	// Keep the writer exclusive without blocking reference readers that
	// only need to fence deletion (which uses FOR UPDATE).
	err = tx.QueryRow(ctx, `SELECT draft_document,draft_revision,is_template FROM layouts WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE`, id).Scan(&raw, &current, &template)
	if errors.Is(err, pgx.ErrNoRows) {
		return Revision{}, ErrNotFound
	}
	if err != nil {
		return Revision{}, err
	}
	if template {
		return Revision{}, ErrTemplate
	}
	if current != expected {
		return Revision{}, ErrConflict
	}
	var document Document
	if err = json.Unmarshal(raw, &document); err != nil {
		return Revision{}, err
	}
	if err = ValidateDocument(document); err != nil {
		return Revision{}, err
	}
	deps := Dependencies(document)
	if err = s.validateDependenciesTx(ctx, tx, deps); err != nil {
		return Revision{}, err
	}
	if err = s.validatePlaybackLimitsTx(ctx, tx, document); err != nil {
		return Revision{}, err
	}
	if err = s.validateStructuredBindingsTx(ctx, tx, document); err != nil {
		return Revision{}, err
	}
	if err = s.validateWidgetInputTx(ctx, tx, document); err != nil {
		return Revision{}, err
	}
	if err = validateDetailsPageTx(ctx, tx, id, document); err != nil {
		return Revision{}, err
	}
	if err = s.gateManagedDependencies(ctx, tx, Dependencies(PlaybackDocument(document))); err != nil {
		return Revision{}, err
	}
	canonical, _ := json.Marshal(document)
	sum := sha256.Sum256(canonical)
	digest := hex.EncodeToString(sum[:])
	var revision int64
	if err = tx.QueryRow(ctx, `SELECT COALESCE(max(revision),0)+1 FROM layout_revisions WHERE layout_id=$1`, id).Scan(&revision); err != nil {
		return Revision{}, err
	}
	revisionID := uuid.New()
	_, err = tx.Exec(ctx, `INSERT INTO layout_revisions(id,layout_id,revision,document,document_sha256,published_by)VALUES($1,$2,$3,$4,$5,$6)`, revisionID, id, revision, canonical, digest, userID)
	if err != nil {
		return Revision{}, err
	}
	for _, dep := range deps {
		if _, err = tx.Exec(ctx, `INSERT INTO layout_revision_dependencies(revision_id,dependency_type,dependency_id)VALUES($1,$2,$3)`, revisionID, dep.Type, dep.ID); err != nil {
			return Revision{}, err
		}
	}
	_, err = tx.Exec(ctx, `UPDATE layouts SET published_revision_id=$1,updated_by=$2,updated_at=now() WHERE id=$3`, revisionID, userID, id)
	if err != nil {
		return Revision{}, err
	}
	if err = publishLinksTx(ctx, tx, id, revisionID, document); err != nil {
		return Revision{}, err
	}
	if err = insertAuditTx(ctx, tx, userID, "layout.published", id); err != nil {
		return Revision{}, err
	}
	var changes []manifestchanges.Change
	transactionalUsed := false
	if transactional, ok := s.invalidator.(TransactionalManifestInvalidator); ok {
		transactionalUsed = true
		changes, err = transactional.LayoutChangedInTx(ctx, tx, id, "layout.published")
		if err != nil {
			return Revision{}, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return Revision{}, err
	}
	if transactionalUsed {
		s.invalidator.(TransactionalManifestInvalidator).NotifyManifestChanges(changes)
	} else if s.invalidator != nil {
		if err := s.invalidator.LayoutChanged(ctx, id, "layout.published"); err != nil {
			return Revision{}, err
		}
	}
	return s.GetRevision(ctx, id, revisionID)
}

func (s *Service) Revisions(ctx context.Context, id uuid.UUID, page, pageSize int) (RevisionList, error) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	result := RevisionList{Items: []Revision{}, Page: page, PageSize: pageSize}
	if err := s.db.QueryRow(ctx, `SELECT count(*) FROM layout_revisions WHERE layout_id=$1`, id).Scan(&result.Total); err != nil {
		return result, err
	}
	rows, err := s.db.Query(ctx, `SELECT r.id,r.revision,r.document,r.document_sha256,r.published_by,COALESCE(u.name,''),r.published_at FROM layout_revisions r LEFT JOIN users u ON u.id=r.published_by WHERE r.layout_id=$1 ORDER BY r.revision DESC LIMIT $2 OFFSET $3`, id, pageSize, (page-1)*pageSize)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var item Revision
		var raw []byte
		item.LayoutID = id
		if err = rows.Scan(&item.ID, &item.Revision, &raw, &item.DocumentSHA256, &item.PublishedBy, &item.PublishedByName, &item.PublishedAt); err != nil {
			return result, err
		}
		if err = json.Unmarshal(raw, &item.Document); err != nil {
			return result, err
		}
		result.Items = append(result.Items, item)
	}
	if result.Total == 0 {
		var exists bool
		if err = s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM layouts WHERE id=$1 AND deleted_at IS NULL)`, id).Scan(&exists); err != nil {
			return result, err
		}
		if !exists {
			return result, ErrNotFound
		}
	}
	return result, rows.Err()
}

func (s *Service) GetRevision(ctx context.Context, layoutID, revisionID uuid.UUID) (Revision, error) {
	var result Revision
	var raw []byte
	result.ID = revisionID
	result.LayoutID = layoutID
	err := s.db.QueryRow(ctx, `SELECT r.revision,r.document,r.document_sha256,r.published_by,COALESCE(u.name,''),r.published_at FROM layout_revisions r LEFT JOIN users u ON u.id=r.published_by WHERE r.id=$1 AND r.layout_id=$2`, revisionID, layoutID).Scan(&result.Revision, &raw, &result.DocumentSHA256, &result.PublishedBy, &result.PublishedByName, &result.PublishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Revision{}, ErrNotFound
	}
	if err != nil {
		return Revision{}, err
	}
	err = json.Unmarshal(raw, &result.Document)
	return result, err
}

func (s *Service) Restore(ctx context.Context, id, revisionID, userID uuid.UUID, expected int64) (Layout, error) {
	revision, err := s.GetRevision(ctx, id, revisionID)
	if err != nil {
		return Layout{}, err
	}
	return s.saveDraft(ctx, id, userID, expected, revision.Document, false)
}

// Copy says what a duplicate becomes. The zero value is a copy of the same kind
// with a derived name.
type Copy struct {
	Name string
	// Template makes a template from a Layout, or a Layout from a template.
	Template *bool
}

func (s *Service) Duplicate(ctx context.Context, id, userID uuid.UUID, into Copy) (Layout, error) {
	source, err := s.Get(ctx, id)
	if err != nil {
		return Layout{}, err
	}
	name, template := into.Name, source.IsTemplate
	if strings.TrimSpace(name) == "" {
		name = source.Name + " copy"
	}
	if into.Template != nil {
		template = *into.Template
	}
	copy, err := s.Create(ctx, userID, name, source.Description, source.Orientation, source.CanvasWidth, source.CanvasHeight)
	if err != nil {
		return Layout{}, err
	}
	if _, err = s.saveDraft(ctx, copy.ID, userID, copy.DraftRevision, source.Draft, false); err != nil {
		return Layout{}, err
	}
	// The draft is the same, so its picture is too.
	if _, err = s.db.Exec(ctx, `UPDATE layouts copy SET is_template=$3,preview_image=source.preview_image,preview_content_type=source.preview_content_type,preview_width=source.preview_width,preview_height=source.preview_height,preview_updated_at=source.preview_updated_at,preview_capture_version=source.preview_capture_version FROM layouts source WHERE copy.id=$1 AND source.id=$2 AND source.draft_revision=$4`, copy.ID, id, template, source.DraftRevision); err != nil {
		return Layout{}, err
	}
	return s.Get(ctx, copy.ID)
}

func (s *Service) Delete(ctx context.Context, id, userID uuid.UUID) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Lock the row first so the use check and the delete see one state; Quick
	// Present takes a share lock on the same row before it inserts.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM layouts WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, id); err != nil {
		return err
	}
	var inUse bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM screen_playlist_assignments WHERE layout_id=$1) OR EXISTS(SELECT 1 FROM screen_group_playlist_assignments WHERE layout_id=$1) OR EXISTS(SELECT 1 FROM schedules WHERE layout_id=$1 AND deleted_at IS NULL) OR EXISTS(SELECT 1 FROM playlist_items WHERE layout_id=$1) OR EXISTS(SELECT 1 FROM presentation_overrides WHERE content_type='layout' AND content_id=$1 AND stopped_at IS NULL AND (expires_at IS NULL OR expires_at>now()))`, id).Scan(&inUse); err != nil {
		return err
	}
	if inUse {
		return ErrInUse
	}
	command, err := tx.Exec(ctx, `UPDATE layouts SET deleted_at=now(),updated_by=$1,updated_at=now() WHERE id=$2 AND deleted_at IS NULL`, userID, id)
	if err != nil {
		return err
	}
	if command.RowsAffected() == 0 {
		return ErrNotFound
	}
	if err = insertAuditTx(ctx, tx, userID, "layout.deleted", id); err != nil {
		return err
	}
	var changes []manifestchanges.Change
	transactionalUsed := false
	if transactional, ok := s.invalidator.(TransactionalManifestInvalidator); ok {
		transactionalUsed = true
		changes, err = transactional.LayoutChangedInTx(ctx, tx, id, "layout.deleted")
		if err != nil {
			return err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	if transactionalUsed {
		s.invalidator.(TransactionalManifestInvalidator).NotifyManifestChanges(changes)
	} else if s.invalidator != nil {
		if err := s.invalidator.LayoutChanged(ctx, id, "layout.deleted"); err != nil {
			return err
		}
	}
	return nil
}

// DraftDependencies lists what the Layout's current draft references.
func (s *Service) DraftDependencies(ctx context.Context, id uuid.UUID) ([]Dependency, error) {
	return s.draftDependencies(ctx, id)
}

func (s *Service) draftDependencies(ctx context.Context, id uuid.UUID) ([]Dependency, error) {
	rows, err := s.db.Query(ctx, `SELECT dependency_type,dependency_id FROM layout_draft_dependencies WHERE layout_id=$1 ORDER BY dependency_type,dependency_id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []Dependency{}
	for rows.Next() {
		var item Dependency
		if err = rows.Scan(&item.Type, &item.ID); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}
func (s *Service) replaceDraftDependencies(ctx context.Context, tx pgx.Tx, id uuid.UUID, deps []Dependency) error {
	if _, err := tx.Exec(ctx, `DELETE FROM layout_draft_dependencies WHERE layout_id=$1`, id); err != nil {
		return err
	}
	for _, dep := range deps {
		if _, err := tx.Exec(ctx, `INSERT INTO layout_draft_dependencies(layout_id,dependency_type,dependency_id)VALUES($1,$2,$3)`, id, dep.Type, dep.ID); err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) validateDependencies(ctx context.Context, deps []Dependency) error {
	return s.validateDependencyQuery(ctx, s.db, deps)
}
func (s *Service) validatePlaybackLimitsTx(ctx context.Context, tx pgx.Tx, document Document) error {
	return ValidatePlaybackLimits(ctx, tx, document, s.definitions)
}

// ValidatePlaybackLimits is shared by publication and assignment readiness.
// A Playlist can acquire another video-capable item after its Layout publishes.
func ValidatePlaybackLimits(ctx context.Context, tx queryer, document Document, definitions contentdefs.Catalogs) error {
	remoteProviders := []string{"youtube"}
	remote := map[string]bool{"youtube": true}
	for _, definition := range definitions.Snapshot().Widgets {
		if definition.Runtime == "web" {
			remoteProviders = append(remoteProviders, definition.ID)
			remote[definition.ID] = true
		}
	}
	videoCapable, audioEmitting, youtubePlacements := 0, 0, 0
	for _, placement := range document.Placements {
		if !placement.Visible {
			continue
		}
		video, audio := false, false
		switch placement.Type {
		case "asset":
			var assetType string
			if err := tx.QueryRow(ctx, `SELECT type FROM assets WHERE id=$1`, placement.AssetID).Scan(&assetType); err != nil {
				return err
			}
			video = assetType == "video"
			audio = video && (placement.Playback == nil || !placement.Playback.Muted)
		case "widget":
			var provider string
			if err := tx.QueryRow(ctx, `SELECT provider FROM widgets WHERE asset_id=$1`, placement.WidgetID).Scan(&provider); err != nil {
				return err
			}
			video = remote[provider]
			if provider == "youtube" {
				youtubePlacements++
				// The embedded player needs at least 200x200 CSS pixels; the
				// shared Player Runtime refuses smaller YouTube surfaces with a
				// typed error, so authoring rejects them first.
				if placement.Width < 200 || placement.Height < 200 {
					return invalid.New("youtube placements must be at least 200 by 200 pixels")
				}
			}
			muted := false
			if len(placement.Overrides) > 0 {
				var overrides struct {
					Muted *bool `json:"muted"`
				}
				_ = json.Unmarshal(placement.Overrides, &overrides)
				muted = overrides.Muted != nil && *overrides.Muted
			}
			audio = video && !muted
		case "playlistZone":
			if err := ValidatePlaylistZoneItems(ctx, tx, placement.PlaylistID); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `SELECT EXISTS(
				SELECT 1 FROM playlist_items i LEFT JOIN assets a ON a.id=i.asset_id
				LEFT JOIN widgets src ON src.asset_id=a.id
				WHERE i.playlist_id=$1 AND (a.type='video' OR src.provider=ANY($2::text[]))
			)`, placement.PlaylistID, remoteProviders).Scan(&video); err != nil {
				return err
			}
			var youtube bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM playlist_items i JOIN widgets w ON w.asset_id=i.asset_id WHERE i.playlist_id=$1 AND w.provider='youtube')`, placement.PlaylistID).Scan(&youtube); err != nil {
				return err
			}
			if youtube {
				youtubePlacements++
				if placement.Width < 200 || placement.Height < 200 {
					return invalid.New("youtube playlist zones must be at least 200 by 200 pixels")
				}
			}
			audio = video && (placement.Playback == nil || !placement.Playback.Muted)
		}
		if video {
			videoCapable++
		}
		if audio {
			audioEmitting++
		}
	}
	if youtubePlacements > 1 {
		return invalid.New("layout may contain only one visible youtube placement")
	}
	if videoCapable > 1 {
		return invalid.New("layout may contain only one visible video-capable placement or playlist zone")
	}
	if audioEmitting > 1 {
		return invalid.New("layout may contain only one audio-emitting placement or playlist zone")
	}
	return nil
}

// ValidatePlaylistZoneItems rejects Playlist items that the bounded Player
// zone contract cannot project. Keep this check available to assignment
// readiness as well as Layout publication because a Playlist can change later.
// The error names the Playlist and the offending items so an operator can fix
// the content instead of guessing. Widgets use negotiated Player capabilities.
func ValidatePlaylistZoneItems(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, playlistID *uuid.UUID) error {
	if playlistID == nil {
		return invalid.New("playlist zone is missing its playlist")
	}
	var unsupported bool
	if err := q.QueryRow(ctx, `SELECT EXISTS(
		SELECT 1 FROM playlist_items i
		LEFT JOIN assets a ON a.id=i.asset_id
		LEFT JOIN widgets w ON w.asset_id=a.id
		WHERE i.playlist_id=$1 AND (i.layout_id IS NOT NULL OR a.id IS NULL OR a.type NOT IN ('image','video','widget') OR (a.type='widget' AND w.asset_id IS NULL))
	)`, *playlistID).Scan(&unsupported); err != nil {
		return err
	}
	if !unsupported {
		return nil
	}
	return &PlaylistZoneUnsupportedError{Detail: describePlaylistZoneItems(ctx, q, *playlistID)}
}

// PlaylistZoneUnsupportedError is returned when a Layout playlist zone points
// at a Playlist with nested Layouts or unsupported content.
type PlaylistZoneUnsupportedError struct {
	// Detail names the Playlist and its offending items. It can be empty when
	// the lookup that builds it fails; the rule violation stands regardless.
	Detail string
}

func (e *PlaylistZoneUnsupportedError) Error() string {
	message := "Layout playlist zones support images, videos, and supported Widgets; nested Layouts are unsupported"
	if e.Detail == "" {
		return message
	}
	return message + ". " + e.Detail
}

// maxZoneItemsNamed bounds how many offending items an error lists.
const maxZoneItemsNamed = 5

func describePlaylistZoneItems(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, playlistID uuid.UUID) string {
	var name string
	var total int
	var items []byte
	err := q.QueryRow(ctx, `SELECT p.name,
		(SELECT count(*) FROM playlist_items i LEFT JOIN assets a ON a.id=i.asset_id LEFT JOIN widgets w ON w.asset_id=a.id
			WHERE i.playlist_id=p.id AND (i.layout_id IS NOT NULL OR a.id IS NULL OR a.type NOT IN ('image','video','widget') OR (a.type='widget' AND w.asset_id IS NULL))),
		COALESCE((SELECT jsonb_agg(jsonb_build_object('name',x.name,'kind',x.kind) ORDER BY x.position) FROM (
			SELECT i.position, COALESCE(a.name,l.name,'') AS name,
				CASE WHEN i.layout_id IS NOT NULL THEN 'Layout'
					WHEN w.provider='website' THEN 'Website'
					WHEN w.provider='youtube' THEN 'YouTube'
					WHEN a.type='widget' THEN 'Widget'
					ELSE 'Item' END AS kind
			FROM playlist_items i
			LEFT JOIN assets a ON a.id=i.asset_id
			LEFT JOIN layouts l ON l.id=i.layout_id
			LEFT JOIN widgets w ON w.asset_id=a.id
			WHERE i.playlist_id=p.id AND (i.layout_id IS NOT NULL OR a.id IS NULL OR a.type NOT IN ('image','video','widget') OR (a.type='widget' AND w.asset_id IS NULL))
			ORDER BY i.position LIMIT `+strconv.Itoa(maxZoneItemsNamed)+`) x),'[]'::jsonb)
		FROM playlists p WHERE p.id=$1`, playlistID).Scan(&name, &total, &items)
	if err != nil {
		return ""
	}
	var named []struct {
		Name string `json:"name"`
		Kind string `json:"kind"`
	}
	if json.Unmarshal(items, &named) != nil || len(named) == 0 {
		return ""
	}
	parts := make([]string, 0, len(named))
	for _, item := range named {
		if item.Name == "" {
			parts = append(parts, item.Kind)
			continue
		}
		parts = append(parts, fmt.Sprintf("%s (%s)", item.Name, item.Kind))
	}
	listed := strings.Join(parts, ", ")
	if total > len(named) {
		listed += fmt.Sprintf(", and %d more", total-len(named))
	}
	return fmt.Sprintf("Playlist %q contains items a zone cannot play: %s. Remove unsupported entries from the Playlist. Nested Layouts must play as root content.", name, listed)
}

// validateStructuredBindingsTx checks that each custom text binding references an existing
// Data Source that can supply its value. Unlike Widgets, a bound Data Source is NOT placed in
// the Layout; the binding references it directly by dataSourceId.
func (s *Service) validateStructuredBindingsTx(ctx context.Context, tx pgx.Tx, document Document) error {
	for _, placement := range document.Placements {
		if placement.Primitive == nil || placement.Primitive.Binding == nil {
			continue
		}
		binding := placement.Primitive.Binding
		var provider string
		if err := tx.QueryRow(ctx, `SELECT provider FROM data_sources WHERE id=$1 AND deleted_at IS NULL`, binding.DataSourceID).Scan(&provider); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return invalid.New("structured binding references an unknown data Source")
			}
			return err
		}
		if provider == "csv" || provider == "json" {
			continue
		}
		// An ordinary binding reads the first record, or the values of a Data
		// Source without records. Each installed Data Source has one of them.
		if binding.Record == "" {
			usable := s.knownDataSource(provider)
			// A bundled plugin's feed is not in the content catalog, so its
			// plugin decides.
			if owner, feed := plugins.BundledFeedOwner(provider); !usable && feed {
				installed, err := plugins.InstalledSet(ctx, tx)
				if err != nil {
					return err
				}
				usable = installed[owner]
			}
			if !usable {
				return invalid.New("a layout text or group uses a Data Source whose plugin is not installed")
			}
			continue
		}
		// A details page shows a record that a Widget lists.
		if !s.suppliesRecords(provider) {
			return invalid.New("a layout text that shows a selected record requires a Data Source that supplies records")
		}
	}
	return nil
}

func (s *Service) validateDependenciesTx(ctx context.Context, tx pgx.Tx, deps []Dependency) error {
	return s.validateDependencyQuery(ctx, tx, deps)
}

type queryer interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func (s *Service) validateDependencyQuery(ctx context.Context, q queryer, deps []Dependency) error {
	for _, dep := range deps {
		var valid bool
		switch dep.Type {
		case "widget":
			err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM assets a JOIN widgets s ON s.asset_id=a.id WHERE a.id=$1 AND a.deleted_at IS NULL AND a.processing_status='ready' FOR SHARE OF a)`, dep.ID).Scan(&valid)
			if err != nil {
				return err
			}
		case "data_source":
			err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM data_sources WHERE id=$1 AND deleted_at IS NULL FOR SHARE)`, dep.ID).Scan(&valid)
			if err != nil {
				return err
			}
		case "asset":
			err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM assets WHERE id=$1 AND deleted_at IS NULL AND processing_status='ready')`, dep.ID).Scan(&valid)
			if err != nil {
				return err
			}
		case "playlist":
			err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM playlists WHERE id=$1 AND deleted_at IS NULL FOR SHARE)`, dep.ID).Scan(&valid)
			if err != nil {
				return err
			}
		case "font":
			// FOR SHARE serializes with a font library deletion, which locks
			// the family row FOR UPDATE before it checks Layout references.
			err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM font_families WHERE id=$1 AND deleted_at IS NULL FOR SHARE)`, dep.ID).Scan(&valid)
			if err != nil {
				return err
			}
		default:
			return invalid.New("layout dependency type is invalid")
		}
		if !valid {
			return invalid.Errorf("layout %s dependency %s is unavailable", dep.Type, dep.ID)
		}
	}
	return nil
}
func (s *Service) audit(ctx context.Context, userID uuid.UUID, action string, id uuid.UUID) error {
	_, err := s.db.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id)VALUES($1,$2,$3,'layout',$4)`, uuid.New(), userID, action, id.String())
	return err
}
func insertAuditTx(ctx context.Context, tx pgx.Tx, userID uuid.UUID, action string, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `INSERT INTO audit_logs(id,user_id,action,resource_type,resource_id)VALUES($1,$2,$3,'layout',$4)`, uuid.New(), userID, action, id.String())
	return err
}
