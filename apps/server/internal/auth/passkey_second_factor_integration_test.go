package auth_test

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
	"github.com/go-webauthn/webauthn/protocol/webauthncose"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

const (
	testRPID   = "signage.example.org"
	testOrigin = "https://signage.example.org"
)

// virtualAuthenticator holds one ES256 credential and signs assertions the way
// a platform authenticator does, with user presence and verification set.
type virtualAuthenticator struct {
	id  []byte
	key *ecdsa.PrivateKey
}

func newVirtualAuthenticator(t *testing.T) *virtualAuthenticator {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	id := make([]byte, 16)
	if _, err = rand.Read(id); err != nil {
		t.Fatal(err)
	}
	return &virtualAuthenticator{id: id, key: key}
}

// credential is the record the server stores after a registration.
func (a *virtualAuthenticator) credential(t *testing.T) []byte {
	t.Helper()
	x, y := a.key.PublicKey.X.FillBytes(make([]byte, 32)), a.key.PublicKey.Y.FillBytes(make([]byte, 32))
	cose, err := webauthncbor.Marshal(webauthncose.EC2PublicKeyData{
		PublicKeyData: webauthncose.PublicKeyData{KeyType: int64(webauthncose.EllipticKey), Algorithm: int64(webauthncose.AlgES256)},
		Curve:         int64(webauthncose.P256), XCoord: x, YCoord: y,
	})
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(webauthn.Credential{ID: a.id, PublicKey: cose, AttestationType: "none", AttestationFormat: "none"})
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func (a *virtualAuthenticator) assert(t *testing.T, challenge string, userHandle ...[]byte) *protocol.ParsedCredentialAssertionData {
	t.Helper()
	clientData, err := json.Marshal(map[string]any{"type": "webauthn.get", "challenge": challenge, "origin": testOrigin, "crossOrigin": false})
	if err != nil {
		t.Fatal(err)
	}
	rpHash := sha256.Sum256([]byte(testRPID))
	authData := append(rpHash[:], 0x05) // user present and user verified
	authData = binary.BigEndian.AppendUint32(authData, 1)
	clientHash := sha256.Sum256(clientData)
	digest := sha256.Sum256(append(append([]byte{}, authData...), clientHash[:]...))
	signature, err := ecdsa.SignASN1(rand.Reader, a.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.RawURLEncoding.EncodeToString
	response := map[string]any{"clientDataJSON": encode(clientData), "authenticatorData": encode(authData), "signature": encode(signature)}
	if len(userHandle) > 0 {
		response["userHandle"] = encode(userHandle[0])
	}
	body, err := json.Marshal(map[string]any{
		"id": encode(a.id), "rawId": encode(a.id), "type": "public-key",
		"response": response,
	})
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := protocol.ParseCredentialRequestResponseBody(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	return parsed
}

// A password sign-in whose second factor is a passkey starts its ceremony for
// a named account. Finishing it must verify against that account instead of
// being refused as a malformed discoverable sign-in.
func TestPasskeyCompletesAPasswordSignIn(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer lockPool.Close()
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, "TRUNCATE sessions, audit_logs, users, organization_settings CASCADE"); err != nil {
		t.Fatal(err)
	}
	service := auth.NewService(pool, time.Hour)
	if err = service.ConfigurePasskeys(auth.WebAuthnConfig{RPID: testRPID, RPDisplayName: "Tilecast", Origins: []string{testOrigin}}, ""); err != nil {
		t.Fatal(err)
	}
	const password = "correct horse battery staple"
	setup, err := service.Setup(ctx, auth.SetupInput{OrganizationName: "Passkeys", OwnerName: "Owner", Username: "owner@example.org", Password: password})
	if err != nil {
		t.Fatal(err)
	}
	authenticator := newVirtualAuthenticator(t)
	// Registration stores this handle; the fixture stands in for it.
	if _, err = pool.Exec(ctx, `UPDATE users SET webauthn_handle=$2 WHERE id=$1`, setup.User.ID, bytes.Repeat([]byte{7}, 32)); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO user_passkeys (id,user_id,credential_id,credential,name) VALUES (gen_random_uuid(),$1,$2,$3,'Virtual key')`, setup.User.ID, authenticator.id, authenticator.credential(t)); err != nil {
		t.Fatal(err)
	}

	login, err := service.Login(ctx, auth.LoginInput{Username: "owner@example.org", Password: password}, auth.MFAPolicyNone)
	if err != nil || login.Challenge == nil {
		t.Fatalf("login = %#v, %v; want a challenge", login, err)
	}
	assertion, token, err := service.BeginPasskeyChallenge(ctx, login.Challenge.Token)
	if err != nil {
		t.Fatalf("begin passkey challenge: %v", err)
	}
	response := authenticator.assert(t, assertion.Response.Challenge.String())
	session, err := service.FinishPasskeyLogin(ctx, token, response, auth.MFAPolicyNone)
	if err != nil {
		t.Fatalf("finish passkey sign-in: %v", err)
	}
	if session.Token == "" || session.AuthMethod != "passkey" || session.User.ID != setup.User.ID {
		t.Fatalf("session = %#v", session)
	}

	// The ceremony is single use.
	if _, err = service.FinishPasskeyLogin(ctx, token, response, auth.MFAPolicyNone); !errors.Is(err, auth.ErrInvalidChallenge) {
		t.Fatalf("a spent ceremony = %v, want ErrInvalidChallenge", err)
	}

	// An assertion from a different key is refused.
	login, err = service.Login(ctx, auth.LoginInput{Username: "owner@example.org", Password: password}, auth.MFAPolicyNone)
	if err != nil || login.Challenge == nil {
		t.Fatalf("second login = %#v, %v", login, err)
	}
	assertion, token, err = service.BeginPasskeyChallenge(ctx, login.Challenge.Token)
	if err != nil {
		t.Fatal(err)
	}
	impostor := &virtualAuthenticator{id: authenticator.id, key: newVirtualAuthenticator(t).key}
	if _, err = service.FinishPasskeyLogin(ctx, token, impostor.assert(t, assertion.Response.Challenge.String()), auth.MFAPolicyNone); !errors.Is(err, auth.ErrPasskeyRejected) {
		t.Fatalf("a foreign signature = %v, want ErrPasskeyRejected", err)
	}

	// Hold the reset transaction open after removing the credential. A
	// discoverable assertion can still read the old committed credential,
	// but must not issue a session once that removal commits.
	assertion, token, err = service.BeginPasskeyLogin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	response = authenticator.assert(t, assertion.Response.Challenge.String(), bytes.Repeat([]byte{7}, 32))
	reset, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer reset.Rollback(ctx) //nolint:errcheck
	if _, err := reset.Exec(ctx, `SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE`, setup.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := reset.Exec(ctx, `DELETE FROM user_passkeys WHERE user_id=$1`, setup.User.ID); err != nil {
		t.Fatal(err)
	}
	finishCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		_, err := service.FinishPasskeyLogin(finishCtx, token, response, auth.MFAPolicyNone)
		finished <- err
	}()
	// Synchronize with the blocked finish query instead of sleeping for an
	// arbitrary interval. The old implementation blocks updating the deleted
	// credential; the fixed one blocks acquiring the account lock.
	for {
		var blocked bool
		if err := pool.QueryRow(finishCtx, `SELECT EXISTS (
			SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
			AND pid<>pg_backend_pid() AND wait_event_type='Lock'
			AND (query LIKE 'UPDATE user_passkeys SET credential=%'
			  OR query LIKE 'SELECT id,name,username,role,active,created_at,last_login_at FROM users WHERE id=$1 FOR NO KEY UPDATE%'))`).Scan(&blocked); err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		select {
		case err := <-finished:
			t.Fatalf("finish returned before reset committed: %v", err)
		case <-time.After(10 * time.Millisecond):
		case <-finishCtx.Done():
			t.Fatal("finish did not reach the reset lock")
		}
	}
	if err := reset.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-finished; !errors.Is(err, auth.ErrPasskeyRejected) {
		t.Fatalf("finish after credential removal = %v, want ErrPasskeyRejected", err)
	}
}
