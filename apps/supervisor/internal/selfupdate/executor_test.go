package selfupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeHost plays dpkg and systemd. It "installs" a package by recording
// its version, and reports health from a script.
type fakeHost struct {
	mu        sync.Mutex
	dir       Dir
	installed string
	calls     []string
	// lockedFor answers dpkg with a lock error this many times.
	lockedFor int
	// failInstall fails dpkg for this Debian version.
	failInstall string
	// healthy reports the running Supervisor version; empty is down.
	healthy func(installed string) (string, int, error)
	fields  map[string][3]string
	// beforeInstall simulates a package post-install script opening state.
	beforeInstall func(string) error
}

func (h *fakeHost) Run(_ context.Context, name string, args ...string) ([]byte, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.calls = append(h.calls, name+" "+strings.Join(args, " "))
	switch name {
	case "dpkg-deb":
		path := args[len(args)-1]
		fields, ok := h.fields[filepath.Base(path)]
		if !ok {
			return nil, errors.New("not a package")
		}
		return []byte(strings.Join(fields[:], "\t") + "\n"), nil
	case "dpkg":
		if args[0] == "--configure" {
			return nil, nil
		}
		if h.lockedFor > 0 {
			h.lockedFor--
			return []byte("dpkg: error: dpkg frontend lock was locked by another process"), errors.New("exit status 2")
		}
		file := filepath.Base(args[len(args)-1])
		fields := h.fields[file]
		if fields[1] == h.failInstall {
			return []byte("dpkg: error processing package tilecast-supervisor (--install):\n subprocess installed post-installation script returned error exit status 1"), errors.New("exit status 1")
		}
		if h.beforeInstall != nil {
			if err := h.beforeInstall(fields[1]); err != nil {
				return nil, err
			}
		}
		h.installed = fields[1]
		return nil, nil
	case "dpkg-query":
		return []byte(h.installed + "\tii "), nil
	case "systemctl":
		return nil, nil
	}
	return nil, fmt.Errorf("unexpected command %s", name)
}

func (h *fakeHost) Healthy(context.Context) (string, int, error) {
	h.mu.Lock()
	installed := h.installed
	h.mu.Unlock()
	return h.healthy(installed)
}

func writePackage(t *testing.T, dir Dir, version string) Package {
	t.Helper()
	content := []byte("package " + version)
	sum := sha256.Sum256(content)
	p := Package{Version: version, DebianVersion: DebianVersion(version), Architecture: "amd64", File: FileName(version, "amd64"), SHA256: hex.EncodeToString(sum[:]), SizeBytes: int64(len(content))}
	if err := os.WriteFile(dir.Path(p.File), content, 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func setup(t *testing.T) (*Executor, *fakeHost, Request) {
	t.Helper()
	dir := Dir(filepath.Join(t.TempDir(), "packages"))
	if err := dir.Ensure(); err != nil {
		t.Fatal(err)
	}
	previous := writePackage(t, dir, "0.27.0")
	candidate := writePackage(t, dir, "0.28.0-beta.1")
	host := &fakeHost{dir: dir, installed: previous.DebianVersion, fields: map[string][3]string{
		previous.File:  {PackageName, previous.DebianVersion, "amd64"},
		candidate.File: {PackageName, candidate.DebianVersion, "amd64"},
	}}
	host.healthy = func(installed string) (string, int, error) {
		return strings.Replace(installed, "~beta.", "-beta.", 1), 1, nil
	}
	state := filepath.Join(t.TempDir(), "supervisor.db")
	if err := os.WriteFile(state, []byte("state before"), 0o600); err != nil {
		t.Fatal(err)
	}
	request := Request{ID: "6f1c8a2e-0d4b-4c5e-9a7f-3b2d1e0c9f8a", JobID: "job", Candidate: candidate, Previous: previous, Protocol: 1, CreatedAt: time.Now()}
	if err := dir.WriteRequest(request); err != nil {
		t.Fatal(err)
	}
	executor := &Executor{Dir: dir, Host: host, StateFile: state, Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), LockWait: time.Second, HealthWait: 300 * time.Millisecond, Poll: 10 * time.Millisecond}
	return executor, host, request
}

func TestExecutorInstallsAndVerifiesTheNewSupervisor(t *testing.T) {
	executor, host, _ := setup(t)
	host.lockedFor = 2
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	result, err := executor.Dir.ReadResult()
	if err != nil || result == nil || result.Result != ResultSucceeded {
		t.Fatalf("result = %+v, %v", result, err)
	}
	if host.installed != "0.28.0~beta.1" {
		t.Fatalf("installed %s", host.installed)
	}
	if request, _ := executor.Dir.ReadRequest(); request != nil {
		t.Fatal("the request was not removed")
	}
}

func TestExecutorRollsBackWhenTheNewSupervisorDoesNotAnswer(t *testing.T) {
	executor, host, _ := setup(t)
	host.healthy = func(installed string) (string, int, error) {
		if installed == "0.28.0~beta.1" {
			return "", 0, errors.New("connection refused")
		}
		return "0.27.0", 1, nil
	}
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	result, _ := executor.Dir.ReadResult()
	if result.Result != ResultRolledBack || result.Code != "health_failed" || host.installed != "0.27.0" {
		t.Fatalf("result = %+v, installed %s", result, host.installed)
	}
	if content, _ := os.ReadFile(executor.StateFile); string(content) != "state before" {
		t.Fatalf("the state file was not restored: %q", content)
	}
}

func TestExecutorRollsBackAFailedInstallation(t *testing.T) {
	executor, host, _ := setup(t)
	host.failInstall = "0.28.0~beta.1"
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	result, _ := executor.Dir.ReadResult()
	if result.Result != ResultRolledBack || result.Code != "install_failed" || host.installed != "0.27.0" {
		t.Fatalf("result = %+v, installed %s", result, host.installed)
	}
}

func TestExecutorReportsAFailedRollback(t *testing.T) {
	executor, host, _ := setup(t)
	host.failInstall = "0.28.0~beta.1"
	host.healthy = func(string) (string, int, error) { return "", 0, errors.New("down") }
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	result, _ := executor.Dir.ReadResult()
	if result.Result != ResultRollbackFailed {
		t.Fatalf("result = %+v", result)
	}
	pending, err := executor.Dir.ReadRequest()
	if err != nil || pending == nil || pending.Phase != "rolling-back" {
		t.Fatalf("rollback request = %+v, error = %v", pending, err)
	}
}

func TestExecutorRefusesAPackageThatDoesNotVerify(t *testing.T) {
	executor, host, request := setup(t)
	if err := os.WriteFile(executor.Dir.Path(request.Candidate.File), []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	result, _ := executor.Dir.ReadResult()
	if result.Code != "package_invalid" || host.installed != "0.27.0" {
		t.Fatalf("result = %+v", result)
	}
	for _, call := range host.calls {
		if strings.HasPrefix(call, "dpkg --") {
			t.Fatalf("dpkg ran for a package that does not verify: %v", host.calls)
		}
	}
}

func TestExecutorRefusesTheWrongPackageIdentity(t *testing.T) {
	executor, host, request := setup(t)
	host.fields[request.Candidate.File] = [3]string{"tilecast-other", request.Candidate.DebianVersion, "amd64"}
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	result, _ := executor.Dir.ReadResult()
	if result.Code != "package_invalid" {
		t.Fatalf("result = %+v", result)
	}
	host.fields[request.Candidate.File] = [3]string{PackageName, request.Candidate.DebianVersion, "arm64"}
	_ = executor.Dir.WriteRequest(request)
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	if result, _ := executor.Dir.ReadResult(); result.Code != "package_invalid" {
		t.Fatalf("wrong architecture result = %+v", result)
	}
}

func TestExecutorResumesAfterAnInterruptedInstallation(t *testing.T) {
	executor, host, request := setup(t)
	// A reboot hit after dpkg ran but before verification.
	request.Phase = "verifying"
	host.installed = request.Candidate.DebianVersion
	if err := executor.Dir.WriteRequest(request); err != nil {
		t.Fatal(err)
	}
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	if result, _ := executor.Dir.ReadResult(); result.Result != ResultSucceeded {
		t.Fatalf("result = %+v", result)
	}
	for _, call := range host.calls {
		if strings.HasPrefix(call, "dpkg --force-confdef") {
			t.Fatal("a verified installation was installed again")
		}
	}
}

func TestRequestRefusesUnsafeFiles(t *testing.T) {
	dir := Dir(t.TempDir())
	for _, p := range []Package{
		{Version: "0.28.0", DebianVersion: "0.28.0", Architecture: "amd64", File: "../../usr/bin/x.deb", SHA256: strings.Repeat("a", 64), SizeBytes: 1},
		{Version: "0.28.0", DebianVersion: "0.28.0", Architecture: "i386", File: FileName("0.28.0", "i386"), SHA256: strings.Repeat("a", 64), SizeBytes: 1},
		{Version: "0.28.0", DebianVersion: "0.28.0", Architecture: "amd64", File: FileName("0.28.0", "amd64"), SHA256: "short", SizeBytes: 1},
	} {
		if err := p.Validate(); err == nil {
			t.Errorf("%+v was accepted", p)
		}
	}
	_ = dir
	if DebianVersion("0.28.0-beta.2") != "0.28.0~beta.2" {
		t.Fatal("a beta must sort before its stable release")
	}
}

func TestRollbackRestoresStateBeforePackageCanStartService(t *testing.T) {
	executor, host, request := setup(t)
	host.beforeInstall = func(version string) error {
		if version == request.Candidate.DebianVersion {
			return os.WriteFile(executor.StateFile, []byte("new schema"), 0o600)
		}
		data, err := os.ReadFile(executor.StateFile)
		if err != nil || string(data) != "state before" {
			return fmt.Errorf("old service opened wrong state: %q, %v", data, err)
		}
		return nil
	}
	host.healthy = func(installed string) (string, int, error) {
		if installed == request.Candidate.DebianVersion {
			return "", 0, errors.New("not ready")
		}
		return request.Previous.Version, 1, nil
	}
	if err := executor.Execute(context.Background()); err != nil {
		t.Fatal(err)
	}
	result, err := executor.Dir.ReadResult()
	if err != nil || result == nil || result.Result != ResultRolledBack {
		t.Fatalf("result = %+v, %v", result, err)
	}
}
