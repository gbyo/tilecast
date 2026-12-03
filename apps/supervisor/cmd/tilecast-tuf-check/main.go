// Command tilecast-tuf-check verifies a published Tilecast Managed TUF
// repository with the Supervisor's own client and writes a JSON report.
// It is the publication check of a release (the tuf.json evidence of
// scripts/release/managed_readiness.py) and the scheduled monitor of the
// repository: it fails when the metadata does not verify, when a release
// is not listed, or when a role expires within --warn.
//
// It is a maintainer tool and is not part of the tilecast-supervisor
// package. Without --trust-root it uses the anchor compiled into this
// build, so it checks exactly what an installed Supervisor would accept.
//
//	go run ./cmd/tilecast-tuf-check --version 0.30.0 --channel stable
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
)

type report struct {
	CheckedAt   time.Time                    `json:"checkedAt"`
	MetadataURL string                       `json:"metadataUrl"`
	Version     string                       `json:"version,omitempty"`
	Channels    map[string]string            `json:"channels"`
	Listed      bool                         `json:"listed"`
	Expired     bool                         `json:"expired"`
	Roles       map[string]release.RoleState `json:"roles,omitempty"`
	Warnings    []string                     `json:"warnings"`
	Error       string                       `json:"error,omitempty"`
}

func main() {
	version := flag.String("version", "", "release that must be listed, for example 0.30.0")
	channel := flag.String("channel", "", "channel that must offer --version (stable or beta)")
	root := flag.String("trust-root", "", "root.json of another repository; default: the compiled-in anchor")
	metadataURL := flag.String("metadata-url", "", "metadata URL that goes with --trust-root")
	targetsURL := flag.String("targets-url", "", "targets URL that goes with --trust-root")
	warn := flag.Duration("warn", 12*time.Hour, "fail when a role expires within this time")
	out := flag.String("out", "", "write the report to this file as well")
	flag.Parse()

	result := check(*version, *channel, *root, *metadataURL, *targetsURL, *warn)
	data, _ := json.MarshalIndent(result, "", "  ")
	data = append(data, '\n')
	os.Stdout.Write(data)
	if *out != "" {
		if err := os.WriteFile(*out, data, 0o644); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
	}
	if result.Error != "" || !result.Listed || len(result.Warnings) > 0 {
		os.Exit(1)
	}
}

func check(version, channel, root, metadataURL, targetsURL string, warn time.Duration) report {
	now := time.Now().UTC()
	result := report{CheckedAt: now, Channels: map[string]string{}, Warnings: []string{}}
	repository, err := repositoryFrom(root, metadataURL, targetsURL)
	if err != nil {
		result.Error = err.Error()
		return result
	}
	result.MetadataURL = repository.MetadataURL
	// A fresh cache every time: the check must not trust an earlier run.
	dir, err := os.MkdirTemp("", "tilecast-tuf-check-")
	if err != nil {
		result.Error = err.Error()
		return result
	}
	defer os.RemoveAll(dir)
	client, err := release.NewClient(repository, dir)
	if err != nil {
		result.Error = err.Error()
		return result
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	session, err := client.Refresh(ctx)
	if err != nil {
		result.Error = err.Error()
		result.Expired = errors.Is(err, release.ErrMetadataExpired)
		return result
	}
	for _, name := range []string{"stable", "beta"} {
		if pointer, err := session.Channel(name); err == nil {
			result.Channels[name] = pointer.Version
		}
	}
	result.Version = version
	switch {
	case version == "":
		result.Listed = len(result.Channels) > 0
		// Channel pointers and release inventories have separate delegations.
		// Resolve every advertised release so that the monitor verifies both.
		for _, name := range []string{"stable", "beta"} {
			if offered, ok := result.Channels[name]; ok {
				if _, err := session.Resolve(name, offered); err != nil {
					result.Listed = false
					result.Error = fmt.Sprintf("the %s channel: %v", name, err)
					result.Expired = errors.Is(err, release.ErrMetadataExpired)
					break
				}
			}
		}
	case channel != "":
		_, err := session.Resolve(channel, version)
		result.Listed = err == nil && result.Channels[channel] == version
		if err != nil {
			result.Error = err.Error()
		} else if !result.Listed {
			result.Error = fmt.Sprintf("the %s channel offers %q, not %s", channel, result.Channels[channel], version)
		}
	default:
		_, err := session.Inventory(version)
		result.Listed = err == nil
		if err != nil {
			result.Error = err.Error()
		}
	}
	// Delegated roles are loaded lazily during target lookup.
	result.Roles = session.Expiry()
	for role, state := range result.Roles {
		if state.Expires.Sub(now) < warn {
			result.Warnings = append(result.Warnings, fmt.Sprintf("%s version %d expires at %s", role, state.Version, state.Expires.Format(time.RFC3339)))
		}
	}
	return result
}

func repositoryFrom(root, metadataURL, targetsURL string) (release.Repository, error) {
	if root == "" && metadataURL == "" && targetsURL == "" {
		return release.EmbeddedRepository()
	}
	if root == "" || metadataURL == "" || targetsURL == "" {
		return release.Repository{}, errors.New("--trust-root, --metadata-url, and --targets-url go together")
	}
	data, err := os.ReadFile(root)
	if err != nil {
		return release.Repository{}, err
	}
	return release.Repository{MetadataURL: metadataURL, TargetsURL: targetsURL, Root: data}, nil
}
