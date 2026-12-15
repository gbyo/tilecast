// Command tilecast-package checks and packs a Tilecast extension package.
//
//	tilecast-package validate [dir]
//	tilecast-package pack [-o build/oci] [-digest-file build/artifact-digest.txt] [dir]
//
// validate parses tilecast.package.json with the parser the Server uses and
// checks that every file the manifest names is inside the package. pack also
// writes the reproducible OCI image layout and prints its digest. Copy the
// layout to a registry with `oras cp --from-oci-layout <dir>:package <ref>`.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/tilecast/tilecast/packages/package-sdk/go/layout"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "tilecast-package:", err)
		os.Exit(1)
	}
}

const usage = `usage:
  tilecast-package validate [dir]
  tilecast-package pack [-o build/oci] [-digest-file file] [dir]`

func run(args []string, stdout io.Writer) error {
	if len(args) == 0 {
		return errors.New(usage)
	}
	switch args[0] {
	case "validate":
		flags := flag.NewFlagSet("validate", flag.ContinueOnError)
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		dir, err := packageDir(flags)
		if err != nil {
			return err
		}
		manifest, files, err := validate(dir)
		if err != nil {
			return err
		}
		fmt.Fprintf(stdout, "%s %s: manifest version %d, %d package files\n", manifest.PackageID, manifest.PackageVersion, manifest.APIVersion, len(files))
		return nil
	case "pack":
		flags := flag.NewFlagSet("pack", flag.ContinueOnError)
		out := flags.String("o", filepath.Join("build", "oci"), "OCI image layout directory to write")
		digestFile := flags.String("digest-file", "", "also write the artifact digest to this file")
		if err := flags.Parse(args[1:]); err != nil {
			return err
		}
		dir, err := packageDir(flags)
		if err != nil {
			return err
		}
		if err := layout.Clean(*out); err != nil {
			return err
		}
		digest, _, err := layout.Pack(dir, *out)
		if err != nil {
			return err
		}
		if *digestFile != "" {
			if err := os.WriteFile(*digestFile, []byte(digest+"\n"), 0o644); err != nil {
				return err
			}
		}
		fmt.Fprintln(stdout, digest)
		return nil
	default:
		return fmt.Errorf("unknown command %q\n%s", args[0], usage)
	}
}

func packageDir(flags *flag.FlagSet) (string, error) {
	switch flags.NArg() {
	case 0:
		return ".", nil
	case 1:
		return flags.Arg(0), nil
	default:
		return "", errors.New(usage)
	}
}

func validate(dir string) (packagemanifest.Manifest, []string, error) {
	raw, err := os.ReadFile(filepath.Join(dir, layout.ManifestFile))
	if err != nil {
		return packagemanifest.Manifest{}, nil, err
	}
	manifest, err := packagemanifest.Parse(raw)
	if err != nil {
		return packagemanifest.Manifest{}, nil, fmt.Errorf("%s: %w", layout.ManifestFile, err)
	}
	files, err := layout.Files(dir, manifest)
	return manifest, files, err
}
