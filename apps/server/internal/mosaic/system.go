package mosaic

import (
	"bufio"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// hostFacts are the Server host values Mosaic may report. They are read from
// a small fixed set of sources and mapped to registry vocabularies here, so
// a hostname, path or arbitrary string never reaches a report.
type hostFacts struct {
	OS                string
	Distribution      string
	DistributionMajor int // -1 when unknown
	Architecture      string
	CPUs              int
	MemoryBytes       int64 // 0 when unknown
	InstallMethod     string
}

// hostReader exists so tests can supply fixed files.
type hostReader struct {
	readFile func(string) ([]byte, error)
	exists   func(string) bool
	goos     string
	goarch   string
	cpus     int
}

func defaultHostReader() hostReader {
	return hostReader{
		readFile: os.ReadFile,
		exists: func(path string) bool {
			_, err := os.Stat(path)
			return err == nil
		},
		goos:   runtime.GOOS,
		goarch: runtime.GOARCH,
		cpus:   runtime.NumCPU(),
	}
}

var knownDistributions = map[string]string{
	"alpine": "alpine", "debian": "debian", "ubuntu": "ubuntu", "rhel": "rhel", "centos": "centos",
	"rocky": "rocky", "almalinux": "almalinux", "fedora": "fedora", "opensuse": "opensuse",
	"opensuse-leap": "opensuse", "opensuse-tumbleweed": "opensuse", "sles": "opensuse",
	"arch": "arch", "archarm": "arch", "nixos": "nixos",
}

func (h hostReader) facts() hostFacts {
	facts := hostFacts{OS: "other", Architecture: "other", CPUs: h.cpus, DistributionMajor: -1, InstallMethod: "unknown"}
	switch h.goos {
	case "linux", "darwin", "windows", "freebsd":
		facts.OS = h.goos
	}
	switch h.goarch {
	case "amd64", "arm64", "arm", "386", "riscv64":
		facts.Architecture = h.goarch
	}
	if h.exists("/.dockerenv") || h.exists("/run/.containerenv") {
		facts.InstallMethod = "container"
	}
	if h.goos != "linux" {
		return facts
	}
	if raw, err := h.readFile("/etc/os-release"); err == nil {
		values := parseOSRelease(string(raw))
		if distribution, ok := knownDistributions[strings.ToLower(values["ID"])]; ok {
			facts.Distribution = distribution
			if major, ok := majorVersion(values["VERSION_ID"]); ok {
				facts.DistributionMajor = major
			}
		} else if values["ID"] != "" {
			facts.Distribution = OtherValue
		}
	}
	if raw, err := h.readFile("/proc/meminfo"); err == nil {
		facts.MemoryBytes = memTotal(string(raw))
	}
	return facts
}

func parseOSRelease(text string) map[string]string {
	values := map[string]string{}
	scanner := bufio.NewScanner(strings.NewReader(text))
	for scanner.Scan() {
		key, value, ok := strings.Cut(strings.TrimSpace(scanner.Text()), "=")
		if !ok || (key != "ID" && key != "VERSION_ID") {
			continue
		}
		values[key] = strings.Trim(value, `"'`)
	}
	return values
}

func majorVersion(value string) (int, bool) {
	head, _, _ := strings.Cut(value, ".")
	major, err := strconv.Atoi(head)
	if err != nil || major < 0 || major > 100 {
		return 0, false
	}
	return major, true
}

func memTotal(text string) int64 {
	scanner := bufio.NewScanner(strings.NewReader(text))
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) >= 2 && fields[0] == "MemTotal:" {
			kibibytes, err := strconv.ParseInt(fields[1], 10, 64)
			if err == nil && kibibytes > 0 {
				return kibibytes * 1024
			}
		}
	}
	return 0
}

func cpuBucket(cpus int) string {
	switch {
	case cpus <= 1:
		return "1"
	case cpus == 2:
		return "2"
	case cpus <= 4:
		return "3-4"
	case cpus <= 8:
		return "5-8"
	case cpus <= 16:
		return "9-16"
	case cpus <= 32:
		return "17-32"
	}
	return "33+"
}

func memoryBucket(bytes int64) string {
	gib := float64(bytes) / (1 << 30)
	switch {
	case gib < 1:
		return "<1"
	case gib < 2:
		return "1-2"
	case gib < 4:
		return "2-4"
	case gib < 8:
		return "4-8"
	case gib < 16:
		return "8-16"
	case gib < 32:
		return "16-32"
	case gib < 64:
		return "32-64"
	}
	return "64+"
}

func ageBucket(age time.Duration) string {
	day := 24 * time.Hour
	switch {
	case age < 7*day:
		return "<7d"
	case age < 30*day:
		return "7-30d"
	case age < 90*day:
		return "30-90d"
	case age < 365*day:
		return "90-365d"
	case age < 730*day:
		return "1-2y"
	}
	return "2y+"
}

func uptimeBucket(uptime time.Duration) string {
	day := 24 * time.Hour
	switch {
	case uptime < time.Hour:
		return "<1h"
	case uptime < day:
		return "1-24h"
	case uptime < 7*day:
		return "1-7d"
	case uptime < 30*day:
		return "7-30d"
	}
	return "30d+"
}

func deploymentSize(screens int64) string {
	switch {
	case screens <= 0:
		return "0"
	case screens == 1:
		return "1"
	case screens <= 5:
		return "2-5"
	case screens <= 20:
		return "6-20"
	case screens <= 50:
		return "21-50"
	case screens <= 200:
		return "51-200"
	case screens <= 1000:
		return "201-1000"
	}
	return "1001+"
}

func userBucket(users int64) string {
	switch {
	case users <= 1:
		return "1"
	case users <= 5:
		return "2-5"
	case users <= 20:
		return "6-20"
	case users <= 100:
		return "21-100"
	}
	return "101+"
}

func resolutionBucket(width, height int) string {
	edge := width
	if height > edge {
		edge = height
	}
	switch {
	case edge < 1280:
		return "<1280"
	case edge < 1920:
		return "1280-1919"
	case edge < 2560:
		return "1920-2559"
	case edge < 3840:
		return "2560-3839"
	case edge < 7680:
		return "3840-7679"
	}
	return "7680+"
}

func androidSDKBucket(sdk int) (string, bool) {
	switch {
	case sdk < 23:
		return "", false
	case sdk <= 25:
		return "23-25", true
	case sdk <= 28:
		return "26-28", true
	case sdk <= 30:
		return "29-30", true
	case sdk <= 33:
		return "31-33", true
	}
	return "34+", true
}

func videoCodecFamily(codec string) string {
	switch strings.ToLower(strings.TrimSpace(codec)) {
	case "h264", "avc", "avc1":
		return "h264"
	case "hevc", "h265", "hvc1", "hev1":
		return "hevc"
	case "vp8":
		return "vp8"
	case "vp9":
		return "vp9"
	case "av1", "av01":
		return "av1"
	}
	return OtherValue
}

// histogramIndex returns the bucket for a value: bucket i holds values at or
// below bounds[i]; the last bucket holds everything larger.
func histogramIndex(bounds []float64, value float64) int {
	for i, bound := range bounds {
		if value <= bound {
			return i
		}
	}
	return len(bounds)
}

// commandCategory groups Player command types into the allowlisted command
// categories. A command type added later is "other" until it is mapped here.
func commandCategory(command string) string {
	switch command {
	case "sync_now", "reload_playback", "retry_current_item", "skip_current_item", "disable_playback", "enable_playback", "resynchronize_player":
		return "playback"
	case "retry_player_recovery", "exit_safe_mode", "recreate_renderer", "recreate_playback_session", "restart_activity", "restart_player_process":
		return "recovery"
	case "identify_screen", "run_player_self_test", "display_probe", "test_airplay_support", "test_presentation_network":
		return "diagnostics"
	case "clear_media_cache", "clear_website_data":
		return "cache"
	case "install_player_update", "install_autostart", "remove_autostart":
		return "update"
	case "power_assist_sleep", "power_assist_wake", "display_power_on", "display_power_off":
		return "power"
	case "display_set_input", "display_set_volume", "display_mute", "display_unmute", "display_set_brightness":
		return "display"
	case "prepare_airplay_session", "stop_airplay_session", "provision_presentation_network":
		return "presentation"
	}
	return OtherValue
}
