package supervisor

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/host"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"golang.org/x/sys/unix"
)

// Severity orders issues.
type Severity string

const (
	SeverityCritical Severity = "critical"
	SeverityWarning  Severity = "warning"
	SeverityInfo     Severity = "info"
)

// Disk thresholds for the state and Docker storage file systems.
const (
	diskWarningBytes  = 5 << 30
	diskCriticalBytes = 1 << 30
)

// Check is one diagnostic result.
type Check struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Status string `json:"status"` // pass, warn, fail, skip
	Detail string `json:"detail,omitempty"`
}

// Issue is an actionable problem in the resolution center.
type Issue struct {
	Key      string    `json:"key"`
	Severity Severity  `json:"severity"`
	Title    string    `json:"title"`
	Detail   string    `json:"detail"`
	Since    time.Time `json:"since"`
	// Repairs are the supported actions, by management operation name.
	Repairs []string `json:"repairs,omitempty"`
	// Service names the managed service of a service issue.
	Service string `json:"service,omitempty"`
	// FreeBytes is the free space of a low-disk issue.
	FreeBytes uint64 `json:"freeBytes,omitempty"`
}

// StorageInfo is the space of one host file system, measured by the
// Supervisor. It covers the whole file system, not only Tilecast.
type StorageInfo struct {
	ID         string `json:"id"`
	FreeBytes  uint64 `json:"freeBytes"`
	TotalBytes uint64 `json:"totalBytes"`
}

// Status is the management overview.
type Status struct {
	Supervisor   SupervisorInfo          `json:"supervisor"`
	Installation *state.Installation     `json:"installation,omitempty"`
	Deployment   *DeploymentInfo         `json:"deployment,omitempty"`
	Engine       *runtime.EngineInfo     `json:"engine,omitempty"`
	Services     []runtime.ServiceStatus `json:"services"`
	RunningJob   string                  `json:"runningJob,omitempty"`
	Issues       []Issue                 `json:"issues"`
	Storage      []StorageInfo           `json:"storage"`
	// Release is the verification record of the desired generation.
	Release *deployment.ReleaseRecord `json:"release,omitempty"`
}

// SupervisorInfo identifies this Supervisor.
type SupervisorInfo struct {
	Version  string `json:"version"`
	Protocol int    `json:"protocol"`
}

// DeploymentInfo summarizes the tracked generations. It contains no secret.
type DeploymentInfo struct {
	Pointers      state.Pointers       `json:"generations"`
	ProjectName   string               `json:"projectName"`
	Channel       string               `json:"channel"`
	ServerVersion string               `json:"serverVersion"`
	ServerImage   string               `json:"serverImage"`
	PublicURL     string               `json:"publicUrl"`
	Bindings      []deployment.Binding `json:"bindings"`
}

// ReadinessProbe checks the Server readiness endpoint.
type ReadinessProbe func(ctx context.Context, url string) error

// Status collects the overview. It never fails because one dependency is
// unavailable: each part reports its own state.
func (s *Supervisor) Status(ctx context.Context) Status {
	status, _ := s.inspect(ctx)
	return status
}

// Doctor runs every diagnostic check and returns the checks and the status.
func (s *Supervisor) Doctor(ctx context.Context) ([]Check, Status) {
	status, checks := s.inspect(ctx)
	return checks, status
}

func (s *Supervisor) inspect(ctx context.Context) (Status, []Check) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	status := Status{
		Supervisor: SupervisorInfo{Version: Version, Protocol: state.ProtocolVersion},
		Services:   []runtime.ServiceStatus{},
		RunningJob: s.jobs.Running(),
		Storage:    []StorageInfo{},
	}
	var checks []Check
	var issues []Issue
	check := func(id, label, result, detail string) {
		checks = append(checks, Check{ID: id, Label: label, Status: result, Detail: detail})
	}
	issue := func(key string, severity Severity, title, detail string, repairs ...string) {
		issues = append(issues, Issue{Key: key, Severity: severity, Title: title, Detail: detail, Repairs: repairs})
	}

	if err := s.store.Ping(); err != nil {
		check("state", "Supervisor state", "fail", err.Error())
		issue("state-unreadable", SeverityCritical, "Supervisor state is unreadable", err.Error())
	} else {
		check("state", "Supervisor state", "pass", "")
	}
	if installation, err := s.store.Installation(); err == nil {
		status.Installation = &installation
	}

	generation, desiredErr := s.store.Desired()
	if desiredErr == nil {
		pointers, _ := s.store.Pointers()
		desired := generation.Desired
		status.Deployment = &DeploymentInfo{
			Pointers: pointers, ProjectName: desired.ProjectName, Channel: desired.Channel,
			ServerVersion: desired.ServerVersion, ServerImage: desired.Images.Server,
			PublicURL: desired.PublicURL, Bindings: desired.Bindings,
		}
		release := desired.Release
		status.Release = &release
		check("deployment", "Managed deployment", "pass", fmt.Sprintf("generation %d", generation.Number))
		if desired.Release.Verified {
			check("release", "Release verification", "pass", "TUF inventory and Sigstore attestation for "+desired.Release.Commit)
		} else {
			check("release", "Release verification", "warn", "the images were not verified against the signed release metadata")
			issue("release-unverified", SeverityWarning, "This installation runs unverified images",
				"The deployment was created with development images that TUF and Sigstore did not authenticate. Reinstall from a published release for a verified installation.")
		}
	} else if errors.Is(desiredErr, state.ErrNotFound) {
		check("deployment", "Managed deployment", "fail", "no desired deployment is stored")
		issue("deployment-missing", SeverityCritical, "No managed deployment is configured",
			"Run tilecast-supervisor init to provision the deployment.")
	} else {
		check("deployment", "Managed deployment", "fail", desiredErr.Error())
		issue("deployment-unreadable", SeverityCritical, "Cannot read managed deployment state", desiredErr.Error())
	}

	missing := []string{}
	required := []string{secrets.PostgresPassword, secrets.PresentationNetworkKey, secrets.SetupCode}
	if desiredErr == nil {
		if s.policy.ServerSocketDir != "" || s.secrets.Exists(secrets.ServerCredential) {
			required = append(required, secrets.ServerCredential)
		}
		if email := generation.Desired.Email; email != nil && email.PasswordSet {
			required = append(required, secrets.SMTPPassword)
		}
	}
	for _, name := range required {
		if _, err := s.secrets.Read(name); err != nil {
			missing = append(missing, fmt.Sprintf("%s (%v)", name, err))
		}
	}
	if len(missing) > 0 {
		check("secrets", "Deployment secrets", "fail", fmt.Sprint(missing))
		issue("secrets-unavailable", SeverityCritical, "A deployment secret is missing or unprotected",
			"Restore the secret from the protected recovery copy. The Supervisor never creates a replacement for an existing installation.")
	} else {
		check("secrets", "Deployment secrets", "pass", "")
	}

	if units, err := host.Units(ctx, "docker.service", "tilecast-supervisor.service"); errors.Is(err, host.ErrNoSystemBus) {
		check("systemd", "systemd units", "skip", err.Error())
	} else if err != nil {
		check("systemd", "systemd units", "warn", err.Error())
	} else {
		for _, unit := range units {
			result := "pass"
			if unit.ActiveState != "active" {
				result = "fail"
				if unit.Name == "docker.service" {
					issue("docker-unit-inactive", SeverityCritical, "docker.service is not active",
						fmt.Sprintf("systemd reports %s (%s). Start Docker with systemctl start docker.", unit.ActiveState, unit.SubState))
				}
			}
			check("unit-"+unit.Name, unit.Name, result, unit.ActiveState+" ("+unit.SubState+")")
		}
	}

	engine, engineErr := s.engine.Info(ctx)
	switch {
	case engineErr != nil:
		check("docker", "Docker Engine", "fail", engineErr.Error())
		issue("docker-unavailable", SeverityCritical, "The Docker Engine is not available", engineErr.Error())
	case !engine.Supported:
		status.Engine = &engine
		check("docker", "Docker Engine", "fail", fmt.Sprintf("Docker %s (API %s) is older than API %s", engine.Version, engine.APIVersion, runtime.MinimumAPIVersion))
		issue("docker-unsupported", SeverityCritical, "The Docker Engine is not supported",
			fmt.Sprintf("Docker Engine API %s or later is required.", runtime.MinimumAPIVersion))
	default:
		status.Engine = &engine
		check("docker", "Docker Engine", "pass", fmt.Sprintf("Docker %s, API %s", engine.Version, engine.APIVersion))
	}

	if engineErr == nil && desiredErr == nil {
		project := generation.Desired.ProjectName
		services, err := s.engine.Services(ctx, project)
		if err != nil {
			check("services", "Managed services", "fail", err.Error())
			issue("services-unavailable", SeverityCritical, "Cannot determine managed service state", err.Error())
		} else {
			status.Services = services
			s.serviceIssues(services, generation.Desired.ProjectServices(), check, issue, &issues)
		}
		if _, foreign, err := s.engine.ProjectContainers(ctx, project); err == nil && len(foreign) > 0 {
			issue("project-conflict", SeverityCritical, "Unmanaged containers use the managed project name",
				fmt.Sprintf("%d container(s) in Compose project %q are not managed by Tilecast. Adopt that installation or remove the containers.", len(foreign), project))
		}
		if err := s.probe(ctx, probeURL(generation.Desired)); err != nil {
			check("readiness", "Tilecast Server readiness", "fail", err.Error())
			issue("server-not-ready", SeverityCritical, "Tilecast Server is not ready", err.Error(), "restart", "repair")
		} else {
			check("readiness", "Tilecast Server readiness", "pass", "")
			s.linkIssue(check, issue)
		}
	} else {
		check("services", "Managed services", "skip", "requires the Docker Engine and a deployment")
		check("readiness", "Tilecast Server readiness", "skip", "requires the Docker Engine and a deployment")
	}

	paths := []struct{ id, label, path string }{{"disk-state", "Supervisor storage", s.paths.StateDir}}
	if status.Engine != nil && status.Engine.RootDir != "" {
		paths = append(paths, struct{ id, label, path string }{"disk-docker", "Docker storage", status.Engine.RootDir})
	}
	for _, target := range paths {
		free, total, err := space(target.path)
		if err == nil {
			status.Storage = append(status.Storage, StorageInfo{ID: target.id, FreeBytes: free, TotalBytes: total})
		}
		switch {
		case err != nil:
			check(target.id, target.label, "skip", err.Error())
		case free < diskCriticalBytes:
			check(target.id, target.label, "fail", humanBytes(free)+" free")
			issue("low-disk-"+target.id, SeverityCritical, target.label+" is almost full",
				fmt.Sprintf("%s has %s free. Free space before an update or backup.", target.path, humanBytes(free)))
			issues[len(issues)-1].FreeBytes = free
		case free < diskWarningBytes:
			check(target.id, target.label, "warn", humanBytes(free)+" free")
			issue("low-disk-"+target.id, SeverityWarning, target.label+" is low on space",
				fmt.Sprintf("%s has %s free.", target.path, humanBytes(free)))
			issues[len(issues)-1].FreeBytes = free
		default:
			check(target.id, target.label, "pass", humanBytes(free)+" free")
		}
	}

	if desiredErr == nil {
		s.networkIssues(ctx, generation.Desired, check, issue)
	}
	s.updateIssues(issue)
	s.offsiteIssues(ctx, issue)

	if recent, err := s.store.Jobs(1); err == nil && len(recent) == 1 && recent[0].Status == state.JobInterrupted {
		issue("job-interrupted", SeverityWarning, "A maintenance operation was interrupted",
			fmt.Sprintf("The %s job stopped during phase %q. Run repair to converge the deployment.", recent[0].Kind, recent[0].Phase), "repair")
	}

	status.Issues = s.persistIssues(issues)
	return status, checks
}

func (s *Supervisor) serviceIssues(services []runtime.ServiceStatus, expected []string, check func(string, string, string, string), issue func(string, Severity, string, string, ...string), issues *[]Issue) {
	for _, name := range expected {
		index := slices.IndexFunc(services, func(service runtime.ServiceStatus) bool { return service.Service == name })
		label := "Service " + name
		if index < 0 {
			check("service-"+name, label, "fail", "no container")
			issue("service-missing-"+name, SeverityCritical, "The "+name+" service has no container",
				"Run repair to recreate the managed services.", "repair")
			continue
		}
		service := services[index]
		switch {
		case service.State == "restarting":
			check("service-"+name, label, "fail", service.Status)
			issue("service-restarting-"+name, SeverityCritical, "The "+name+" service keeps restarting",
				fmt.Sprintf("%s. Read its output with: tilecast-admin logs %s", service.Status, name), "repair")
		case service.State != "running":
			check("service-"+name, label, "fail", service.Status)
			issue("service-stopped-"+name, SeverityCritical, "The "+name+" service is not running", service.Status, "start", "repair")
		case service.Health == "unhealthy":
			check("service-"+name, label, "fail", "unhealthy")
			issue("service-unhealthy-"+name, SeverityCritical, "The "+name+" service is unhealthy", service.Status, "restart", "repair")
		default:
			check("service-"+name, label, "pass", service.Status)
		}
	}
	for i := range *issues {
		for _, name := range expected {
			if strings.HasSuffix((*issues)[i].Key, "-"+name) && strings.HasPrefix((*issues)[i].Key, "service-") {
				(*issues)[i].Service = name
			}
		}
	}
}

// persistIssues keeps the first detection time of each issue across calls.
func (s *Supervisor) persistIssues(issues []Issue) []Issue {
	keys := make([]string, 0, len(issues))
	for i := range issues {
		keys = append(keys, issues[i].Key)
		since, err := s.store.RecordIssue(issues[i].Key)
		if err != nil {
			since = time.Now().UTC()
		}
		issues[i].Since = since
	}
	if err := s.store.ClearIssues(keys); err != nil {
		s.logger.Warn("clear resolved issues", "error", err)
	}
	if issues == nil {
		issues = []Issue{}
	}
	return issues
}

// probeURL selects the readiness address.
func probeURL(desired deployment.DesiredState) string {
	return serverURL(desired) + "/readyz"
}

// serverURL is the Server origin that the Supervisor itself uses. A
// loopback binding is preferred because it does not depend on the LAN.
func serverURL(desired deployment.DesiredState) string {
	binding := desired.Bindings[0]
	for _, candidate := range desired.Bindings {
		if candidate.Loopback() {
			binding = candidate
			break
		}
	}
	return "http://" + net.JoinHostPort(binding.Address, strconv.Itoa(binding.Port))
}

var readinessClient = &http.Client{
	Timeout: 5 * time.Second,
	// The probe never follows a redirect to another address.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport:     &http.Transport{Proxy: nil, DisableKeepAlives: true},
}

func httpReadiness(ctx context.Context, url string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	response, err := readinessClient.Do(request)
	if err != nil {
		return fmt.Errorf("readiness request failed: %w", err)
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64<<10))
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("readiness returned HTTP %d", response.StatusCode)
	}
	return nil
}

func space(path string) (free, total uint64, err error) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err != nil {
		if errors.Is(err, unix.ENOENT) || errors.Is(err, unix.EACCES) {
			return 0, 0, fmt.Errorf("%s is not accessible from the Supervisor", path)
		}
		return 0, 0, err
	}
	return uint64(stat.Bavail) * uint64(stat.Bsize), uint64(stat.Blocks) * uint64(stat.Bsize), nil
}

func humanBytes(value uint64) string {
	const unit = 1024
	if value < unit {
		return fmt.Sprintf("%d B", value)
	}
	div, exp := uint64(unit), 0
	for n := value / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(value)/float64(div), "KMGTPE"[exp])
}
