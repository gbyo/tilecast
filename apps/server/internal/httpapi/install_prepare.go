package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

// Setup preparation states. A new installation has an empty release cache,
// so setup asks the Server to fetch the newest Stable Player for the chosen
// device instead of sending the person to the release library.
const (
	preparationReady       = "ready"
	preparationPreparing   = "preparing"
	preparationIdle        = "idle"
	preparationFailed      = "failed"
	preparationUnavailable = "unavailable"
)

type setupPreparation struct {
	State           string     `json:"state"`
	ReleaseID       *uuid.UUID `json:"releaseId,omitempty"`
	VersionName     string     `json:"versionName,omitempty"`
	DownloadedBytes int64      `json:"downloadedBytes"`
	SizeBytes       int64      `json:"sizeBytes"`
}

type setupDevice struct {
	PlayerFamily string `json:"playerFamily"`
	Architecture string `json:"architecture"`
}

func writeSetupDeviceError(w http.ResponseWriter) {
	writeError(w, http.StatusBadRequest, "invalid_setup_device", "Choose Android, Windows or Tilecast Edge, with x86_64 or aarch64 for Windows and Edge.")
}

// setupPlayerPreparation reports progress without starting a download.
func (s *server) setupPlayerPreparation(w http.ResponseWriter, r *http.Request) {
	device := setupDevice{PlayerFamily: r.URL.Query().Get("playerFamily"), Architecture: r.URL.Query().Get("architecture")}
	if !updates.ValidSetupDevice(device.PlayerFamily, device.Architecture) {
		writeSetupDeviceError(w)
		return
	}
	result, err := s.setupPreparationState(r.Context(), device, false)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

// prepareSetupPlayer fetches the release list when it has no candidate and
// starts caching the newest Stable release for the device. Caching verifies
// the signed manifest and artifact exactly as the release library does.
func (s *server) prepareSetupPlayer(w http.ResponseWriter, r *http.Request) {
	var device setupDevice
	if err := decodeJSONLimit(w, r, &device, 4<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", err.Error())
		return
	}
	if !updates.ValidSetupDevice(device.PlayerFamily, device.Architecture) {
		writeSetupDeviceError(w)
		return
	}
	result, err := s.setupPreparationState(r.Context(), device, true)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

func (s *server) setupPreparationState(ctx context.Context, device setupDevice, start bool) (setupPreparation, error) {
	ready, err := s.updates.SetupReady(ctx, device.PlayerFamily, device.Architecture)
	if err != nil || ready {
		return setupPreparation{State: preparationReady}, err
	}
	candidate, err := s.updates.LatestSetupCandidate(ctx, device.PlayerFamily, device.Architecture)
	if errors.Is(err, updates.ErrNoSetupCandidate) && start && s.updates.ManifestKeyConfigured() {
		// The release list is read on demand. A failed check, for example on
		// an offline installation, leaves no candidate.
		checkCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
		_ = s.updates.Check(checkCtx)
		cancel()
		candidate, err = s.updates.LatestSetupCandidate(ctx, device.PlayerFamily, device.Architecture)
	}
	if errors.Is(err, updates.ErrNoSetupCandidate) {
		return setupPreparation{State: preparationUnavailable}, nil
	}
	if err != nil {
		return setupPreparation{}, err
	}
	result := setupPreparation{ReleaseID: &candidate.ID, VersionName: candidate.VersionName, SizeBytes: candidate.SizeBytes}
	switch {
	case candidate.CacheStatus == "downloading" && !candidate.Abandoned:
		result.State = preparationPreparing
		result.DownloadedBytes = candidate.DownloadedBytes
	case start && s.updates.ManifestKeyConfigured() && s.startPlayerReleaseCache(ctx, candidate.ID):
		result.State = preparationPreparing
	// A download the Server stopped during can be retried, so it fails.
	case candidate.Abandoned || candidate.VerificationStatus == "failed" || candidate.CacheStatus == "failed":
		result.State = preparationFailed
	default:
		result.State = preparationIdle
	}
	return result, nil
}
