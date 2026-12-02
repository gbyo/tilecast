package httpapi

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

// edgeArchiveWriteTimeout bounds a stalled archive transfer, not its total duration.
const edgeArchiveWriteTimeout = 30 * time.Second

type edgeArchiveWriter struct {
	http.ResponseWriter
}

func (w edgeArchiveWriter) Write(p []byte) (int, error) {
	if err := http.NewResponseController(w.ResponseWriter).SetWriteDeadline(time.Now().Add(edgeArchiveWriteTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return 0, err
	}
	return w.ResponseWriter.Write(p)
}

type installableEdgeReleaseData struct {
	ReleaseID    uuid.UUID `json:"releaseId"`
	Architecture string    `json:"architecture"`
	VersionName  string    `json:"versionName"`
	VersionCode  int64     `json:"versionCode"`
}

func (s *server) installableEdgeRelease(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'none'")
	architecture := chi.URLParam(r, "architecture")
	if !updates.EnvelopeArchitectures[architecture] {
		writeError(w, http.StatusBadRequest, "edge_install_architecture_invalid", "Choose x86_64 or aarch64.")
		return
	}
	release, err := s.updates.LatestInstallableEdge(r.Context(), architecture)
	if err != nil {
		s.edgeInstallReleaseError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Data installableEdgeReleaseData `json:"data"`
	}{Data: installableEdgeReleaseData{
		ReleaseID:    release.ID,
		Architecture: release.Architecture,
		VersionName:  release.VersionName,
		VersionCode:  release.VersionCode,
	}})
}

func (s *server) installableEdgeAsset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'none'")
	id, ok := urlUUID(w, r, "releaseId")
	if !ok {
		return
	}
	asset := chi.URLParam(r, "asset")
	if asset != "envelope" && asset != "signature" && asset != "archive" {
		writeError(w, http.StatusNotFound, "edge_install_asset_not_found", "The Edge release asset does not exist.")
		return
	}
	release, err := s.updates.InstallableEdgeByID(r.Context(), id)
	if err != nil {
		s.edgeInstallReleaseError(w, r, err)
		return
	}
	// Only archives are resumable; the signed metadata must be returned intact.
	if asset != "archive" {
		r = r.Clone(r.Context())
		r.Header.Del("Range")
	}
	switch asset {
	case "envelope":
		w.Header().Set("Content-Type", "application/json")
		http.ServeContent(w, r, updates.EdgeManifestName, time.Time{}, bytes.NewReader(release.Envelope))
	case "signature":
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		http.ServeContent(w, r, updates.EdgeManifestName+".sig", time.Time{}, strings.NewReader(release.Signature))
	case "archive":
		file, err := release.OpenArchive()
		if err != nil {
			s.edgeInstallReleaseError(w, r, updates.ErrEdgeInstallReleaseUnavailable)
			return
		}
		defer file.Close()
		filename := updates.EdgeArtifactName(release.VersionName, release.Architecture)
		w.Header().Set("Content-Type", "application/zstd")
		w.Header().Set("ETag", `"sha256-`+release.SHA256+`"`)
		w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
		http.ServeContent(edgeArchiveWriter{w}, r, filename, time.Time{}, io.NewSectionReader(file, 0, release.SizeBytes))
	}
}

func (s *server) edgeInstallReleaseError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, updates.ErrEdgeInstallReleaseUnavailable) {
		writeError(w, http.StatusNotFound, "edge_install_release_not_cached",
			"The verified Stable Edge release is unavailable. Cache a Stable release for this architecture in Settings → Player Updates, then restart the installation.")
		return
	}
	s.internalError(w, r, err)
}
