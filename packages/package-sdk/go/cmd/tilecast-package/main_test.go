package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sample = "../../../../package-samples/repository-status"

func TestValidateAndPack(t *testing.T) {
	var out bytes.Buffer
	if err := run([]string{"validate", sample}, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "example.repository-status 2.0.0: manifest version 6") {
		t.Fatalf("validate said %q", out.String())
	}
	dir := t.TempDir()
	layoutDir, digestFile := filepath.Join(dir, "oci"), filepath.Join(dir, "digest.txt")
	out.Reset()
	if err := run([]string{"pack", "-o", layoutDir, "-digest-file", digestFile, sample}, &out); err != nil {
		t.Fatal(err)
	}
	written, err := os.ReadFile(digestFile)
	if err != nil || string(written) != out.String() || !strings.HasPrefix(out.String(), "sha256:") {
		t.Fatalf("digest %q, file %q %v", out.String(), written, err)
	}
	if err := run([]string{"validate", t.TempDir()}, &out); err == nil {
		t.Fatal("validated a directory without a manifest")
	}
	if err := run([]string{"publish"}, &out); err == nil {
		t.Fatal("accepted an unknown command")
	}
}
