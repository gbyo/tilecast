package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A Managed installation where staff use an HTTPS hostname and Players
// stay on the local network serves both installers. The request Host never
// selects the address.
func TestInstallScriptChoosesBetweenConfiguredAddresses(t *testing.T) {
	s := &server{publicURL: "https://signage.example.org", localPlayerURL: "http://192.168.1.10:8080"}
	for query, want := range map[string]string{
		"":                "https://signage.example.org",
		"?network=public": "https://signage.example.org",
		"?network=local":  "http://192.168.1.10:8080",
	} {
		for _, handler := range []http.HandlerFunc{s.installScript, s.airplayInstallScript, s.presentationNetworkInstallScript} {
			request := httptest.NewRequest(http.MethodGet, "/install.sh"+query, nil)
			request.Host = "attacker.example"
			request.Header.Set("X-Forwarded-Host", "attacker.example")
			request.Header.Set("X-Forwarded-Proto", "http")
			recorder := httptest.NewRecorder()
			handler(recorder, request)
			body := recorder.Body.String()
			if recorder.Code != http.StatusOK || !strings.Contains(body, want) || strings.Contains(body, "attacker.example") {
				t.Fatalf("%q = %d, want %s", query, recorder.Code, want)
			}
		}
	}
	recorder := httptest.NewRecorder()
	s.installScript(recorder, httptest.NewRequest(http.MethodGet, "/install.sh?network=lan", nil))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("unknown network = %d", recorder.Code)
	}
}

func TestInstallScriptWithoutALocalAddress(t *testing.T) {
	s := &server{publicURL: "https://signage.example.org"}
	recorder := httptest.NewRecorder()
	s.installScript(recorder, httptest.NewRequest(http.MethodGet, "/install.sh?network=local", nil))
	if recorder.Code != http.StatusNotFound || !strings.Contains(recorder.Body.String(), "local_player_url_unavailable") {
		t.Fatalf("status = %d %s", recorder.Code, recorder.Body.String())
	}
}

func TestLocalInstallerPropagatesHelperNetwork(t *testing.T) {
	s := &server{publicURL: "https://signage.example.org", localPlayerURL: "http://192.168.1.10:8080"}
	for query, want := range map[string]string{"": "", "?network=local": "?network=local"} {
		recorder := httptest.NewRecorder()
		s.installScript(recorder, httptest.NewRequest(http.MethodGet, "/install.sh"+query, nil))
		body := recorder.Body.String()
		if recorder.Code != http.StatusOK || !strings.Contains(body, "readonly INSTALL_NETWORK=\""+want+"\"") ||
			!strings.Contains(body, "/install-airplay.sh${INSTALL_NETWORK}") ||
			!strings.Contains(body, "/install-presentation-network.sh${INSTALL_NETWORK}") {
			t.Fatalf("installer network selection missing: %q", query)
		}
	}
}
