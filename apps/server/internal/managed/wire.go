// Package managed connects Tilecast Server to the Tilecast Supervisor of a
// Managed installation. The Server is a client of the restricted Server
// socket: it negotiates the protocol, authenticates with the Server
// credential, and asks for the operations of that socket only. The
// Supervisor validates and rate-limits every request again, so nothing in
// this package is a security boundary for the host.
//
// The types below are the JSON contract of the Server socket, protocol 1.
// apps/supervisor/internal/api/testdata/serverlink holds the fixtures that
// both sides decode.
package managed

import "time"

// Protocol is the Server socket protocol this Server speaks.
const Protocol = 1

// ProtocolHeader carries the negotiated protocol on every request.
const ProtocolHeader = "Tilecast-Supervisor-Protocol"

// Handshake is the result of protocol negotiation.
type Handshake struct {
	Protocol          int      `json:"protocol"`
	SupervisorVersion string   `json:"supervisorVersion"`
	InstallationID    string   `json:"installationId,omitempty"`
	Operations        []string `json:"operations"`
	ManagedSettings   []string `json:"managedSettings"`
	EditableSettings  []string `json:"editableSettings"`
}

// Status is the Supervisor overview.
type Status struct {
	Supervisor struct {
		Version  string `json:"version"`
		Protocol int    `json:"protocol"`
	} `json:"supervisor"`
	Installation *struct {
		ID        string    `json:"id"`
		CreatedAt time.Time `json:"createdAt"`
	} `json:"installation,omitempty"`
	Deployment *Deployment `json:"deployment,omitempty"`
	Engine     *Engine     `json:"engine,omitempty"`
	Services   []Service   `json:"services"`
	RunningJob string      `json:"runningJob,omitempty"`
	Issues     []Issue     `json:"issues"`
	Storage    []Storage   `json:"storage"`
	Release    *Release    `json:"release,omitempty"`
}

// Deployment summarizes the desired deployment.
type Deployment struct {
	Generations struct {
		Desired   uint64 `json:"desired"`
		Applied   uint64 `json:"applied"`
		KnownGood uint64 `json:"knownGood"`
	} `json:"generations"`
	Channel       string    `json:"channel"`
	ServerVersion string    `json:"serverVersion"`
	PublicURL     string    `json:"publicUrl"`
	Bindings      []Binding `json:"bindings"`
}

// Binding is one published Server address.
type Binding struct {
	Address string `json:"address"`
	Port    int    `json:"port"`
}

// Engine is the container runtime and host capacity.
type Engine struct {
	Version     string `json:"version"`
	APIVersion  string `json:"apiVersion"`
	Supported   bool   `json:"supported"`
	CPUs        int    `json:"cpus,omitempty"`
	MemoryBytes int64  `json:"memoryBytes,omitempty"`
}

// Service is the state of one managed service.
type Service struct {
	Service   string     `json:"service"`
	State     string     `json:"state"`
	Health    string     `json:"health,omitempty"`
	StartedAt *time.Time `json:"startedAt,omitempty"`
	Restarts  int        `json:"restarts"`
}

// Issue is an actionable problem.
type Issue struct {
	Key       string    `json:"key"`
	Severity  string    `json:"severity"`
	Title     string    `json:"title"`
	Since     time.Time `json:"since"`
	Repairs   []string  `json:"repairs,omitempty"`
	Service   string    `json:"service,omitempty"`
	FreeBytes uint64    `json:"freeBytes,omitempty"`
}

// Storage is one host file system.
type Storage struct {
	ID         string `json:"id"`
	FreeBytes  uint64 `json:"freeBytes"`
	TotalBytes uint64 `json:"totalBytes"`
}

// Release is the verification record of the deployment.
type Release struct {
	Verified     bool      `json:"verified"`
	Commit       string    `json:"commit,omitempty"`
	ServerSigner string    `json:"serverSigner,omitempty"`
	VerifiedAt   time.Time `json:"verifiedAt,omitzero"`
}

// Check is one diagnostic result.
type Check struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

// Diagnostics are the checks and issues of a full diagnostic run.
type Diagnostics struct {
	Checks []Check `json:"checks"`
	Issues []Issue `json:"issues"`
}

// Job is one durable Supervisor operation.
type Job struct {
	ID          string       `json:"id"`
	Kind        string       `json:"kind"`
	Status      string       `json:"status"`
	Requester   string       `json:"requester"`
	Actor       *Actor       `json:"actor,omitempty"`
	Phase       string       `json:"phase,omitempty"`
	Progress    int          `json:"progress"`
	Resources   []Resource   `json:"resources,omitempty"`
	Checkpoints []Checkpoint `json:"checkpoints,omitempty"`
	Error       *JobError    `json:"error,omitempty"`
	CreatedAt   time.Time    `json:"createdAt"`
	StartedAt   *time.Time   `json:"startedAt,omitempty"`
	FinishedAt  *time.Time   `json:"finishedAt,omitempty"`
}

// Actor is the Studio user a job was requested for.
type Actor struct {
	Kind       string `json:"kind"`
	ID         string `json:"id"`
	Name       string `json:"name,omitempty"`
	AssertedBy string `json:"assertedBy"`
}

// Resource is the latest progress of one container runtime resource.
type Resource struct {
	ID      string `json:"id"`
	Parent  string `json:"parent,omitempty"`
	Text    string `json:"text"`
	Details string `json:"details,omitempty"`
	State   string `json:"state"`
	Percent int    `json:"percent"`
}

// Checkpoint is one completed step.
type Checkpoint struct {
	Name string    `json:"name"`
	At   time.Time `json:"at"`
}

// JobError explains a failed or interrupted job.
type JobError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Finished reports whether the job reached a final state.
func (j Job) Finished() bool {
	return j.Status == "succeeded" || j.Status == "failed" || j.Status == "interrupted"
}

// ServiceUsage is the resource use of one managed container.
type ServiceUsage struct {
	Service          string   `json:"service"`
	CPUPercent       *float64 `json:"cpuPercent,omitempty"`
	MemoryBytes      uint64   `json:"memoryBytes"`
	MemoryLimitBytes uint64   `json:"memoryLimitBytes,omitempty"`
}

// EmailSettings is the mail relay the Supervisor owns.
type EmailSettings struct {
	Host               string `json:"host"`
	Port               int    `json:"port"`
	Username           string `json:"username,omitempty"`
	TLS                string `json:"tls"`
	AllowInsecure      bool   `json:"allowInsecure,omitempty"`
	AllowPlaintextAuth bool   `json:"allowPlaintextAuth,omitempty"`
	PasswordSet        bool   `json:"passwordSet,omitempty"`
}

// EmailView is the mail relay and the generation it was read from.
type EmailView struct {
	Revision uint64         `json:"revision"`
	Email    *EmailSettings `json:"email"`
}

// ActorRequest names the Studio user a request is made for.
type ActorRequest struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// EmailChange is the request to change the mail relay.
type EmailChange struct {
	Revision uint64         `json:"revision"`
	Email    *EmailSettings `json:"email"`
	Password PasswordChange `json:"password"`
	Actor    *ActorRequest  `json:"actor,omitempty"`
}

// PasswordChange says what happens to the stored mail password.
type PasswordChange struct {
	Action string `json:"action"`
	Value  string `json:"value,omitempty"`
}
