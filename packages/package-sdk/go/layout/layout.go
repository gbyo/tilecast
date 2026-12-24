// Package layout builds the OCI image layout a Tilecast extension package
// travels as. The Server's verifier reads the same shape, and the Server
// writes its own test layouts through Write, so the publish tooling and the
// verifier cannot disagree.
//
// The output is reproducible: the same package directory gives the same
// artifact digest on every machine. The archive holds regular files only,
// sorted by path, with fixed modes, owners, and times, and the gzip header
// carries no name, time, or operating system.
package layout

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// Tilecast OCI media types, version 1.
const (
	ArtifactType     = "application/vnd.tilecast.package.v1+json"
	MediaTypeConfig  = "application/vnd.tilecast.package.config.v1+json"
	MediaTypeContent = "application/vnd.tilecast.package.content.v1.tar+gzip"
	MediaTypeImage   = "application/vnd.oci.image.manifest.v1+json"
	MediaTypeIndex   = "application/vnd.oci.image.index.v1+json"
	// RefName names the image in the layout index, so registry tools copy
	// it as `<layout>:package`.
	RefName = "package"
)

// Bounds the Server applies when it extracts a package. Pack refuses a
// package that the Server would refuse.
const (
	MaxFiles          = 4096
	MaxFileBytes      = 256 << 20
	MaxBytes          = 1 << 30
	MaxEntryPathDepth = 32
	MaxEntryPathBytes = 1024
	// MaxLayerBytes bounds the compressed content layer, the one blob the
	// Server reads whole.
	MaxLayerBytes = 256 << 20
	// ManifestFile is the package manifest at the root of a package.
	ManifestFile = "tilecast.package.json"
)

// ValidateEntryPathBounds applies the path ceilings shared by packaging and
// extraction. Callers separately validate containment and file type.
func ValidateEntryPathBounds(name string) error {
	if len(name) > MaxEntryPathBytes {
		return fmt.Errorf("package content: entry name exceeds %d bytes", MaxEntryPathBytes)
	}
	if strings.Count(strings.Trim(name, "/"), "/")+1 > MaxEntryPathDepth {
		return fmt.Errorf("package content: entry %q is deeper than %d levels", name, MaxEntryPathDepth)
	}
	return nil
}

// Files lists the package files that go into the content archive, as
// slash-separated paths relative to dir, sorted: the runtime module, the
// Studio UI entry, and every file below each contribution path. A missing
// path, a link, or a path outside dir is an error.
func Files(dir string, manifest packagemanifest.Manifest) ([]string, error) {
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	add := func(name string) error {
		clean, err := inside(name)
		if err != nil {
			return err
		}
		if err := unlinked(root, clean); err != nil {
			return fmt.Errorf("package file %s: %w", name, err)
		}
		info, err := os.Lstat(filepath.Join(dir, filepath.FromSlash(clean)))
		if err != nil {
			return fmt.Errorf("package file %s: %w", name, err)
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("package file %s is not a regular file", name)
		}
		seen[clean] = true
		return nil
	}
	if manifest.Runtime != nil {
		if err := add(manifest.Runtime.Module); err != nil {
			return nil, err
		}
	}
	if manifest.Capabilities != nil && manifest.Capabilities.StudioUI != nil {
		if err := add(manifest.Capabilities.StudioUI.Entry); err != nil {
			return nil, err
		}
	}
	for _, contribution := range manifest.Contributions {
		contributionRoot, err := inside(contribution.Path)
		if err != nil {
			return nil, err
		}
		err = filepath.WalkDir(filepath.Join(dir, filepath.FromSlash(contributionRoot)), func(full string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() {
				return nil
			}
			if !entry.Type().IsRegular() {
				return fmt.Errorf("package file %s is not a regular file", full)
			}
			relative, err := filepath.Rel(dir, full)
			if err != nil {
				return err
			}
			if err := unlinked(root, filepath.ToSlash(relative)); err != nil {
				return fmt.Errorf("package file %s: %w", full, err)
			}
			seen[filepath.ToSlash(relative)] = true
			return nil
		})
		if err != nil {
			return nil, fmt.Errorf("contribution %s: %w", contribution.Path, err)
		}
	}
	files := make([]string, 0, len(seen))
	for name := range seen {
		if err := ValidateEntryPathBounds(name); err != nil {
			return nil, err
		}
		files = append(files, name)
	}
	slices.Sort(files)
	if len(files) > MaxFiles {
		return nil, fmt.Errorf("package has %d files, more than %d", len(files), MaxFiles)
	}
	return files, nil
}

// unlinked refuses a package path with a link in any component. Lstat on the
// file alone misses a linked parent directory, which would archive files
// from outside the package. root is the package directory with its own links
// resolved.
func unlinked(root, name string) error {
	full := filepath.Join(root, filepath.FromSlash(name))
	resolved, err := filepath.EvalSymlinks(full)
	if err != nil {
		return err
	}
	if resolved != full {
		return errors.New("a path through a link is not part of the package")
	}
	return nil
}

// inside cleans a manifest path and refuses one that leaves the package.
func inside(name string) (string, error) {
	clean := path.Clean(strings.TrimPrefix(name, "./"))
	if name == "" || path.IsAbs(clean) || clean == "." || clean == ".." || strings.HasPrefix(clean, "../") || strings.Contains(name, "\\") {
		return "", fmt.Errorf("package path %q leaves the package", name)
	}
	return clean, nil
}

// Content builds the reproducible gzip tar of files below dir.
func Content(dir string, files []string) ([]byte, error) {
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	zipped, err := gzip.NewWriterLevel(&out, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	archive := tar.NewWriter(zipped)
	var total int64
	for _, name := range files {
		if err := ValidateEntryPathBounds(name); err != nil {
			return nil, err
		}
		clean, err := inside(name)
		if err != nil {
			return nil, err
		}
		if err := unlinked(root, clean); err != nil {
			return nil, fmt.Errorf("package file %s: %w", name, err)
		}
		data, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(clean)))
		if err != nil {
			return nil, err
		}
		if len(data) > MaxFileBytes {
			return nil, fmt.Errorf("package file %s exceeds %d bytes", name, MaxFileBytes)
		}
		if total += int64(len(data)); total > MaxBytes {
			return nil, fmt.Errorf("package content exceeds %d bytes", MaxBytes)
		}
		header := &tar.Header{Name: name, Mode: 0o644, Size: int64(len(data)), Typeflag: tar.TypeReg, Format: tar.FormatPAX}
		if len(name) <= 100 {
			header.Format = tar.FormatUSTAR
		}
		if err := archive.WriteHeader(header); err != nil {
			return nil, fmt.Errorf("package file %s: %w", name, err)
		}
		if _, err := archive.Write(data); err != nil {
			return nil, err
		}
	}
	if err := archive.Close(); err != nil {
		return nil, err
	}
	if err := zipped.Close(); err != nil {
		return nil, err
	}
	if out.Len() > MaxLayerBytes {
		return nil, fmt.Errorf("compressed package content is %d bytes, more than the %d the Server reads", out.Len(), MaxLayerBytes)
	}
	return out.Bytes(), nil
}

// Pack reads, validates, and archives the package in dir, and writes its OCI
// image layout to out. It answers the artifact digest a registry will report
// for the pushed image.
func Pack(dir, out string) (string, packagemanifest.Manifest, error) {
	raw, err := os.ReadFile(filepath.Join(dir, ManifestFile))
	if err != nil {
		return "", packagemanifest.Manifest{}, err
	}
	manifest, err := packagemanifest.Parse(raw)
	if err != nil {
		return "", packagemanifest.Manifest{}, fmt.Errorf("%s: %w", ManifestFile, err)
	}
	files, err := Files(dir, manifest)
	if err != nil {
		return "", manifest, err
	}
	content, err := Content(dir, files)
	if err != nil {
		return "", manifest, err
	}
	var config bytes.Buffer
	if err := json.Compact(&config, raw); err != nil {
		return "", manifest, err
	}
	digest, err := Write(out, config.Bytes(), content)
	return digest, manifest, err
}

type descriptor struct {
	MediaType    string            `json:"mediaType"`
	Digest       string            `json:"digest"`
	Size         int64             `json:"size"`
	ArtifactType string            `json:"artifactType,omitempty"`
	Annotations  map[string]string `json:"annotations,omitempty"`
}

// Write writes one package as an OCI image layout below dir: the manifest as
// the config blob and content as a single gzip tar layer. It answers the
// image manifest digest.
func Write(dir string, manifestJSON, content []byte) (digest string, err error) {
	if err := os.MkdirAll(filepath.Join(dir, "blobs", "sha256"), 0o755); err != nil {
		return "", err
	}
	config, err := blob(dir, MediaTypeConfig, manifestJSON)
	if err != nil {
		return "", err
	}
	layer, err := blob(dir, MediaTypeContent, content)
	if err != nil {
		return "", err
	}
	image, err := json.Marshal(struct {
		SchemaVersion int          `json:"schemaVersion"`
		MediaType     string       `json:"mediaType"`
		ArtifactType  string       `json:"artifactType"`
		Config        descriptor   `json:"config"`
		Layers        []descriptor `json:"layers"`
	}{2, MediaTypeImage, ArtifactType, config, []descriptor{layer}})
	if err != nil {
		return "", err
	}
	described, err := blob(dir, MediaTypeImage, image)
	if err != nil {
		return "", err
	}
	described.ArtifactType = ArtifactType
	described.Annotations = map[string]string{"org.opencontainers.image.ref.name": RefName}
	index, err := json.Marshal(struct {
		SchemaVersion int          `json:"schemaVersion"`
		MediaType     string       `json:"mediaType"`
		Manifests     []descriptor `json:"manifests"`
	}{2, MediaTypeIndex, []descriptor{described}})
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(dir, "index.json"), index, 0o644); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(dir, "oci-layout"), []byte(`{"imageLayoutVersion":"1.0.0"}`+"\n"), 0o644); err != nil {
		return "", err
	}
	return described.Digest, nil
}

func blob(dir, mediaType string, data []byte) (descriptor, error) {
	sum := sha256.Sum256(data)
	encoded := hex.EncodeToString(sum[:])
	if err := os.WriteFile(filepath.Join(dir, "blobs", "sha256", encoded), data, 0o644); err != nil {
		return descriptor{}, fmt.Errorf("write blob %s: %w", encoded, err)
	}
	return descriptor{MediaType: mediaType, Digest: "sha256:" + encoded, Size: int64(len(data))}, nil
}

// ErrNotEmpty answers a layout directory that already holds files.
var ErrNotEmpty = errors.New("output directory is not empty")

// Clean prepares out for a new layout: it creates the directory, and
// refuses one that holds anything other than an earlier layout.
func Clean(out string) error {
	entries, err := os.ReadDir(out)
	if errors.Is(err, fs.ErrNotExist) {
		return os.MkdirAll(out, 0o755)
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		switch entry.Name() {
		case "blobs", "index.json", "oci-layout":
		default:
			return fmt.Errorf("%w: %s holds %s", ErrNotEmpty, out, entry.Name())
		}
	}
	for _, name := range []string{"blobs", "index.json", "oci-layout"} {
		if err := os.RemoveAll(filepath.Join(out, name)); err != nil {
			return err
		}
	}
	return os.MkdirAll(out, 0o755)
}
