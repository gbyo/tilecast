package httpapi

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

func (s *server) installableEdgeRelease(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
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
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"releaseId":    release.ID,
		"architecture": release.Architecture,
		"versionName":  release.VersionName,
		"versionCode":  release.VersionCode,
	}})
}

func (s *server) installableEdgeAsset(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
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
		http.ServeContent(w, r, filename, time.Time{}, io.NewSectionReader(file, 0, release.SizeBytes))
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
