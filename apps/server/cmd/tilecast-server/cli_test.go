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
