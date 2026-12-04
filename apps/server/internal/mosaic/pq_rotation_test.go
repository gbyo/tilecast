package mosaic

import (
	"context"
	"crypto/ed25519"
	"crypto/mldsa"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
)

func TestMosaicRotationRetriesWithSameIdentityAndKey(t *testing.T) {
	id, err := newIdentity()
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	var proposed string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		body, _ := io.ReadAll(r.Body)
		if r.Header.Get(HeaderInstallation) != id.InstallationID {
			t.Error("request changed installation identity")
		}
		timestamp, _ := strconv.ParseInt(r.Header.Get(HeaderTimestamp), 10, 64)
		key, _ := base64.RawURLEncoding.DecodeString(r.Header.Get(HeaderKey))
		signature, _ := base64.RawURLEncoding.DecodeString(r.Header.Get(HeaderSignature))
		if r.URL.Path == rotatePath {
			var rotation struct{ InstallationID, PublicKey string }
			if err := json.Unmarshal(body, &rotation); err != nil || rotation.InstallationID != id.InstallationID ||
				len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, signingMessage(r.Method, rotatePath, timestamp, body), signature) {
				t.Error("rotation lacks authorization from the original key")
			}
			proposed = rotation.PublicKey
			key, _ = base64.RawURLEncoding.DecodeString(proposed)
			signature, _ = base64.RawURLEncoding.DecodeString(r.Header.Get(headerNewSignature))
		} else if r.Header.Get(HeaderAlgorithm) != pqAlgorithm {
			t.Error("report fell back to Ed25519")
		}
		public, err := mldsa.NewPublicKey(mldsa.MLDSA65(), key)
		if err != nil || mldsa.Verify(public, signingMessageWithPrefix("mosaic-v2\n"+id.InstallationID, r.Method, r.URL.Path, timestamp, body), signature, nil) != nil {
			t.Error("request lacks proof from the ML-DSA-65 key")
		}

		switch len(paths) {
		case 1:
			w.WriteHeader(http.StatusConflict)
			_, _ = io.WriteString(w, `{"error":{"code":"identity_conflict"}}`)
		case 2:
			_, _ = io.WriteString(w, `{"data":{"algorithm":"ML-DSA-65"}}`)
		case 3:
			if proposed != r.Header.Get(HeaderKey) || string(body) != `{"report":true}` {
				t.Error("retry changed key or report")
			}
			w.WriteHeader(http.StatusAccepted)
		}
	}))
	defer server.Close()
	reply, err := newClient(server.URL).post(context.Background(), reportsPath, id, []byte(`{"report":true}`))
	if err != nil || reply.Status != http.StatusAccepted || len(paths) != 3 || paths[0] != reportsPath || paths[1] != rotatePath || paths[2] != reportsPath {
		t.Fatalf("rotation result %v, %v, %v", reply, err, paths)
	}
}
