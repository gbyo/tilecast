package updates

import (
	"context"
	"errors"
	"net/http"
	"os"
	"testing"
	"time"
)

type authTestProvider struct {
	token        string
	polls        int
	clientID     string
	refreshes    int
	refreshError error
	result       *DeviceTokenResult
}

func (p *authTestProvider) Releases(context.Context, string) (ProviderResult, error) {
	return ProviderResult{}, nil
}
func (p *authTestProvider) Download(context.Context, string, int64) ([]byte, error) {
	return nil, errors.New("not implemented")
}
func (p *authTestProvider) Open(context.Context, string) (*http.Response, error) {
	return nil, errors.New("not implemented")
}
func (p *authTestProvider) BeginDeviceAuthorization(_ context.Context, clientID string) (DeviceAuthorization, error) {
	p.clientID = clientID
	return DeviceAuthorization{DeviceCode: "device-secret", UserCode: "ABCD-EFGH", VerificationURI: "https://github.com/login/device", ExpiresIn: 15 * time.Minute, Interval: 5 * time.Second}, nil
}
func (p *authTestProvider) PollDeviceAuthorization(context.Context, string, string) (DeviceTokenResult, error) {
	p.polls++
	if p.result != nil {
		return *p.result, nil
	}
	return DeviceTokenResult{AccessToken: "access-secret", Status: "connected"}, nil
}
func (p *authTestProvider) Viewer(context.Context, string) (string, error) {
	return "tilecast-owner", nil
}
func (p *authTestProvider) SetToken(token string) { p.token = token }

func TestGitHubDeviceAuthorizationPersistsAndReloadsCredential(t *testing.T) {
	root := t.TempDir()
	provider := &authTestProvider{}
	service, err := NewService(nil, provider, Config{Root: root, MaxAPKBytes: 1024, GitHubClientID: "client-123"})
	if err != nil {
		t.Fatal(err)
	}
	if status := service.GitHubAuthStatus(); !status.Available || status.Connected {
		t.Fatalf("initial status: %#v", status)
	}
	start, err := service.BeginGitHubDeviceAuthorization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if start.FlowID == "" || start.UserCode != "ABCD-EFGH" || start.VerificationURI != "https://github.com/login/device" {
		t.Fatalf("start response: %#v", start)
	}
	service.github.mu.Lock()
	service.github.flows[start.FlowID].nextPoll = time.Now().Add(-time.Second)
	service.github.mu.Unlock()
	result, err := service.PollGitHubDeviceAuthorization(t.Context(), start.FlowID)
	if err != nil || result.Status != "connected" || result.Login != "tilecast-owner" {
		t.Fatalf("poll result=%#v err=%v", result, err)
	}
	if provider.token != "access-secret" {
		t.Fatal("provider did not receive access token")
	}
	info, err := os.Stat(service.github.credential)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("credential mode=%v", info.Mode().Perm())
	}

	restartedProvider := &authTestProvider{}
	restarted, err := NewService(nil, restartedProvider, Config{Root: root, MaxAPKBytes: 1024, GitHubClientID: "client-123"})
	if err != nil {
		t.Fatal(err)
	}
	status := restarted.GitHubAuthStatus()
	if !status.Connected || status.Login != "tilecast-owner" || status.Source != "device" || restartedProvider.token != "access-secret" {
		t.Fatalf("restarted status=%#v tokenSet=%t", status, restartedProvider.token != "")
	}
	if err := restarted.DisconnectGitHub(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(restarted.github.credential); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("credential still exists: %v", err)
	}
}

func TestEnvironmentGitHubTokenCannotBeDisconnected(t *testing.T) {
	service, err := NewService(nil, &authTestProvider{}, Config{Root: t.TempDir(), MaxAPKBytes: 1024, GitHubClientID: "client-123", GitHubTokenConfigured: true})
	if err != nil {
		t.Fatal(err)
	}
	status := service.GitHubAuthStatus()
	if !status.Connected || status.Source != "environment" || status.CanDisconnect {
		t.Fatalf("environment status: %#v", status)
	}
	if err := service.DisconnectGitHub(); !errors.Is(err, ErrGitHubAuthManaged) {
		t.Fatalf("disconnect error = %v", err)
	}
}

func TestGitHubClientIDValidation(t *testing.T) {
	if _, err := NewService(nil, &authTestProvider{}, Config{Root: t.TempDir(), MaxAPKBytes: 1024, GitHubClientID: "bad client id"}); err == nil {
		t.Fatal("invalid GitHub client ID accepted")
	}
}

func (p *authTestProvider) RefreshDeviceToken(_ context.Context, clientID, refreshToken string) (DeviceTokenResult, error) {
	p.refreshes++
	if p.refreshError != nil {
		return DeviceTokenResult{}, p.refreshError
	}
	if clientID != officialGitHubClientID || refreshToken != "refresh-original" {
		return DeviceTokenResult{}, errors.New("unexpected refresh credentials")
	}
	return DeviceTokenResult{
		AccessToken: "refreshed-access", RefreshToken: "refresh-rotated",
		ExpiresAt: time.Now().Add(8 * time.Hour), RefreshExpiresAt: time.Now().Add(180 * 24 * time.Hour),
		Status: "connected",
	}, nil
}

func TestOfficialGitHubAuthorizationRefreshesAndPreservesRotatedCredentials(t *testing.T) {
	root := t.TempDir()
	provider := &authTestProvider{result: &DeviceTokenResult{
		AccessToken: "access-original", RefreshToken: "refresh-original",
		ExpiresAt: time.Now().Add(10 * time.Second), RefreshExpiresAt: time.Now().Add(time.Hour),
		Status: "connected",
	}}
	service, err := NewService(nil, provider, Config{Root: root, MaxAPKBytes: 1024})
	if err != nil {
		t.Fatal(err)
	}
	if status := service.GitHubAuthStatus(); status.Connected || status.Source != "anonymous" {
		t.Fatal("default should use anonymous release requests")
	}
	if err := service.ConfigureGitHubClientID(officialGitHubClientID); err != nil {
		t.Fatal(err)
	}
	start, err := service.BeginGitHubDeviceAuthorization(t.Context())
	if err != nil || provider.clientID != officialGitHubClientID {
		t.Fatalf("official device authorization failed: %v", err)
	}
	service.github.flows[start.FlowID].nextPoll = time.Now().Add(-time.Second)
	if _, err := service.PollGitHubDeviceAuthorization(t.Context(), start.FlowID); err != nil {
		t.Fatal(err)
	}
	restartedProvider := &authTestProvider{}
	restarted, err := NewService(nil, restartedProvider, Config{Root: root, MaxAPKBytes: 1024})
	if err != nil {
		t.Fatal(err)
	}
	if err := restarted.github.refreshCredentials(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := restarted.github.refreshCredentials(t.Context()); err != nil {
		t.Fatal(err)
	}
	credential, err := readGitHubCredential(restarted.github.credential)
	if err != nil || credential.RefreshToken != "refresh-rotated" || restartedProvider.token != "refreshed-access" || restartedProvider.refreshes != 1 {
		t.Fatal("refresh did not persist and reuse the rotated credential")
	}
}

func TestGitHubExpiredRefreshReturnsToAnonymous(t *testing.T) {
	root := t.TempDir()
	provider := &authTestProvider{refreshError: ErrGitHubRefreshExpired}
	service, err := NewService(nil, provider, Config{Root: root, MaxAPKBytes: 1024})
	if err != nil {
		t.Fatal(err)
	}
	credential := credentialFromToken(officialGitHubClientID, "tilecast-owner", DeviceTokenResult{
		AccessToken: "access-original", RefreshToken: "refresh-original",
		ExpiresAt: time.Now().Add(-time.Minute), RefreshExpiresAt: time.Now().Add(time.Hour),
	})
	if err := writeGitHubCredential(service.github.credential, credential); err != nil {
		t.Fatal(err)
	}
	restarted, err := NewService(nil, provider, Config{Root: root, MaxAPKBytes: 1024})
	if err != nil {
		t.Fatal(err)
	}
	if err := restarted.github.refreshCredentials(t.Context()); err != nil {
		t.Fatal(err)
	}
	if status := restarted.GitHubAuthStatus(); status.Connected || status.Source != "anonymous" || provider.token != "" {
		t.Fatal("expired authorization should fall back to anonymous access")
	}
	if _, err := os.Stat(restarted.github.credential); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("expired authorization was retained")
	}
}

func TestOfficialReleaseAuthorizationRejectsBroaderScopes(t *testing.T) {
	provider := &authTestProvider{result: &DeviceTokenResult{AccessToken: "access-secret", Scope: "repo", Status: "connected"}}
	service, err := NewService(nil, provider, Config{Root: t.TempDir(), MaxAPKBytes: 1024, GitHubClientID: officialGitHubClientID})
	if err != nil {
		t.Fatal(err)
	}
	start, err := service.BeginGitHubDeviceAuthorization(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	service.github.flows[start.FlowID].nextPoll = time.Now().Add(-time.Second)
	if _, err := service.PollGitHubDeviceAuthorization(t.Context(), start.FlowID); err == nil {
		t.Fatal("accepted a token with repository scope")
	}
	if service.GitHubAuthStatus().Connected || provider.token != "" {
		t.Fatal("unexpected authenticated connection")
	}
}
