package httpapi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/sandbox"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

func (s *server) playerPackagePluginFrame(w http.ResponseWriter, r *http.Request) {
	pkg, id := chi.URLParam(r, "packageId"), chi.URLParam(r, "pluginId")
	unavailable := func() {
		writeError(w, http.StatusNotFound, "package_plugin_unavailable", "The requested plugin frame is unavailable.")
	}
	if !packagemanifest.ValidPackageID(pkg) || !validNestedWidgetID(id) || strings.Contains(id, "-") || s.packages == nil {
		unavailable()
		return
	}
	frame, err := s.packages.PluginFrame(r.Context(), pkg, id)
	if err != nil {
		unavailable()
		return
	}
	serveVerifiedPlayerFrame(w, r, frame, sandbox.PluginFramePolicy)
}
