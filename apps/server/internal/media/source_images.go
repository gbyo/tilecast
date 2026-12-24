package media

import (
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Feed pictures. A feed Data Source with downloadImages stores the pictures its
// first records name, so Players show them offline and never contact the
// publisher. Each picture is a private asset: it is never in the Media library,
// and a Player may fetch it only while data_source_images names it.
const (
	// sourceImageLimit is the most pictures one Data Source keeps current. It
	// equals the media references one Widget may carry.
	sourceImageLimit   = 16
	sourceImageWorkers = 4
	// sourceImageBudget bounds the downloads of one refresh. The refresh
	// worker is shared, so a slow publisher waits for the next refresh.
	sourceImageBudget     = 20 * time.Second
	sourceImageQuotaBytes = 256 << 20
	sourceImageRetryAfter = 6 * time.Hour
	sourceImageGrace      = 24 * time.Hour
	// sourceImageRecheck is the soonest a refresh looks again for pictures that
	// media processing has not checked yet. It downloads the feed again, so the
	// configured minimum refresh applies when that is longer.
	sourceImageRecheck = 30
	// sourceImageCollection is how often unused pictures are discarded.
	sourceImageCollection = time.Hour
	sourceImageOwner      = "tilecast.data_sources"
)

// attachSourceImages names a stored picture on each of the first records that has
// one, and downloads the missing ones. pending reports pictures that exist but
// are not processed yet. A picture that cannot be stored leaves its record
// without one; it never fails the refresh.
func (s *Service) attachSourceImages(ctx context.Context, sourceID uuid.UUID, records []StructuredRecord) (pending bool, err error) {
	type image struct {
		key     [32]byte
		address string
	}
	wanted := []image{}
	seen := map[[32]byte]bool{}
	for _, record := range records {
		key := sha256.Sum256([]byte(record.ImageURL))
		if record.ImageURL == "" || len(record.ImageURL) > 2048 || seen[key] || len(wanted) >= sourceImageLimit {
			continue
		}
		seen[key] = true
		wanted = append(wanted, image{key: key, address: record.ImageURL})
	}
	keys := make([][]byte, len(wanted))
	for index := range wanted {
		keys[index] = wanted[index].key[:]
	}
	if _, err := s.db.Exec(ctx, `UPDATE data_source_images SET orphaned_at=CASE WHEN url_sha256=ANY($2) THEN NULL ELSE COALESCE(orphaned_at,now()) END
		WHERE data_source_id=$1`, sourceID, keys); err != nil {
		return false, err
	}
	known, err := s.sourceImageStates(ctx, sourceID)
	if err != nil {
		return false, err
	}

	fetchContext, cancel := context.WithTimeout(ctx, sourceImageBudget)
	defer cancel()
	var group sync.WaitGroup
	var storeMutex sync.Mutex
	var storeErrors []error
	slots := make(chan struct{}, sourceImageWorkers)
	for _, item := range wanted {
		if state, ok := known[item.key]; ok && !state.retry {
			continue
		}
		group.Add(1)
		go func() {
			defer group.Done()
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
			case <-fetchContext.Done():
				return
			}
			data, code := s.fetchSourceImage(fetchContext, item.address)
			if fetchContext.Err() != nil {
				// The refresh ran out of time; that says nothing about the picture.
				return
			}
			if storeErr := s.storeSourceImage(ctx, sourceID, item.key, data, code); storeErr != nil {
				storeMutex.Lock()
				storeErrors = append(storeErrors, storeErr)
				storeMutex.Unlock()
			}
		}()
	}
	group.Wait()

	pending, err = s.nameSourceImages(ctx, sourceID, records)
	return pending, errors.Join(append(storeErrors, err)...)
}

// nameSourceImages names the stored, processed picture of each record that has
// one. It downloads nothing. pending reports pictures still in processing.
func (s *Service) nameSourceImages(ctx context.Context, sourceID uuid.UUID, records []StructuredRecord) (pending bool, err error) {
	known, err := s.sourceImageStates(ctx, sourceID)
	if err != nil {
		return false, err
	}
	for index := range records {
		if records[index].ImageURL == "" {
			continue
		}
		state, ok := known[sha256.Sum256([]byte(records[index].ImageURL))]
		if !ok || state.asset == uuid.Nil {
			continue
		}
		if state.ready {
			records[index].ImageAssetID = state.asset.String()
		} else if !state.failed {
			pending = true
		}
	}
	return pending, nil
}

// IsSourceImage reports whether a live Data Source keeps the asset as a feed
// picture. Access to it then follows access to Data Sources, not to Media.
func (s *Service) IsSourceImage(ctx context.Context, assetID uuid.UUID) (bool, error) {
	var found bool
	err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM data_source_images i JOIN data_sources d ON d.id=i.data_source_id WHERE i.asset_id=$1 AND d.deleted_at IS NULL)`, assetID).Scan(&found)
	return found, err
}

type sourceImageState struct {
	asset  uuid.UUID
	ready  bool
	failed bool
	retry  bool
}

func (s *Service) sourceImageStates(ctx context.Context, sourceID uuid.UUID) (map[[32]byte]sourceImageState, error) {
	rows, err := s.db.Query(ctx, `SELECT i.url_sha256,i.asset_id,COALESCE(a.processing_status='ready',FALSE),COALESCE(a.processing_status='failed' OR a.deleted_at IS NOT NULL,FALSE),
		(i.asset_id IS NULL OR a.deleted_at IS NOT NULL OR a.processing_status='failed') AND i.attempted_at<now()-make_interval(secs => $2)
		FROM data_source_images i LEFT JOIN assets a ON a.id=i.asset_id WHERE i.data_source_id=$1 AND i.orphaned_at IS NULL`, sourceID, sourceImageRetryAfter.Seconds())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	states := map[[32]byte]sourceImageState{}
	for rows.Next() {
		var key []byte
		var asset *uuid.UUID
		var state sourceImageState
		if err := rows.Scan(&key, &asset, &state.ready, &state.failed, &state.retry); err != nil {
			return nil, err
		}
		if asset != nil {
			state.asset = *asset
		}
		states[[32]byte(key)] = state
	}
	return states, rows.Err()
}

// sourceImageAddress is the shape of a picture address: HTTPS, a DNS name or an
// IP literal, an optional port, and no user info, fragment or whitespace.
// validateSourceURL then applies the port and network rules.
var sourceImageAddress = regexp.MustCompile(`^https://(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?(?:[/?][^\s#]*)?$`)

// fetchSourceImage downloads one picture over HTTPS with the address rules of
// every other source request, and returns a stable code when it cannot.
func (s *Service) fetchSourceImage(ctx context.Context, address string) ([]byte, string) {
	if !sourceImageAddress.MatchString(address) {
		return nil, "address_refused"
	}
	target, err := s.validateSourceURL(ctx, address)
	if err != nil || target.Scheme != "https" {
		return nil, "address_refused"
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, "address_refused"
	}
	request.Header.Set("Accept", "image/webp,image/png,image/jpeg,image/gif")
	request.Header.Set("User-Agent", "Tilecast-Source-Refresh/1")
	client := s.sourceHTTPClient()
	if transport, ok := client.Transport.(*http.Transport); ok && s.imageTLS != nil {
		transport.TLSClientConfig = s.imageTLS
	}
	checkRedirect := client.CheckRedirect
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if next.URL.Scheme != "https" {
			return errors.New("a picture redirect must stay on HTTPS")
		}
		return checkRedirect(next, via)
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, "fetch_failed"
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, "fetch_failed"
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, RemoteImageMaxBytes+1))
	if err != nil {
		return nil, "fetch_failed"
	}
	switch err := CheckRemoteImage(data); {
	case errors.Is(err, ErrRemoteImageTooLarge):
		return nil, "image_too_large"
	case err != nil:
		return nil, "invalid_image"
	}
	return data, ""
}

// storeSourceImage records one download: a private asset, or the reason there is
// none. The Data Source row lock serializes the quota sum with other downloads.
func (s *Service) storeSourceImage(ctx context.Context, sourceID uuid.UUID, key [32]byte, data []byte, code string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var live bool
	err = tx.QueryRow(ctx, `SELECT TRUE FROM data_sources WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, sourceID).Scan(&live)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	// Media processing gave up on the picture that this download replaces.
	var replaced *uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT asset_id FROM data_source_images WHERE data_source_id=$1 AND url_sha256=$2`, sourceID, key[:]).Scan(&replaced); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if code == "" {
		var used int64
		if err := tx.QueryRow(ctx, `SELECT COALESCE(SUM(byte_size),0) FROM data_source_images WHERE data_source_id=$1 AND url_sha256<>$2`, sourceID, key[:]).Scan(&used); err != nil {
			return err
		}
		if used+int64(len(data)) > sourceImageQuotaBytes {
			code = "quota_exceeded"
		}
	}
	var asset *uuid.UUID
	var stored StoredPluginAsset
	var failure *string
	size := 0
	if code == "" {
		stored, err = s.IngestPluginAssetTx(ctx, tx, PluginAssetInput{PluginID: sourceImageOwner, Filename: "feed-picture", Data: data, AuditAction: "data_source.image_stored"})
		if err != nil {
			return err
		}
		asset, size = &stored.ID, len(data)
	} else {
		failure = &code
	}
	_, err = tx.Exec(ctx, `INSERT INTO data_source_images(data_source_id,url_sha256,asset_id,byte_size,failure_code) VALUES($1,$2,$3,$4,$5)
		ON CONFLICT (data_source_id,url_sha256) DO UPDATE SET asset_id=EXCLUDED.asset_id,byte_size=EXCLUDED.byte_size,failure_code=EXCLUDED.failure_code,attempted_at=now(),orphaned_at=NULL`,
		sourceID, key[:], asset, size, failure)
	if err == nil && replaced != nil {
		err = s.softDeletePrivateAssetTx(ctx, tx, sourceImageOwner, *replaced)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil && asset != nil {
		// A commit error is ambiguous: keep the file when its row exists.
		var committed bool
		if checkErr := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM assets WHERE id=$1)`, stored.ID).Scan(&committed); checkErr == nil && !committed {
			s.DiscardPluginAssetBlob(stored)
		}
	}
	return err
}

// CollectSourceImages discards the pictures no current record has named for a
// day, and those of a deleted Data Source. It reports how many it discarded.
func (s *Service) CollectSourceImages(ctx context.Context) (int, error) {
	if _, err := s.db.Exec(ctx, `UPDATE data_source_images i SET orphaned_at=now() FROM data_sources d
		WHERE d.id=i.data_source_id AND i.orphaned_at IS NULL
		  AND (d.deleted_at IS NOT NULL OR NOT COALESCE((d.configuration->>'downloadImages')::boolean,FALSE))`); err != nil {
		return 0, err
	}
	if _, err := s.db.Exec(ctx, `DELETE FROM data_source_images WHERE orphaned_at<=now()-make_interval(secs => $1) AND asset_id IS NULL`, sourceImageGrace.Seconds()); err != nil {
		return 0, err
	}
	rows, err := s.db.Query(ctx, `SELECT data_source_id,url_sha256,asset_id FROM data_source_images WHERE orphaned_at<=now()-make_interval(secs => $1) LIMIT 200`, sourceImageGrace.Seconds())
	if err != nil {
		return 0, err
	}
	type orphan struct {
		source, asset uuid.UUID
		key           []byte
	}
	orphans, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (orphan, error) {
		var item orphan
		return item, row.Scan(&item.source, &item.key, &item.asset)
	})
	if err != nil {
		return 0, err
	}
	discarded := 0
	for _, item := range orphans {
		removed := false
		err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			// A refresh on another Server can name the picture again after the
			// query above. The delete locks the row and checks that it did not.
			tag, err := tx.Exec(ctx, `DELETE FROM data_source_images WHERE data_source_id=$1 AND url_sha256=$2 AND asset_id=$3
				AND orphaned_at<=now()-make_interval(secs => $4)`, item.source, item.key, item.asset, sourceImageGrace.Seconds())
			if err != nil || tag.RowsAffected() == 0 {
				return err
			}
			removed = true
			return s.softDeletePrivateAssetTx(ctx, tx, sourceImageOwner, item.asset)
		})
		if err != nil {
			return discarded, err
		}
		if removed {
			discarded++
		}
	}
	return discarded, nil
}

// supportsSourceImages reports whether a provider's records carry picture addresses.
func supportsSourceImages(provider string) bool {
	return provider == "rss" || provider == "atom" || provider == "feed"
}
