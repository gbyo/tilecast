package httpapi

import (
	"net/http"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/oauth"
)

const watchVerifier = "watch-verifier-0123456789-abcdefghijklmnopqrstuvwxyz"

func (h *iosHarness) delegate(bearer, verifier string) iosResponse {
	h.t.Helper()
	return h.do(http.MethodPost, "/api/v1/oauth/watch-delegations", map[string]any{
		"codeChallenge": pkcePair(verifier), "codeChallengeMethod": "S256",
	}, withBearer(bearer))
}

func (h *iosHarness) redeemWatch(code, verifier string) iosResponse {
	h.t.Helper()
	return h.do(http.MethodPost, "/api/v1/oauth/token", map[string]any{
		"grant_type": "authorization_code", "client_id": oauth.ClientWatch, "code": code,
		"redirect_uri": oauth.WatchDelegationRedirectURI, "code_verifier": verifier,
	}, nil)
}

func TestWatchDelegationGivesTheWatchItsOwnGrant(t *testing.T) {
	withIOSHarness(t, func(h *iosHarness) {
		phone := h.bootstrap().credential()
		phoneAccess, phoneRefresh := tokenString(phone, "access_token"), tokenString(phone, "refresh_token")

		delegation := h.delegate(phoneAccess, watchVerifier)
		if delegation.status != http.StatusCreated {
			t.Fatalf("delegation: %d %v", delegation.status, delegation.body)
		}
		code, _ := delegation.data()["code"].(string)
		if code == "" || delegation.data()["clientId"] != oauth.ClientWatch || delegation.data()["redirectUri"] != oauth.WatchDelegationRedirectURI {
			t.Fatalf("delegation body = %v", delegation.body)
		}

		redeemed := h.redeemWatch(code, watchVerifier)
		if redeemed.status != http.StatusOK {
			t.Fatalf("redeem: %d %v", redeemed.status, redeemed.body)
		}
		watchAccess, watchRefresh := tokenString(redeemed.data(), "access_token"), tokenString(redeemed.data(), "refresh_token")
		if watchRefresh == phoneRefresh || watchAccess == phoneAccess {
			t.Fatal("the Watch received the iPhone's credential")
		}
		if again := h.redeemWatch(code, watchVerifier); again.status != http.StatusBadRequest {
			t.Fatalf("a delegation code was redeemed twice: %d", again.status)
		}

		// The Watch reads the fleet, but it holds no admin scope and cannot
		// delegate further.
		if fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(watchAccess)); fleet.status != http.StatusOK {
			t.Fatalf("Watch fleet read: %d %v", fleet.status, fleet.body)
		}
		if grants := h.do(http.MethodGet, "/api/v1/me/security/grants", nil, withBearer(watchAccess)); grants.status != http.StatusForbidden {
			t.Fatalf("Watch admin read: %d, want 403", grants.status)
		}
		if chained := h.delegate(watchAccess, "another-verifier-0123456789-abcdefghijklmnopqrstu"); chained.status != http.StatusForbidden || chained.errorCode() != "ios_credential_required" {
			t.Fatalf("Watch delegated further: %d %v", chained.status, chained.body)
		}

		// The Watch rotates its own refresh token at the general endpoint.
		rotated := h.do(http.MethodPost, "/api/v1/oauth/token", map[string]any{"grant_type": "refresh_token", "refresh_token": watchRefresh}, nil)
		if rotated.status != http.StatusOK {
			t.Fatalf("Watch refresh: %d %v", rotated.status, rotated.body)
		}
		watchAccess = tokenString(rotated.data(), "access_token")
		if !h.bearerWorks(phoneAccess) {
			t.Fatal("the Watch refresh affected the iPhone grant")
		}

		// Revoking the iPhone grant revokes the Watch grant.
		if revoked := h.do(http.MethodPost, "/api/v1/oauth/revoke", map[string]any{"token": phoneRefresh}, nil); revoked.status != http.StatusNoContent {
			t.Fatalf("revoke phone: %d %v", revoked.status, revoked.body)
		}
		if fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(watchAccess)); fleet.status != http.StatusUnauthorized {
			t.Fatalf("Watch access after parent revocation: %d, want 401", fleet.status)
		}
	})
}

func TestWatchDelegationRefusals(t *testing.T) {
	withIOSHarness(t, func(h *iosHarness) {
		phoneAccess := tokenString(h.bootstrap().credential(), "access_token")

		// A Studio session cannot delegate, even with its CSRF token.
		browser := h.do(http.MethodPost, "/api/v1/oauth/watch-delegations", map[string]any{
			"codeChallenge": pkcePair(watchVerifier), "codeChallengeMethod": "S256",
		}, h.withBrowser(""))
		if browser.status != http.StatusForbidden || browser.errorCode() != "ios_credential_required" {
			t.Fatalf("browser delegation: %d %v", browser.status, browser.body)
		}
		if plain := h.do(http.MethodPost, "/api/v1/oauth/watch-delegations", map[string]any{
			"codeChallenge": watchVerifier, "codeChallengeMethod": "plain",
		}, withBearer(phoneAccess)); plain.status != http.StatusUnprocessableEntity {
			t.Fatalf("plain challenge: %d", plain.status)
		}
		if short := h.do(http.MethodPost, "/api/v1/oauth/watch-delegations", map[string]any{
			"codeChallenge": "short", "codeChallengeMethod": "S256",
		}, withBearer(phoneAccess)); short.status != http.StatusUnprocessableEntity {
			t.Fatalf("malformed challenge: %d", short.status)
		}

		// A wrong verifier spends the code.
		first := h.delegate(phoneAccess, watchVerifier)
		code, _ := first.data()["code"].(string)
		if wrong := h.redeemWatch(code, "not-the-verifier-0123456789-abcdefghijklmnopqrstuvw"); wrong.status != http.StatusBadRequest {
			t.Fatalf("wrong verifier: %d", wrong.status)
		}
		if spent := h.redeemWatch(code, watchVerifier); spent.status != http.StatusBadRequest {
			t.Fatalf("a refused code was redeemed: %d", spent.status)
		}

		// The code is bound to the Watch client.
		other := h.delegate(phoneAccess, watchVerifier)
		otherCode, _ := other.data()["code"].(string)
		asCLI := h.do(http.MethodPost, "/api/v1/oauth/token", map[string]any{
			"grant_type": "authorization_code", "client_id": oauth.ClientCLI, "code": otherCode,
			"redirect_uri": oauth.WatchDelegationRedirectURI, "code_verifier": watchVerifier,
		}, nil)
		if asCLI.status != http.StatusBadRequest {
			t.Fatalf("a delegation code was redeemed as the CLI: %d", asCLI.status)
		}

		// A new delegation revokes the Watch grant it replaces.
		previous := h.redeemWatch(func() string {
			response := h.delegate(phoneAccess, watchVerifier)
			code, _ := response.data()["code"].(string)
			return code
		}(), watchVerifier)
		previousAccess := tokenString(previous.data(), "access_token")
		if !h.bearerWorksForRead(previousAccess) {
			t.Fatal("the first Watch grant does not work")
		}
		replacement := h.redeemWatch(func() string {
			response := h.delegate(phoneAccess, watchVerifier)
			code, _ := response.data()["code"].(string)
			return code
		}(), watchVerifier)
		if replacement.status != http.StatusOK {
			t.Fatalf("replacement: %d %v", replacement.status, replacement.body)
		}
		if h.bearerWorksForRead(previousAccess) {
			t.Fatal("a replaced Watch grant still works")
		}
		var live int
		if err := h.env.pool.QueryRow(t.Context(), `SELECT count(*) FROM api_grants WHERE client_id=$1 AND revoked_at IS NULL`, oauth.ClientWatch).Scan(&live); err != nil {
			t.Fatal(err)
		}
		if live != 1 {
			t.Fatalf("live Watch grants = %d, want 1", live)
		}

		// The Watch client has no browser authorization.
		if _, err := h.env.server.oauth.ValidateAuthorize(t.Context(), oauth.ClientWatch, oauth.WatchDelegationRedirectURI, "read", "state", pkcePair(watchVerifier), "S256"); err == nil {
			t.Fatal("a browser authorization was accepted for the Watch client")
		}
		// Its tokens never open a Studio session.
		watchRefresh := tokenString(replacement.data(), "refresh_token")
		if session := h.do(http.MethodPost, "/api/v1/oauth/ios-session", map[string]any{
			"grant_type": "refresh_token", "client_id": oauth.ClientIOS, "refresh_token": watchRefresh,
		}, nil); session.status == http.StatusOK {
			t.Fatal("a Watch refresh token opened a Studio session")
		}
	})
}

func (h *iosHarness) bearerWorksForRead(accessToken string) bool {
	h.t.Helper()
	return h.do(http.MethodGet, "/api/v1/operations/activity", nil, withBearer(accessToken)).status == http.StatusOK
}
