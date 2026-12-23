package version

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestDefaultBuildIsUnmistakablyDevelopment(t *testing.T) {
	t.Cleanup(func() {
		Version = DevelopmentVersion
		Channel = ChannelDevelopment
	})
	Version = DevelopmentVersion
	Channel = ChannelDevelopment
	if Display() != DevelopmentVersion {
		t.Fatalf("default display = %q, want %q", Display(), DevelopmentVersion)
	}
	if !strings.HasSuffix(Display(), "-dev") {
		t.Fatalf("default display %q must carry a -dev suffix", Display())
	}
}

func TestDisplayMarksDevelopmentBuilds(t *testing.T) {
	t.Cleanup(func() {
		Version = DevelopmentVersion
		Channel = ChannelDevelopment
	})
	Channel = ChannelDevelopment
	// Even if a development build somehow carries a bare version string,
	// it must never present itself as a Stable release.
	Version = "0.11.0"
	if got := Display(); got != "0.11.0-dev" {
		t.Fatalf("development display = %q, want %q", got, "0.11.0-dev")
	}
}

func TestDisplayReportsInjectedVersionForStable(t *testing.T) {
	t.Cleanup(func() {
		Version = DevelopmentVersion
		Channel = ChannelDevelopment
	})
	// The release workflow injects the tag version with channel=stable.
	Version = "0.11.0"
	Channel = ChannelStable
	if got := Display(); got != "0.11.0" {
		t.Fatalf("stable display = %q, want %q", got, "0.11.0")
	}
}

func TestDisplayReportsInjectedVersionForBeta(t *testing.T) {
	t.Cleanup(func() {
		Version = DevelopmentVersion
		Channel = ChannelDevelopment
	})
	Version = "0.26.0-beta.1"
	Channel = ChannelBeta
	if got := Display(); got != "0.26.0-beta.1" {
		t.Fatalf("beta display = %q, want %q", got, "0.26.0-beta.1")
	}
	if !IsRelease() {
		t.Fatal("a beta build is a release build")
	}
	Channel = ChannelDevelopment
	if IsRelease() {
		t.Fatal("a development build is not a release build")
	}
}

func TestParseReleaseTag(t *testing.T) {
	cases := []struct {
		tag     string
		version string
		channel string
		valid   bool
	}{
		{"v0.26.0", "0.26.0", ChannelStable, true},
		{"v1.2.3", "1.2.3", ChannelStable, true},
		{"v0.26.0-beta.1", "0.26.0-beta.1", ChannelBeta, true},
		{"v0.26.0-beta.98", "0.26.0-beta.98", ChannelBeta, true},
		{"v0.26.0-beta", "", "", false},
		{"v0.26.0-beta.0", "", "", false},
		{"v0.26.0-beta.01", "", "", false},
		{"v0.26.0-rc.1", "", "", false},
		{"v0.25.0", "", "", false},
		{"v0.26.0-beta.99", "", "", false},
		{"v21.0.0", "", "", false},
		{"v0.1000.0", "", "", false},
		{"v1000000.0.0", "", "", false},
		{"v0.026.0", "", "", false},
		{"v00.26.0", "", "", false},
		{"v0.26.00-beta.1", "", "", false},
		{"v20.999.999", "20.999.999", ChannelStable, true},
		{"edge-v0.26.0", "", "", false},
		{"refs/tags/v0.26.0", "", "", false},
		{"v0.26", "", "", false},
		{"0.26.0", "", "", false},
		{"server-v0.26.0", "", "", false},
		{"player-v0.26.0", "", "", false},
		{"v0.26.0 ", "", "", false},
		{" v0.26.0", "", "", false},
		{"latest", "", "", false},
		{"", "", "", false},
	}
	for _, tc := range cases {
		version, channel, err := ParseReleaseTag(tc.tag)
		if !tc.valid {
			if err == nil {
				t.Errorf("ParseReleaseTag(%q) = %q, want an error", tc.tag, version)
			}
			continue
		}
		if err != nil {
			t.Errorf("ParseReleaseTag(%q) returned an error: %v", tc.tag, err)
			continue
		}
		if version != tc.version || channel != tc.channel {
			t.Errorf("ParseReleaseTag(%q) = %q, %q, want %q, %q", tc.tag, version, channel, tc.version, tc.channel)
		}
	}
}

// ParseReleaseTag accepts a tag exactly when release_version.py does: the
// version must be valid in the shared corpus and at or above the cutover.
func TestParseReleaseTagMatchesTheSharedCorpus(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/player-contracts/fixtures/release-versions.json")
	if err != nil {
		t.Fatal(err)
	}
	var corpus struct {
		CutoverCoreCode int64 `json:"cutoverCoreCode"`
		Codes           []struct {
			Name string `json:"name"`
			Code int64  `json:"code"`
		} `json:"codes"`
		Invalid  []string `json:"invalid"`
		Channels []struct {
			Name    string  `json:"name"`
			Channel *string `json:"channel"`
		} `json:"channels"`
	}
	if err := json.Unmarshal(raw, &corpus); err != nil {
		t.Fatal(err)
	}
	for _, test := range corpus.Codes {
		version, _, err := ParseReleaseTag("v" + test.Name)
		unified := test.Code >= corpus.CutoverCoreCode*100
		if unified && (err != nil || version != test.Name) {
			t.Errorf("ParseReleaseTag(%q) = %q, %v, want %q", "v"+test.Name, version, err, test.Name)
		}
		if !unified && err == nil {
			t.Errorf("ParseReleaseTag(%q) accepted a version below the cutover", "v"+test.Name)
		}
	}
	for _, name := range corpus.Invalid {
		if version, _, err := ParseReleaseTag("v" + name); err == nil {
			t.Errorf("ParseReleaseTag(%q) = %q, want an error", "v"+name, version)
		}
	}
	for _, test := range corpus.Channels {
		_, channel, err := ParseReleaseTag("v" + test.Name)
		if test.Channel == nil {
			if err == nil {
				t.Errorf("ParseReleaseTag(%q) accepted a version with no channel", "v"+test.Name)
			}
			continue
		}
		if err != nil || channel != *test.Channel {
			t.Errorf("ParseReleaseTag(%q) = channel %q, %v, want %q", "v"+test.Name, channel, err, *test.Channel)
		}
	}
}
