package state

import "time"

// JobStatus is the life-cycle state of a job.
type JobStatus string

const (
	JobQueued      JobStatus = "queued"
	JobRunning     JobStatus = "running"
	JobSucceeded   JobStatus = "succeeded"
	JobFailed      JobStatus = "failed"
	JobInterrupted JobStatus = "interrupted"
)

// Job is one durable Supervisor operation.
type Job struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	Status     JobStatus  `json:"status"`
	Requester  string     `json:"requester"`
	Generation uint64     `json:"generation,omitempty"`
	Services   []string   `json:"services,omitempty"`
	Phase      string     `json:"phase,omitempty"`
	Progress   int        `json:"progress"`
	Resources  []Resource `json:"resources,omitempty"`
	// Checkpoints are written before and after each consequential step, so
	// recovery can tell which steps finished.
	Checkpoints []Checkpoint `json:"checkpoints,omitempty"`
	Error       *JobError    `json:"error,omitempty"`
	CreatedAt   time.Time    `json:"createdAt"`
	StartedAt   *time.Time   `json:"startedAt,omitempty"`
	FinishedAt  *time.Time   `json:"finishedAt,omitempty"`
}

// Resource is the latest progress of one Compose resource, as the Compose
// SDK reports it: an image download, a container, a network, or a volume.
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
	switch j.Status {
	case JobSucceeded, JobFailed, JobInterrupted:
		return true
	}
	return false
}

// Reached reports whether the job recorded the named checkpoint.
func (j Job) Reached(name string) bool {
	for _, checkpoint := range j.Checkpoints {
		if checkpoint.Name == name {
			return true
		}
	}
	return false
}
