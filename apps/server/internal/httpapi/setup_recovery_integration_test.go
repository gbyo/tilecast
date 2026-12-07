package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/managed/managedtest"
)

const (
	testSetupCode     = "K7QM-4RTX-9WZC"
	testRecoveryToken = "tc_recovery_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
)

// freshManagedEnvironment is a Managed installation that waits for its
// first Owner and requires a setup code.
func freshManagedEnvironment(t *testing.T, run func(env *rbacEnvironment, fake *managedtest.Supervisor)) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		if _, err := env.pool.Exec(context.Background(), `TRUNCATE organization_settings, users CASCADE`); err != nil {
			t.Fatal(err)
		}
		hash := auth.HashSetupCode(testSetupCode)
		code, err := auth.ParseSetupCode([]byte(fmt.Sprintf(`{"version":1,"sha256":"%x","issuedAt":%q,"expiresAt":%q}`,
			hash, time.Now().UTC().Format(time.RFC3339), time.Now().Add(time.Hour).UTC().Format(time.RFC3339))))
		if err != nil {
			t.Fatal(err)
		}
		env.auth.RequireSetupCode(code)
		// Link.Run negotiates at startup in production.
		if _, err := env.server.managedLink.Status(context.Background()); err != nil {
			t.Fatal(err)
		}
		fake.Respond("POST /v1/recovery/session", http.StatusOK, map[string]any{"token": testRecoveryToken, "expiresAt": "2026-12-01T14:00:00Z"})
		fake.Respond("GET /v1/recovery/archives", http.StatusOK, []map[string]any{{
			"id": "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a90", "fileName": "tilecast-backup-20261130T120000Z.tar", "kind": "manual", "status": "complete",
			"sizeBytes": 1024, "archiveSha256": strings.Repeat("a", 64), "tilecastVersion": "0.28.0", "schemaVersion": 100,
			"installationId": "7d1f0c2e-3a4b-4c5d-8e6f-112233445566", "verification": "verified", "createdAt": "2026-11-30T12:00:00Z",
		}})
		fake.Respond("POST /v1/recovery/restore", http.StatusAccepted, managedtest.Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a91", "installation-restore", "queued"))
		fake.Respond("GET /v1/recovery/jobs/0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a91", http.StatusOK, managedtest.Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a91", "installation-restore", "running"))
		run(env, fake)
	})
}

type anonymousResponse struct {
	status int
	body   map[string]any
	raw    string
}

func (r anonymousResponse) code() string {
	if failure, ok := r.body["error"].(map[string]any); ok {
		code, _ := failure["code"].(string)
		return code
	}
	return ""
}

func anonymous(t *testing.T, env *rbacEnvironment, method, path, token string, body any) anonymousResponse {
	t.Helper()
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}
	request, err := http.NewRequest(method, env.router.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("X-Tilecast-Recovery", token)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	result := anonymousResponse{status: response.StatusCode, raw: string(raw)}
	_ = json.Unmarshal(raw, &result.body)
	return result
}

func TestFirstRunRestoreNeedsTheSetupCode(t *testing.T) {
	freshManagedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		status := anonymous(t, env, http.MethodGet, "/api/v1/auth/status", "", nil)
		if data := status.body["data"].(map[string]any); data["restoreAvailable"] != true || data["setupCodeRequired"] != true {
			t.Fatalf("status = %s", status.raw)
		}

		// Without a session, nothing reaches the Supervisor.
		for _, route := range [][2]string{
			{http.MethodGet, "/api/v1/setup/recovery/archives"},
			{http.MethodGet, "/api/v1/setup/recovery/installations"},
			{http.MethodPost, "/api/v1/setup/recovery/restore"},
			{http.MethodGet, "/api/v1/setup/recovery/jobs/0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a91"},
		} {
			for _, token := range []string{"", "tc_recovery_short", strings.Repeat("x", 76)} {
				if response := anonymous(t, env, route[0], route[1], token, map[string]any{}); response.status != http.StatusUnauthorized || response.code() != "recovery_unauthorized" {
					t.Fatalf("%s %s with %q = %d %s", route[0], route[1], token, response.status, response.raw)
				}
			}
		}
		if response := anonymous(t, env, http.MethodPost, "/api/v1/setup/recovery/session", "", map[string]any{"setupCode": "AAAA-AAAA-AAAA"}); response.code() != "setup_code_invalid" {
			t.Fatalf("wrong code = %d %s", response.status, response.raw)
		}
		for _, request := range fake.Requests() {
			if strings.HasPrefix(request.Path, "/v1/recovery/") {
				t.Fatalf("the Supervisor was asked %s %s", request.Method, request.Path)
			}
		}

		session := anonymous(t, env, http.MethodPost, "/api/v1/setup/recovery/session", "", map[string]any{"setupCode": "k7qm 4rtx 9wzc"})
		if session.status != http.StatusCreated || session.body["data"].(map[string]any)["token"] != testRecoveryToken {
			t.Fatalf("session = %d %s", session.status, session.raw)
		}
		// The code stays valid for the normal setup.
		if err := env.auth.VerifySetupCode(context.Background(), testSetupCode); err != nil {
			t.Fatalf("the session consumed the setup code: %v", err)
		}

		archives := anonymous(t, env, http.MethodGet, "/api/v1/setup/recovery/archives", testRecoveryToken, nil)
		if archives.status != http.StatusOK || len(archives.body["data"].([]any)) != 1 {
			t.Fatalf("archives = %d %s", archives.status, archives.raw)
		}

		// A restore names a catalog ID and a typed confirmation; the Server
		// sends the file name.
		restore := map[string]any{"source": "local", "archiveId": "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a90", "presentationNetworkKey": strings.Repeat("ab", 32)}
		if response := anonymous(t, env, http.MethodPost, "/api/v1/setup/recovery/restore", testRecoveryToken, restore); response.code() != "confirmation_required" {
			t.Fatalf("unconfirmed restore = %d %s", response.status, response.raw)
		}
		restore["confirm"] = "RESTORE"
		restore["archiveId"] = "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a99"
		if response := anonymous(t, env, http.MethodPost, "/api/v1/setup/recovery/restore", testRecoveryToken, restore); response.code() != "archive_not_found" {
			t.Fatalf("unknown archive = %d %s", response.status, response.raw)
		}
		restore["archiveId"] = "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a90"
		started := anonymous(t, env, http.MethodPost, "/api/v1/setup/recovery/restore", testRecoveryToken, restore)
		if started.status != http.StatusAccepted {
			t.Fatalf("restore = %d %s", started.status, started.raw)
		}
		job := anonymous(t, env, http.MethodGet, "/api/v1/setup/recovery/jobs/0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a91", testRecoveryToken, nil)
		if job.status != http.StatusOK || job.body["data"].(map[string]any)["kind"] != "installation-restore" {
			t.Fatalf("job = %d %s", job.status, job.raw)
		}

		var sent map[string]any
		for _, request := range fake.Requests() {
			if strings.HasPrefix(request.Path, "/v1/recovery/") && request.Path != "/v1/recovery/session" && request.Recovery != testRecoveryToken {
				t.Fatalf("%s %s did not carry the session", request.Method, request.Path)
			}
			if request.Path == "/v1/recovery/restore" {
				sent = request.Body
			}
		}
		if sent["archive"] != "tilecast-backup-20261130T120000Z.tar" || sent["source"] != "local" || sent["presentationNetworkKey"] != strings.Repeat("ab", 32) {
			t.Fatalf("restore request = %v", sent)
		}
		if _, ok := sent["confirm"]; ok {
			t.Fatalf("restore request = %v", sent)
		}

		// A refused session is reported as one, so Studio asks for the code.
		fake.RespondError("GET /v1/recovery/installations", http.StatusUnauthorized, "recovery_unauthorized", "The recovery session is not valid.")
		if response := anonymous(t, env, http.MethodGet, "/api/v1/setup/recovery/installations", testRecoveryToken, nil); response.code() != "recovery_unauthorized" {
			t.Fatalf("refused session = %d %s", response.status, response.raw)
		}
	})
}

func TestFirstRunRestoreEndsWithSetup(t *testing.T) {
	freshManagedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		if _, err := env.auth.Setup(context.Background(), auth.SetupInput{OrganizationName: "Library", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple", SetupCode: testSetupCode}); err != nil {
			t.Fatal(err)
		}
		status := anonymous(t, env, http.MethodGet, "/api/v1/auth/status", "", nil)
		if _, ok := status.body["data"].(map[string]any)["restoreAvailable"]; ok {
			t.Fatalf("status = %s", status.raw)
		}
		if response := anonymous(t, env, http.MethodPost, "/api/v1/setup/recovery/session", "", map[string]any{"setupCode": testSetupCode}); response.code() != "setup_complete" {
			t.Fatalf("session after setup = %d %s", response.status, response.raw)
		}
		for _, route := range [][2]string{
			{http.MethodGet, "/api/v1/setup/recovery/archives"},
			{http.MethodPut, "/api/v1/setup/recovery/offsite"},
			{http.MethodPost, "/api/v1/setup/recovery/restore"},
		} {
			if response := anonymous(t, env, route[0], route[1], testRecoveryToken, map[string]any{}); response.status != http.StatusUnauthorized {
				t.Fatalf("existing token after setup: %s %s = %d %s", route[0], route[1], response.status, response.raw)
			}
		}
	})
}

func TestContainerInstallationOffersNoRestore(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		if response := anonymous(t, env, http.MethodPost, "/api/v1/setup/recovery/session", "", map[string]any{"setupCode": testSetupCode}); response.code() != "restore_unavailable" {
			t.Fatalf("session = %d %s", response.status, response.raw)
		}
		if response := anonymous(t, env, http.MethodGet, "/api/v1/setup/recovery/archives", testRecoveryToken, nil); response.code() != "recovery_unauthorized" {
			t.Fatalf("archives = %d %s", response.status, response.raw)
		}
	})
}
