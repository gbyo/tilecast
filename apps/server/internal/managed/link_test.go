package managed_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/config"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
	"github.com/tilecast/tilecast/apps/server/internal/managed/managedtest"
)

func TestLinkConnectsWithHandshakeAndCredential(t *testing.T) {
	fake := managedtest.New(t)
	link := managed.NewLink(fake.Socket, managedtest.Token, "0.28.0", nil)
	status, err := link.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if status.Deployment == nil || status.Deployment.Channel != "stable" || status.Release == nil || !status.Release.Verified {
		t.Fatalf("status = %+v", status)
	}
	snapshot := link.Snapshot()
	if snapshot.State != managed.LinkConnected || snapshot.Handshake == nil || snapshot.LastContactAt == nil {
		t.Fatalf("snapshot = %+v", snapshot)
	}
	if !link.Supports("repair") || link.Supports("stop") {
		t.Fatal("operations do not follow the handshake")
	}
	requests := fake.Requests()
	if len(requests) != 2 || requests[0].Path != "/v1/handshake" || requests[1].Path != "/v1/status" {
		t.Fatalf("requests = %+v", requests)
	}
}

// A Managed installation whose Supervisor is gone stays Managed and reports
// the link as unavailable, then reconnects when the Supervisor returns.
func TestLinkSurvivesSupervisorRestart(t *testing.T) {
	fake := managedtest.New(t)
	link := managed.NewLink(fake.Socket, managedtest.Token, "0.28.0", nil)
	if _, err := link.Status(context.Background()); err != nil {
		t.Fatal(err)
	}
	fake.Stop()
	link.ForgetStatus()
	if _, err := link.Status(context.Background()); !errors.Is(err, managed.ErrUnavailable) {
		t.Fatalf("status while stopped = %v", err)
	}
	if snapshot := link.Snapshot(); snapshot.State != managed.LinkUnavailable || snapshot.Reason != managed.ReasonUnreachable {
		t.Fatalf("snapshot while stopped = %+v", snapshot)
	}
	if !link.Managed() {
		t.Fatal("the installation stopped being Managed")
	}
	fake.Start(t)
	time.Sleep(5100 * time.Millisecond) // the minimum interval between handshakes
	if _, err := link.Status(context.Background()); err != nil {
		t.Fatalf("status after restart = %v", err)
	}
	if snapshot := link.Snapshot(); snapshot.State != managed.LinkConnected {
		t.Fatalf("snapshot after restart = %+v", snapshot)
	}
}

func TestLinkReportsIncompatibleProtocol(t *testing.T) {
	fake := managedtest.New(t)
	fake.SetProtocol(2)
	link := managed.NewLink(fake.Socket, managedtest.Token, "0.28.0", nil)
	if _, err := link.Status(context.Background()); !errors.Is(err, managed.ErrIncompatible) {
		t.Fatalf("status = %v", err)
	}
	if snapshot := link.Snapshot(); snapshot.State != managed.LinkIncompatible {
		t.Fatalf("snapshot = %+v", snapshot)
	}
}

func TestLinkReportsRejectedCredential(t *testing.T) {
	fake := managedtest.New(t)
	link := managed.NewLink(fake.Socket, "rotated-away", "0.28.0", nil)
	if _, err := link.Status(context.Background()); err == nil {
		t.Fatal("a wrong credential was accepted")
	}
	if snapshot := link.Snapshot(); snapshot.State != managed.LinkUnavailable || snapshot.Reason != managed.ReasonCredentialRejected {
		t.Fatalf("snapshot = %+v", snapshot)
	}
}

func TestNilLinkIsContainer(t *testing.T) {
	var link *managed.Link
	if link.Managed() || link.Supports("status") || link.Snapshot().Handshake != nil {
		t.Fatal("a nil link claims to be Managed")
	}
	if _, err := link.Status(context.Background()); !errors.Is(err, managed.ErrNotManaged) {
		t.Fatalf("status = %v", err)
	}
}

func TestDescribeOwnership(t *testing.T) {
	variables := []config.Variable{
		{Name: "TILECAST_PUBLIC_URL", Section: config.SectionNetwork, Set: true, Value: "http://192.168.1.20:8080", Default: "http://localhost:8080"},
		{Name: "TILECAST_MEDIA_WORKERS", Section: config.SectionPerformance, Set: true, Value: "2", Default: "2"},
		{Name: "TILECAST_LOG_LEVEL", Section: config.SectionGeneral, Value: "info", Default: "info"},
		{Name: "TILECAST_SMTP_HOST", Section: config.SectionEmail, Value: "", Default: ""},
		{Name: "TILECAST_DATABASE_URL", Section: config.SectionSecurity, Secret: true, Set: true, FromFile: true},
	}
	editable := []string{"TILECAST_SMTP_HOST"}
	byKey := func(settings []managed.Setting) map[string]managed.Setting {
		out := map[string]managed.Setting{}
		for _, setting := range settings {
			out[setting.Key] = setting
		}
		return out
	}

	container := byKey(managed.Describe(variables, false, nil, nil))
	if s := container["TILECAST_PUBLIC_URL"]; s.Owner != managed.OwnerExternal || s.MatchesDefault || s.EditableThrough != "" {
		t.Fatalf("container public URL = %+v", s)
	}
	if s := container["TILECAST_MEDIA_WORKERS"]; s.Owner != managed.OwnerExternal || !s.MatchesDefault {
		t.Fatalf("container media workers = %+v", s)
	}
	if s := container["TILECAST_LOG_LEVEL"]; s.Owner != managed.OwnerDefault || s.Configured {
		t.Fatalf("container log level = %+v", s)
	}
	if s := container["TILECAST_DATABASE_URL"]; s.Value != nil || s.Default != nil || !s.Configured {
		t.Fatalf("a secret exposed a value: %+v", s)
	}

	managedSettings := byKey(managed.Describe(variables, true, []string{"TILECAST_PUBLIC_URL", "TILECAST_DATABASE_URL_FILE"}, editable))
	if s := managedSettings["TILECAST_PUBLIC_URL"]; s.Owner != managed.OwnerInstallation || s.EditableThrough != "" {
		t.Fatalf("managed public URL = %+v", s)
	}
	if s := managedSettings["TILECAST_SMTP_HOST"]; s.Owner != managed.OwnerInstallation || s.EditableThrough != "email" {
		t.Fatalf("managed mail host = %+v", s)
	}
	if s := managedSettings["TILECAST_MEDIA_WORKERS"]; s.Owner != managed.OwnerExternal || s.EditableThrough != "" {
		t.Fatalf("external override = %+v", s)
	}
	if s := managedSettings["TILECAST_DATABASE_URL"]; s.Owner != managed.OwnerInstallation || s.Value != nil {
		t.Fatalf("managed file secret = %+v", s)
	}
	if s := managedSettings["TILECAST_LOG_LEVEL"]; s.Owner != managed.OwnerDefault {
		t.Fatalf("managed log level = %+v", s)
	}
	// Without a handshake nothing is editable.
	if s := byKey(managed.Describe(variables, true, nil, nil))["TILECAST_SMTP_HOST"]; s.EditableThrough != "" {
		t.Fatalf("mail host editable without a Supervisor: %+v", s)
	}
}

func TestValidateEmailChange(t *testing.T) {
	valid := managed.EmailChange{Email: &managed.EmailSettings{Host: "smtp.example.org", Port: 587, Username: "signage", TLS: "starttls"}, Password: managed.PasswordChange{Action: "replace", Value: "secret"}}
	if err := managed.ValidateEmailChange(valid); err != nil {
		t.Fatal(err)
	}
	if err := managed.ValidateEmailChange(managed.EmailChange{Password: managed.PasswordChange{Action: "keep"}}); err != nil {
		t.Fatalf("turning email off = %v", err)
	}
	for name, change := range map[string]func(*managed.EmailChange){
		"scheme":             func(c *managed.EmailChange) { c.Email.Host = "smtps://smtp.example.org" },
		"port in host":       func(c *managed.EmailChange) { c.Email.Host = "smtp.example.org:465" },
		"newline":            func(c *managed.EmailChange) { c.Email.Host = "smtp.example.org\nX=1" },
		"zoned IPv6":         func(c *managed.EmailChange) { c.Email.Host = "fe80::1%eth0" },
		"zoned IPv6 newline": func(c *managed.EmailChange) { c.Email.Host = "fe80::1%eth0\nX=1" },
		"port":               func(c *managed.EmailChange) { c.Email.Port = 70000 },
		"tls":                func(c *managed.EmailChange) { c.Email.TLS = "ssl" },
		"plaintext over tls": func(c *managed.EmailChange) { c.Email.AllowPlaintextAuth = true },
		"insecure without":   func(c *managed.EmailChange) { c.Email.TLS = "none"; c.Email.AllowInsecure = true },
		"value with keep":    func(c *managed.EmailChange) { c.Password.Action = "keep" },
		"multi-line":         func(c *managed.EmailChange) { c.Password.Value = "a\nb" },
		"no username":        func(c *managed.EmailChange) { c.Email.Username = "" },
		"passwordSet":        func(c *managed.EmailChange) { c.Email.PasswordSet = true },
		"action":             func(c *managed.EmailChange) { c.Password.Action = "show" },
	} {
		settings := *valid.Email
		candidate := managed.EmailChange{Email: &settings, Password: valid.Password}
		change(&candidate)
		if err := managed.ValidateEmailChange(candidate); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

// One Studio page asks for the status several times at once; the
// Supervisor receives one request.
func TestStatusIsSharedBetweenConcurrentCallers(t *testing.T) {
	fake := managedtest.New(t)
	link := managed.NewLink(fake.Socket, managedtest.Token, "0.28.0", nil)
	done := make(chan error, 8)
	for range 8 {
		go func() {
			_, err := link.Status(context.Background())
			done <- err
		}()
	}
	for range 8 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	count := 0
	for _, request := range fake.Requests() {
		if request.Path == "/v1/status" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("%d status requests reached the Supervisor", count)
	}
}
