package updates

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

const officialGitHubClientID = "Ov23liZiqb6Mw5SZQZzz"

var (
	ErrGitHubRefreshExpired    = errors.New("GitHub authorization expired; connect again")
	ErrGitHubAuthUnavailable   = errors.New("GitHub sign-in is not configured")
	ErrGitHubAuthFlow          = errors.New("GitHub sign-in request was not found or has expired")
	ErrGitHubAuthManaged       = errors.New("GitHub authentication is managed by TILECAST_GITHUB_TOKEN")
	ErrGitHubClientIDInvalid   = errors.New("GitHub OAuth client ID is invalid")
	ErrGitHubClientIDManaged   = errors.New("GitHub OAuth client ID is managed by TILECAST_GITHUB_CLIENT_ID")
	ErrGitHubClientIDConnected = errors.New("disconnect GitHub before changing its OAuth client ID")
)

type githubDeviceProvider interface {
	BeginDeviceAuthorization(context.Context, string) (DeviceAuthorization, error)
	PollDeviceAuthorization(context.Context, string, string) (DeviceTokenResult, error)
	Viewer(context.Context, string) (string, error)
	SetToken(string)
}

type githubTokenRefresher interface {
	RefreshDeviceToken(context.Context, string, string) (DeviceTokenResult, error)
}

type GitHubAuthStatus struct {
	Available     bool   `json:"available"`
	Connected     bool   `json:"connected"`
	Source        string `json:"source"`
	Login         string `json:"login,omitempty"`
	CanDisconnect bool   `json:"canDisconnect"`
}

type GitHubDeviceStart struct {
	FlowID              string    `json:"flowId"`
	UserCode            string    `json:"userCode"`
	VerificationURI     string    `json:"verificationUri"`
	ExpiresAt           time.Time `json:"expiresAt"`
	PollIntervalSeconds int       `json:"pollIntervalSeconds"`
}

type GitHubDevicePoll struct {
	Status            string `json:"status"`
	Login             string `json:"login,omitempty"`
	RetryAfterSeconds int    `json:"retryAfterSeconds,omitempty"`
}

type githubAuthorization struct {
	provider        githubDeviceProvider
	clientID        string
	clientIDPath    string
	clientIDManaged bool
	credential      string
	environment     bool

	mu                 sync.Mutex
	connected          bool
	login              string
	flows              map[string]*githubDeviceFlow
	generation         uint64
	current            githubCredential
	pendingPersistence bool
}

type githubDeviceFlow struct {
	deviceCode string
	expiresAt  time.Time
	interval   time.Duration
	nextPoll   time.Time
	polling    bool
	clientID   string
	token      DeviceTokenResult
}

type githubCredential struct {
	AccessToken      string     `json:"accessToken"`
	Login            string     `json:"login"`
	ClientID         string     `json:"clientId,omitempty"`
	RefreshToken     string     `json:"refreshToken,omitempty"`
	ExpiresAt        *time.Time `json:"expiresAt,omitempty"`
	RefreshExpiresAt *time.Time `json:"refreshExpiresAt,omitempty"`
}

type githubClientConfiguration struct {
	ClientID string `json:"clientId"`
}

func newGitHubAuthorization(provider Provider, root, clientID string, environment bool) (*githubAuthorization, error) {
	deviceProvider, ok := provider.(githubDeviceProvider)
	clientID = strings.TrimSpace(clientID)
	if clientID != "" && !validGitHubClientID(clientID) {
		return nil, errors.New("TILECAST_GITHUB_CLIENT_ID is invalid")
	}
	auth := &githubAuthorization{
		provider:        deviceProvider,
		clientID:        clientID,
		clientIDPath:    filepath.Join(root, "github-oauth-client.json"),
		clientIDManaged: clientID != "",
		credential:      filepath.Join(root, "github-oauth.json"),
		environment:     environment,
		connected:       environment,
		flows:           map[string]*githubDeviceFlow{},
	}
	if !auth.clientIDManaged {
		configuration, err := readGitHubClientConfiguration(auth.clientIDPath)
		switch {
		case errors.Is(err, os.ErrNotExist):
		case err != nil:
			return nil, fmt.Errorf("read persisted GitHub OAuth configuration: %w", err)
		default:
			auth.clientID = configuration.ClientID
		}
	}
	if environment || !ok {
		return auth, nil
	}
	if p, ok := provider.(*GitHubProvider); ok {
		p.prepareCredentials = auth.refreshCredentials
	}
	credential, err := readGitHubCredential(auth.credential)
	if errors.Is(err, os.ErrNotExist) {
		return auth, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read persisted GitHub authorization: %w", err)
	}
	if credential.AccessToken != "" {
		deviceProvider.SetToken(credential.AccessToken)
		auth.connected = true
		auth.login = credential.Login
		auth.current = credential
	}
	return auth, nil
}

func validGitHubClientID(value string) bool {
	if len(value) < 8 || len(value) > 128 {
		return false
	}
	for _, character := range value {
		if (character < 'a' || character > 'z') && (character < 'A' || character > 'Z') && (character < '0' || character > '9') && character != '.' && character != '_' && character != '-' {
			return false
		}
	}
	return true
}

func (s *Service) ConfigureGitHubClientID(clientID string) error {
	auth := s.github
	if auth == nil || auth.provider == nil || auth.environment {
		return ErrGitHubAuthUnavailable
	}
	clientID = strings.TrimSpace(clientID)
	if !validGitHubClientID(clientID) {
		return ErrGitHubClientIDInvalid
	}
	auth.mu.Lock()
	defer auth.mu.Unlock()
	if auth.clientIDManaged {
		return ErrGitHubClientIDManaged
	}
	if auth.connected {
		return ErrGitHubClientIDConnected
	}
	if auth.clientID == clientID {
		return nil
	}
	if err := writeGitHubClientConfiguration(auth.clientIDPath, githubClientConfiguration{ClientID: clientID}); err != nil {
		return fmt.Errorf("persist GitHub OAuth configuration: %w", err)
	}
	auth.clientID = clientID
	auth.generation++
	auth.flows = map[string]*githubDeviceFlow{}
	return nil
}

func (s *Service) GitHubAuthStatus() GitHubAuthStatus {
	if s.github == nil {
		return GitHubAuthStatus{Source: "anonymous"}
	}
	s.github.mu.Lock()
	defer s.github.mu.Unlock()
	status := GitHubAuthStatus{
		Available: s.github.provider != nil && s.github.clientID != "" && !s.github.environment,
		Connected: s.github.connected,
		Login:     s.github.login,
		Source:    "anonymous",
	}
	if s.github.environment {
		status.Source = "environment"
	} else if s.github.connected {
		status.Source = "device"
		status.CanDisconnect = true
	}
	return status
}

func (s *Service) BeginGitHubDeviceAuthorization(ctx context.Context) (GitHubDeviceStart, error) {
	auth := s.github
	if auth == nil || auth.provider == nil || auth.environment {
		return GitHubDeviceStart{}, ErrGitHubAuthUnavailable
	}
	auth.mu.Lock()
	clientID := auth.clientID
	generation := auth.generation
	connected := auth.connected
	auth.mu.Unlock()
	if connected {
		return GitHubDeviceStart{}, ErrGitHubClientIDConnected
	}
	if clientID == "" {
		return GitHubDeviceStart{}, ErrGitHubAuthUnavailable
	}
	device, err := auth.provider.BeginDeviceAuthorization(ctx, clientID)
	if err != nil {
		return GitHubDeviceStart{}, err
	}
	now := time.Now().UTC()
	flowID := uuid.NewString()
	auth.mu.Lock()
	if auth.generation != generation || auth.connected {
		auth.mu.Unlock()
		return GitHubDeviceStart{}, ErrGitHubAuthFlow
	}
	for id, flow := range auth.flows {
		if now.After(flow.expiresAt) {
			delete(auth.flows, id)
		}
	}
	if len(auth.flows) >= 8 {
		auth.mu.Unlock()
		return GitHubDeviceStart{}, errors.New("too many GitHub sign-in requests are active")
	}
	auth.flows[flowID] = &githubDeviceFlow{clientID: clientID, deviceCode: device.DeviceCode, expiresAt: now.Add(device.ExpiresIn), interval: device.Interval, nextPoll: now.Add(device.Interval)}
	auth.mu.Unlock()
	return GitHubDeviceStart{FlowID: flowID, UserCode: device.UserCode, VerificationURI: device.VerificationURI, ExpiresAt: now.Add(device.ExpiresIn), PollIntervalSeconds: int(device.Interval / time.Second)}, nil
}

func (s *Service) PollGitHubDeviceAuthorization(ctx context.Context, flowID string) (GitHubDevicePoll, error) {
	auth := s.github
	if auth == nil || auth.provider == nil || auth.environment {
		return GitHubDevicePoll{}, ErrGitHubAuthUnavailable
	}
	auth.mu.Lock()
	flow, ok := auth.flows[flowID]
	now := time.Now().UTC()
	if !ok || now.After(flow.expiresAt) {
		delete(auth.flows, flowID)
		auth.mu.Unlock()
		return GitHubDevicePoll{}, ErrGitHubAuthFlow
	}
	if flow.polling || (flow.token.AccessToken == "" && now.Before(flow.nextPoll)) {
		retry := retrySeconds(now, flow.nextPoll)
		auth.mu.Unlock()
		return GitHubDevicePoll{Status: "pending", RetryAfterSeconds: retry}, nil
	}
	flow.polling = true
	token := flow.token
	auth.mu.Unlock()

	if token.AccessToken == "" {
		result, err := auth.provider.PollDeviceAuthorization(ctx, flow.clientID, flow.deviceCode)
		if err != nil {
			auth.finishPoll(flowID, flow, token, false)
			return GitHubDevicePoll{}, err
		}
		switch result.Status {
		case "denied", "expired":
			auth.mu.Lock()
			delete(auth.flows, flowID)
			auth.mu.Unlock()
			return GitHubDevicePoll{Status: result.Status}, nil
		case "pending":
			retry, err := auth.finishPoll(flowID, flow, token, result.SlowDown)
			return GitHubDevicePoll{Status: "pending", RetryAfterSeconds: retry}, err
		case "connected":
			token = result
		default:
			auth.finishPoll(flowID, flow, token, false)
			return GitHubDevicePoll{}, errors.New("GitHub returned an invalid device status")
		}
	}
	if !validGitHubAccessToken(token.AccessToken) || !releaseScopeAllowed(flow.clientID, token.Scope) {
		auth.mu.Lock()
		delete(auth.flows, flowID)
		auth.mu.Unlock()
		return GitHubDevicePoll{}, errors.New("GitHub returned an unexpected release authorization")
	}
	login, err := auth.provider.Viewer(ctx, token.AccessToken)
	if err != nil {
		auth.finishPoll(flowID, flow, token, false)
		return GitHubDevicePoll{}, err
	}
	auth.mu.Lock()
	defer auth.mu.Unlock()
	if auth.flows[flowID] != flow || auth.connected || time.Now().After(flow.expiresAt) {
		return GitHubDevicePoll{}, ErrGitHubAuthFlow
	}
	credential := credentialFromToken(flow.clientID, login, token)
	if err := writeGitHubCredential(auth.credential, credential); err != nil {
		flow.token = token
		flow.polling = false
		return GitHubDevicePoll{}, fmt.Errorf("persist GitHub authorization: %w", err)
	}
	auth.provider.SetToken(token.AccessToken)
	auth.current = credential
	auth.connected = true
	auth.login = login
	auth.generation++
	auth.flows = map[string]*githubDeviceFlow{}
	return GitHubDevicePoll{Status: "connected", Login: login}, nil
}

func releaseScopeAllowed(clientID, scope string) bool {
	return clientID != officialGitHubClientID || scope == "" || scope == "offline_access"
}

func credentialFromToken(clientID, login string, token DeviceTokenResult) githubCredential {
	credential := githubCredential{ClientID: clientID, Login: login, AccessToken: token.AccessToken, RefreshToken: token.RefreshToken}
	if !token.ExpiresAt.IsZero() {
		credential.ExpiresAt = &token.ExpiresAt
	}
	if !token.RefreshExpiresAt.IsZero() {
		credential.RefreshExpiresAt = &token.RefreshExpiresAt
	}
	return credential
}

func (a *githubAuthorization) finishPoll(flowID string, flow *githubDeviceFlow, token DeviceTokenResult, slowDown bool) (int, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.flows[flowID] != flow {
		return 0, ErrGitHubAuthFlow
	}
	flow.polling = false
	flow.token = token
	if slowDown {
		flow.interval += 5 * time.Second
	}
	flow.nextPoll = time.Now().UTC().Add(flow.interval)
	return retrySeconds(time.Now().UTC(), flow.nextPoll), nil
}

// Refresh on demand before a release listing or asset request. A single lock
// serializes rotation, persistence and disconnect for this installation.
func (a *githubAuthorization) refreshCredentials(ctx context.Context) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.environment || !a.connected {
		return nil
	}
	if a.pendingPersistence {
		if err := writeGitHubCredential(a.credential, a.current); err != nil {
			return errors.New("could not persist refreshed GitHub authorization")
		}
		a.pendingPersistence = false
	}
	credential := a.current
	if credential.ExpiresAt == nil || time.Now().Add(time.Minute).Before(*credential.ExpiresAt) {
		return nil
	}
	if credential.RefreshExpiresAt == nil || time.Now().After(*credential.RefreshExpiresAt) {
		return a.disconnectLocked()
	}
	refresher, ok := a.provider.(githubTokenRefresher)
	if !ok {
		return errors.New("GitHub token refresh is unavailable")
	}
	token, err := refresher.RefreshDeviceToken(ctx, credential.ClientID, credential.RefreshToken)
	if errors.Is(err, ErrGitHubRefreshExpired) {
		return a.disconnectLocked()
	}
	if err != nil {
		return err
	}
	if !releaseScopeAllowed(credential.ClientID, token.Scope) {
		return a.disconnectLocked()
	}
	a.current = credentialFromToken(credential.ClientID, credential.Login, token)
	a.provider.SetToken(token.AccessToken)
	if err := writeGitHubCredential(a.credential, a.current); err != nil {
		a.pendingPersistence = true
		return errors.New("could not persist refreshed GitHub authorization")
	}
	return nil
}

func (s *Service) DisconnectGitHub() error {
	auth := s.github
	if auth == nil || auth.provider == nil {
		return ErrGitHubAuthUnavailable
	}
	if auth.environment {
		return ErrGitHubAuthManaged
	}
	auth.mu.Lock()
	defer auth.mu.Unlock()
	return auth.disconnectLocked()
}

func (a *githubAuthorization) disconnectLocked() error {
	if err := os.Remove(a.credential); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove GitHub authorization: %w", err)
	}
	a.provider.SetToken("")
	a.connected = false
	a.login = ""
	a.current = githubCredential{}
	a.pendingPersistence = false
	a.generation++
	a.flows = map[string]*githubDeviceFlow{}
	return nil
}

func retrySeconds(now, next time.Time) int {
	remaining := next.Sub(now)
	if remaining <= 0 {
		return 1
	}
	return int((remaining + time.Second - 1) / time.Second)
}

func readGitHubClientConfiguration(path string) (githubClientConfiguration, error) {
	file, err := os.Open(path)
	if err != nil {
		return githubClientConfiguration{}, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return githubClientConfiguration{}, errors.New("GitHub OAuth configuration file must be a regular owner-only file")
	}
	var configuration githubClientConfiguration
	decoder := json.NewDecoder(io.LimitReader(file, 4<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&configuration); err != nil || decoder.Decode(&struct{}{}) != io.EOF || !validGitHubClientID(strings.TrimSpace(configuration.ClientID)) {
		return githubClientConfiguration{}, errors.New("GitHub OAuth configuration file is invalid")
	}
	configuration.ClientID = strings.TrimSpace(configuration.ClientID)
	return configuration, nil
}

func writeGitHubClientConfiguration(path string, configuration githubClientConfiguration) error {
	configuration.ClientID = strings.TrimSpace(configuration.ClientID)
	if !validGitHubClientID(configuration.ClientID) {
		return ErrGitHubClientIDInvalid
	}
	return writeOwnerOnlyJSON(path, configuration)
}

func readGitHubCredential(path string) (githubCredential, error) {
	file, err := os.Open(path)
	if err != nil {
		return githubCredential{}, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return githubCredential{}, errors.New("credential file must be a regular owner-only file")
	}
	var credential githubCredential
	decoder := json.NewDecoder(io.LimitReader(file, 16<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&credential); err != nil || decoder.Decode(&struct{}{}) != io.EOF || !validGitHubAccessToken(credential.AccessToken) || strings.TrimSpace(credential.Login) == "" {
		return githubCredential{}, errors.New("credential file is invalid")
	}
	if credential.RefreshToken != "" || credential.ExpiresAt != nil || credential.RefreshExpiresAt != nil {
		if !validGitHubAccessToken(credential.RefreshToken) || !validGitHubClientID(credential.ClientID) || credential.ExpiresAt == nil || credential.RefreshExpiresAt == nil {
			return githubCredential{}, errors.New("credential token expiry data is invalid")
		}
	}
	return credential, nil
}

func writeGitHubCredential(path string, credential githubCredential) error {
	return writeOwnerOnlyJSON(path, credential)
}

func writeOwnerOnlyJSON(path string, value any) error {
	payload, err := json.Marshal(value)
	if err != nil {
		return err
	}
	temporary := path + "." + uuid.NewString() + ".tmp"
	file, err := os.OpenFile(temporary, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, writeErr := file.Write(payload)
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		_ = os.Remove(temporary)
		return errors.New("configuration file could not be written")
	}
	if err := os.Rename(temporary, path); err != nil {
		_ = os.Remove(temporary)
		return err
	}
	return nil
}
