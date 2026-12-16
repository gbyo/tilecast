package httpapi

import (
	"errors"
	"net/http"
	"os"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/sandbox"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// previewFramePolicy is the response Content-Security-Policy for
// sandboxed Widget frame documents. The document runs external code,
// so the policy sandboxes it to an opaque origin even when opened
// top-level: no allow-same-origin, no network, no workers, no forms.
// Scripts and styles are inline by design (the bootstrap plus the
// verified bundle); the bundle interpolation escapes script closers,
// and the iframe element repeats the sandbox flags as defense in depth.
//
// Image, media, and font sources are data: and blob: only. Studio reads
// each granted preview URI in its own document and sends the bytes over
// the bridge, so the frame holds object URLs it minted itself and cannot
// make any request. Any user who can read a Widget, Playlist, or Layout
// can open a preview, so this policy, not the route's capability, is
// the containment.
const previewFramePolicy = "sandbox allow-scripts; default-src 'none'; " +
	"script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
	"img-src data: blob:; media-src data: blob:; font-src data: blob:; " +
	"connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';"

// previewWidgetFrame serves one installed Widget contribution's
// sandboxed frame document to Studio: the generated bootstrap with
// the verified bundle interpolated. Dashboard sessions carry the
// request (the sandboxed frame cannot hold credentials), so this
// stays a plain authenticated GET beside the device-authenticated
// player bundle endpoint. Unknown packages and missing bundles share
// one 404, mirroring the player endpoint.
func (s *server) previewWidgetFrame(w http.ResponseWriter, r *http.Request) {
	packageID := chi.URLParam(r, "packageId")
	widgetID := chi.URLParam(r, "widgetId")
	if !packagemanifest.ValidPackageID(packageID) || !validNestedWidgetID(widgetID) {
		writeError(w, http.StatusNotFound, "package_widget_unavailable", "The requested Widget bundle is unavailable.")
		return
	}
	bundle, err := s.packages.WidgetBundle(r.Context(), packageID, widgetID)
	if err != nil {
		if errors.Is(err, installer.ErrNotFound) {
			writeError(w, http.StatusNotFound, "package_widget_unavailable", "The requested Widget bundle is unavailable.")
			return
		}
		s.writePackageError(w, r, err)
		return
	}
	raw, err := os.ReadFile(bundle.Path)
	if err != nil || len(raw) == 0 || int64(len(raw)) > packages.MaxWidgetPayloadBytes {
		writeError(w, http.StatusNotFound, "package_widget_unavailable", "The requested Widget bundle is unavailable.")
		return
	}
	writePreviewFrame(w, string(raw))
}

// packageWidgetGalleryImage serves one installed Widget contribution's
// gallery image. The package's verified content supplies the bytes and the
// Server has decoded them as a still WebP, so no package chooses a response
// type. Unknown packages and missing images share one 404.
func (s *server) packageWidgetGalleryImage(w http.ResponseWriter, r *http.Request) {
	packageID := chi.URLParam(r, "packageId")
	widgetID := chi.URLParam(r, "widgetId")
	if !packagemanifest.ValidPackageID(packageID) || !validNestedWidgetID(widgetID) {
		writeError(w, http.StatusNotFound, "package_widget_unavailable", "The requested Widget image is unavailable.")
		return
	}
	image, err := s.packages.WidgetGalleryImage(r.Context(), packageID, widgetID)
	if err != nil {
		if errors.Is(err, installer.ErrNotFound) {
			writeError(w, http.StatusNotFound, "package_widget_unavailable", "The requested Widget image is unavailable.")
			return
		}
		s.writePackageError(w, r, err)
		return
	}
	writePackageGalleryImage(w, image.Body)
}

func writePackageGalleryImage(w http.ResponseWriter, body []byte) {
	w.Header().Set("Content-Type", "image/webp")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// The catalog's address carries the image hash.
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

// writePreviewFrame assembles one verified bundle into its frame
// document and serves it with the sandbox response policy. The global
// middleware denies framing and locks the dashboard policy; the
// preview frame replaces both. X-Frame-Options stays as a legacy
// layer for engines without frame-ancestors.
func writePreviewFrame(w http.ResponseWriter, bundle string) {
	document, err := sandbox.Assemble(bundle)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "frame_unavailable", "The Widget preview frame is unavailable.")
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", previewFramePolicy)
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(document))
}
