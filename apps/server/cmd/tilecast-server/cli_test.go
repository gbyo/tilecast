package main

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// Every command the usage text offers must reach runCLI instead of being
// refused as unknown.
func TestUsageCommandsAreRouted(t *testing.T) {
	commands := regexp.MustCompile(`(?m)^  tilecast-server ([a-z-]+) `).FindAllStringSubmatch(usageText, -1)
	if len(commands) == 0 {
		t.Fatal("no commands found in the usage text")
	}
	for _, match := range commands {
		if command := match[1]; command != "serve" && !cliCommands[command] {
			t.Errorf("usage lists %q, but main does not route it to the CLI", command)
		}
	}
}

func TestReadNewPasswordFromAPipe(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stdin")
	if err := os.WriteFile(path, []byte("correct horse battery staple\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	in, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	password, err := readNewPassword(in, os.Stderr, "Owner", "owner", "owner")
	if err != nil || password != "correct horse battery staple" {
		t.Fatalf("password %q err %v", password, err)
	}
}

func TestValidateSecretsArgs(t *testing.T) {
	for _, tc := range []struct {
		args []string
		help bool
		bad  bool
	}{
		{args: []string{"prune-keks", "--help"}, help: true},
		{args: []string{"rotate-kek", "-h"}, help: true},
		{args: []string{"rotate-dek", "--help"}, help: true},
		{args: []string{"rotate-dek", "--migrate-now"}},
		{args: []string{"prune-keks", "--unknown"}, bad: true},
		{args: []string{"rotate-kek", "extra"}, bad: true},
		{args: []string{"status", "extra"}, bad: true},
		{args: []string{"import-kek", "--unknown"}, bad: true},
		{args: []string{"export-kek", "keys.json"}},
		{args: []string{"import-kek", "keys.json"}},
		{args: []string{"export-kek"}, bad: true},
		{args: []string{"unknown"}, bad: true},
	} {
		help, err := validateSecretsArgs(tc.args)
		if help != tc.help || (err != nil) != tc.bad {
			t.Errorf("%v: help=%v err=%v", tc.args, help, err)
		}
	}
}
