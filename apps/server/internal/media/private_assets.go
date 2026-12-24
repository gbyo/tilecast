package media

import (
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// defaultPrivateAssetMaxBytes bounds a private plugin asset when no media upload limit is configured.
const defaultPrivateAssetMaxBytes = 25 << 20

// IngestPrivateAsset creates a dedicated private plugin asset from uploaded
// bytes and stamps it with the owning plugin's identity. Unlike the generic
// upload path it stamps the historical private origin at creation (retained
// from the Forms attachment era; see migration 00106), so the asset can
// never be selected as public Media and never enters a manifest until an
// owning projection references it. The bytes must be an image; other types
// are rejected. Callers reach this through Host.PluginAssets, which binds
// the plugin identity; the owning plugin authorizes the upload against its
// own records first. The audit name stays the Forms one.
func (s *Service) IngestPrivateAsset(ctx context.Context, pluginID string, userID uuid.UUID, filename, declaredMIME string, data []byte) (Asset, error) {
	return s.IngestPluginAsset(ctx, PluginAssetInput{PluginID: pluginID, UserID: &userID, Filename: filename, DeclaredMIME: declaredMIME,
		Data: data, AuditAction: "form.attachment_uploaded"})
}

// PluginAssetInput is one private plugin asset to store.
type PluginAssetInput struct {
	PluginID string
	// UserID is the uploader, or nil for host work such as a feed image.
	UserID       *uuid.UUID
	Filename     string
	DeclaredMIME string
	Data         []byte
	// AuditAction names the audit event of the owner, for example
	// "form.attachment_uploaded" or "plugin.feed.image_imported".
	AuditAction string
}

// IngestPluginAsset is the one private plugin asset ingest: bounded
// bytes, a sniffed image type, generated storage paths, the private origin,
// the owning plugin, and the normal inspection job.
func (s *Service) IngestPluginAsset(ctx context.Context, input PluginAssetInput) (Asset, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Asset{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	assetID, finalKey, err := s.ingestPluginAssetRows(ctx, tx, input)
	if err != nil {
		return Asset{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		// A commit error is ambiguous: the server may have committed before
		// the connection failed. Delete the blob only once the asset row is
		// known to be absent; a committed asset keeps its only original.
		var committed bool
		if checkErr := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM assets WHERE id=$1)`, assetID).Scan(&committed); checkErr != nil {
			return Asset{}, err
		}
		if !committed {
			_ = s.storage.Delete(finalKey)
			return Asset{}, err
		}
	}
	// Internal read: this is the one place that legitimately returns a private plugin asset.
	return s.getAsset(ctx, assetID, true)
}

// StoredPluginAsset is a private plugin asset written in the caller's
// transaction. Discard deletes its blob, and the caller calls it when the
// transaction does not commit.
type StoredPluginAsset struct {
	ID         uuid.UUID
	StorageKey string
}

// IngestPluginAssetTx is IngestPluginAsset inside the caller's transaction,
// so the caller can hold its own locks and rows without a second pooled
// connection. The caller commits, and deletes the blob with
// DiscardPluginAssetBlob when the commit does not happen.
func (s *Service) IngestPluginAssetTx(ctx context.Context, tx pgx.Tx, input PluginAssetInput) (StoredPluginAsset, error) {
	assetID, finalKey, err := s.ingestPluginAssetRows(ctx, tx, input)
	if err != nil {
		return StoredPluginAsset{}, err
	}
	return StoredPluginAsset{ID: assetID, StorageKey: finalKey}, nil
}

// DiscardPluginAssetBlob deletes the blob of an asset whose transaction did
// not commit.
func (s *Service) DiscardPluginAssetBlob(stored StoredPluginAsset) {
	_ = s.storage.Delete(stored.StorageKey)
}

// ingestPluginAssetRows validates the bytes, writes the blob, and inserts the
// asset rows in tx. On an error it removes the blob it wrote.
func (s *Service) ingestPluginAssetRows(ctx context.Context, tx pgx.Tx, input PluginAssetInput) (uuid.UUID, string, error) {
	pluginID, filename, declaredMIME, data := input.PluginID, input.Filename, input.DeclaredMIME, input.Data
	if s.storage == nil {
		return uuid.Nil, "", errors.New("media storage is not configured")
	}
	if strings.TrimSpace(pluginID) == "" || input.AuditAction == "" {
		return uuid.Nil, "", errors.New("private plugin assets need an owning plugin and an audit action")
	}
	if len(data) == 0 {
		return uuid.Nil, "", errors.New("attachment is empty")
	}
	maxBytes := s.cfg.MaxUploadBytes
	if maxBytes <= 0 {
		maxBytes = defaultPrivateAssetMaxBytes
	}
	if int64(len(data)) > maxBytes {
		return uuid.Nil, "", ErrUploadTooLarge
	}
	header := data
	if len(header) > 512 {
		header = data[:512]
	}
	detected, err := DetectType(header)
	if err != nil {
		return uuid.Nil, "", err
	}
	if detected.AssetType != "image" {
		return uuid.Nil, "", errors.New("private plugin assets must be images")
	}
	var organizationID uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT id FROM organization_settings WHERE singleton=TRUE`).Scan(&organizationID); err != nil {
		return uuid.Nil, "", err
	}
	assetID, variantID := uuid.New(), uuid.New()
	finalKey := OriginalKey(assetID, detected.Extension)
	if err := s.storage.WriteAtomic(finalKey, func(w io.Writer) error { _, writeErr := w.Write(data); return writeErr }); err != nil {
		return uuid.Nil, "", err
	}
	cleanup := func(cause error) (uuid.UUID, string, error) {
		_ = s.storage.Delete(finalKey)
		return uuid.Nil, "", cause
	}
	sum := sha256.Sum256(data)
	name := strings.TrimSuffix(filename, filepath.Ext(filename))
	if strings.TrimSpace(name) == "" {
		name = "Attachment"
	}
	if len(name) > 180 {
		name = name[:180]
	}
	now := time.Now().UTC()
	if _, err := tx.Exec(ctx, `INSERT INTO assets (id,organization_id,name,type,original_filename,declared_mime_type,detected_mime_type,sha256,original_size,processing_status,origin,owning_plugin,created_by,created_at,updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued','form_attachment',$10,$11,$12,$12)`,
		assetID, organizationID, name, detected.AssetType, filename, declaredMIME, detected.MIMEType, sum[:], int64(len(data)), pluginID, input.UserID, now); err != nil {
		return cleanup(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO asset_variants (id,asset_id,kind,storage_provider,storage_key,mime_type,file_size,sha256)
		VALUES ($1,$2,'original','local',$3,$4,$5,$6)`, variantID, assetID, finalKey, detected.MIMEType, int64(len(data)), sum[:]); err != nil {
		return cleanup(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO media_jobs (id,asset_id,kind,status) VALUES ($1,$2,'inspect_asset','queued')`, uuid.New(), assetID); err != nil {
		return cleanup(err)
	}
	if _, err := tx.Exec(ctx, `INSERT INTO audit_logs (id,user_id,action,resource_type,resource_id,metadata)
		VALUES ($1,$2,$5,'asset',$3,jsonb_build_object('filename',$4::text,'pluginId',$6::text))`, uuid.New(), input.UserID, assetID.String(), filename, input.AuditAction, pluginID); err != nil {
		return cleanup(err)
	}
	return assetID, finalKey, nil
}

// PrivateAssetDelivery returns a servable file for one owning plugin's
// private asset, choosing the best available variant (a generated
// thumbnail/poster/playback rendition when present, otherwise the original
// upload). Unlike Preview/PlaybackPreview it does not require the asset to
// have finished asynchronous processing, so an image is servable immediately
// after IngestPrivateAsset. It only ever serves the calling plugin's own
// private assets; the owning plugin authorizes the requesting user against
// its own records before calling this.
func (s *Service) PrivateAssetDelivery(ctx context.Context, pluginID string, assetID uuid.UUID) (Delivery, error) {
	if s.storage == nil {
		return Delivery{}, errors.New("media storage is not configured")
	}
	d := Delivery{AssetID: assetID}
	var key string
	err := s.db.QueryRow(ctx, `SELECT v.id,v.storage_key,v.mime_type,v.file_size,encode(v.sha256,'hex')
		FROM asset_variants v JOIN assets a ON a.id=v.asset_id
		WHERE a.id=$1 AND a.deleted_at IS NULL AND a.origin='form_attachment' AND a.owning_plugin=$2 AND v.deleted_at IS NULL
		ORDER BY CASE v.kind WHEN 'thumbnail' THEN 0 WHEN 'poster' THEN 1 WHEN 'playback' THEN 2 WHEN 'original' THEN 3 ELSE 4 END
		LIMIT 1`, assetID, pluginID).Scan(&d.VariantID, &key, &d.MIMEType, &d.Size, &d.HashHex)
	if errors.Is(err, pgx.ErrNoRows) {
		return Delivery{}, ErrVariantUnavailable
	}
	if err != nil {
		return Delivery{}, err
	}
	d.Path, err = s.storage.Path(key)
	return d, err
}

// SoftDeletePrivateAsset soft-deletes one owning plugin's private asset and
// queues its storage cleanup. It refuses to touch anything other than a
// private asset owned by the calling plugin, so it can never remove a Media
// library item or another plugin's upload. Removing a nonexistent or
// already-deleted attachment is a no-op.
func (s *Service) SoftDeletePrivateAsset(ctx context.Context, pluginID string, assetID uuid.UUID) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err := s.softDeletePrivateAssetTx(ctx, tx, pluginID, assetID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) softDeletePrivateAssetTx(ctx context.Context, tx pgx.Tx, pluginID string, assetID uuid.UUID) error {
	var origin string
	var owner *string
	err := tx.QueryRow(ctx, `SELECT origin,owning_plugin FROM assets WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, assetID).Scan(&origin, &owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if origin != "form_attachment" || owner == nil || *owner != pluginID {
		return errors.New("asset is not a private asset of this plugin")
	}
	if _, err := tx.Exec(ctx, `UPDATE assets SET processing_status='deleting',deleted_at=now(),updated_at=now() WHERE id=$1`, assetID); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO media_jobs(id,asset_id,kind,status) VALUES($1,$2,'delete_asset_files','queued') ON CONFLICT DO NOTHING`, uuid.New(), assetID)
	return err
}

// Private plugin-managed attachments live here because core owns bytes,
// storage, processing, and delivery. The owning plugin authorizes every call
// against its own records through Host.PluginAssets and owns replacement
// semantics; this file never learns workflow permissions.
//
// The Form Data Source provider itself (stored configuration shape,
// normalization, field discovery) is contributed by the Forms plugin. The
// "form_records" adapter resolves through that contribution, so generic
// paths never name the provider.
