// Package state keeps the durable Supervisor state in one bbolt file. The
// Supervisor needs this state when PostgreSQL or the Server is unavailable,
// so it does not live in the Tilecast database. Every state transition is
// one bbolt transaction. The file contains no secret.
package state

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	bolt "go.etcd.io/bbolt"
)

// SchemaVersion is the layout version of the state file.
const SchemaVersion = 1

// ProtocolVersion is the management protocol this Supervisor speaks.
const ProtocolVersion = 1

// maxJobs bounds the job history.
const maxJobs = 200

var (
	bucketMeta        = []byte("meta")
	bucketDeployments = []byte("deployments")
	bucketJobs        = []byte("jobs")
	bucketIssues      = []byte("issues")

	keySchema       = []byte("schema")
	keyInstallation = []byte("installation")
	keyDesired      = []byte("desired")
	keyApplied      = []byte("applied")
	keyKnownGood    = []byte("known-good")
	keyNetworkLast  = []byte("network-last")
)

var (
	// ErrNotInitialized answers a state file without installation metadata.
	ErrNotInitialized = errors.New("installation is not initialized")
	// ErrNotFound answers a missing record.
	ErrNotFound = errors.New("record not found")
	// ErrSchema answers a state file written by a newer Supervisor.
	ErrSchema = errors.New("state file has an unsupported schema")
	// ErrRevisionConflict answers a change based on an older generation.
	ErrRevisionConflict = errors.New("the deployment changed since it was read")
)

// Installation is the identity of the Managed installation on this host. It
// is not the Tilecast installation ID, which the Server owns.
type Installation struct {
	ID        string    `json:"id"`
	CreatedAt time.Time `json:"createdAt"`
	Method    string    `json:"method"`
}

// Generation is one immutable desired state.
type Generation struct {
	Number    uint64                  `json:"number"`
	CreatedAt time.Time               `json:"createdAt"`
	Reason    string                  `json:"reason"`
	Desired   deployment.DesiredState `json:"desired"`
}

// Pointers name the generations the Supervisor tracks.
type Pointers struct {
	Desired   uint64 `json:"desired"`
	Applied   uint64 `json:"applied"`
	KnownGood uint64 `json:"knownGood"`
}

// Store is the open state file.
type Store struct {
	db  *bolt.DB
	now func() time.Time
}

// Open opens the state file. bbolt takes an exclusive file lock, so a second
// Supervisor on the same host fails here instead of racing the first one.
func Open(path string) (*Store, error) {
	db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: 2 * time.Second})
	if err != nil {
		return nil, fmt.Errorf("open state file %s: %w", path, err)
	}
	store := &Store{db: db, now: func() time.Time { return time.Now().UTC() }}
	if err := store.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return store, nil
}

// Close closes the state file.
func (s *Store) Close() error { return s.db.Close() }

// Ping performs a read transaction. The watchdog uses it as a liveness check.
func (s *Store) Ping() error {
	return s.db.View(func(tx *bolt.Tx) error {
		if tx.Bucket(bucketMeta) == nil {
			return errors.New("state file has no metadata bucket")
		}
		return nil
	})
}

func (s *Store) migrate() error {
	return s.db.Update(func(tx *bolt.Tx) error {
		for _, name := range [][]byte{bucketMeta, bucketDeployments, bucketJobs, bucketIssues} {
			if _, err := tx.CreateBucketIfNotExists(name); err != nil {
				return err
			}
		}
		meta := tx.Bucket(bucketMeta)
		raw := meta.Get(keySchema)
		if raw == nil {
			return meta.Put(keySchema, encodeUint(SchemaVersion))
		}
		if version := decodeUint(raw); version > SchemaVersion {
			return fmt.Errorf("%w: version %d, this Supervisor supports %d", ErrSchema, version, SchemaVersion)
		}
		return nil
	})
}

// Initialize records the installation once. It returns the stored record
// and whether this call created it.
func (s *Store) Initialize(method string) (Installation, bool, error) {
	var installation Installation
	created := false
	err := s.db.Update(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		if raw := meta.Get(keyInstallation); raw != nil {
			return json.Unmarshal(raw, &installation)
		}
		installation = Installation{ID: uuid.NewString(), CreatedAt: s.now(), Method: method}
		created = true
		return putJSON(meta, keyInstallation, installation)
	})
	return installation, created, err
}

// Installation returns the installation record.
func (s *Store) Installation() (Installation, error) {
	var installation Installation
	err := s.db.View(func(tx *bolt.Tx) error {
		raw := tx.Bucket(bucketMeta).Get(keyInstallation)
		if raw == nil {
			return ErrNotInitialized
		}
		return json.Unmarshal(raw, &installation)
	})
	return installation, err
}

// PutDesired stores a validated desired state as the next generation and
// makes it the desired generation in the same transaction.
func (s *Store) PutDesired(desired deployment.DesiredState, reason string) (Generation, error) {
	return s.putDesired(desired, reason, nil)
}

// PutDesiredAt stores the next generation only when expected is still the
// desired generation. A caller that read an older generation receives
// ErrRevisionConflict and changes nothing.
func (s *Store) PutDesiredAt(expected uint64, desired deployment.DesiredState, reason string) (Generation, error) {
	return s.putDesired(desired, reason, &expected)
}

func (s *Store) putDesired(desired deployment.DesiredState, reason string, expected *uint64) (Generation, error) {
	if err := desired.Validate(); err != nil {
		return Generation{}, err
	}
	var generation Generation
	err := s.db.Update(func(tx *bolt.Tx) error {
		if tx.Bucket(bucketMeta).Get(keyInstallation) == nil {
			return ErrNotInitialized
		}
		if expected != nil {
			if current := decodeUint(tx.Bucket(bucketMeta).Get(keyDesired)); current != *expected {
				return fmt.Errorf("%w: generation %d is no longer the desired generation (now %d)", ErrRevisionConflict, *expected, current)
			}
		}
		deployments := tx.Bucket(bucketDeployments)
		number, err := deployments.NextSequence()
		if err != nil {
			return err
		}
		generation = Generation{Number: number, CreatedAt: s.now(), Reason: reason, Desired: desired}
		if err := putJSON(deployments, encodeUint(number), generation); err != nil {
			return err
		}
		return tx.Bucket(bucketMeta).Put(keyDesired, encodeUint(number))
	})
	return generation, err
}

// Pointers returns the tracked generation numbers. Zero means unset.
func (s *Store) Pointers() (Pointers, error) {
	var pointers Pointers
	err := s.db.View(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		pointers = Pointers{
			Desired:   decodeUint(meta.Get(keyDesired)),
			Applied:   decodeUint(meta.Get(keyApplied)),
			KnownGood: decodeUint(meta.Get(keyKnownGood)),
		}
		return nil
	})
	return pointers, err
}

// Generation returns one stored generation.
func (s *Store) Generation(number uint64) (Generation, error) {
	var generation Generation
	err := s.db.View(func(tx *bolt.Tx) error {
		raw := tx.Bucket(bucketDeployments).Get(encodeUint(number))
		if raw == nil {
			return fmt.Errorf("%w: generation %d", ErrNotFound, number)
		}
		return json.Unmarshal(raw, &generation)
	})
	return generation, err
}

// Desired returns the desired generation.
func (s *Store) Desired() (Generation, error) {
	pointers, err := s.Pointers()
	if err != nil {
		return Generation{}, err
	}
	if pointers.Desired == 0 {
		return Generation{}, fmt.Errorf("%w: no desired deployment", ErrNotFound)
	}
	return s.Generation(pointers.Desired)
}

// MarkApplied records that the Supervisor attempted to apply a generation.
// An image pull can fail before any container changes. When healthy is
// true the generation also becomes the known-good generation, which is the
// recovery target for a later failed change.
func (s *Store) MarkApplied(number uint64, healthy bool) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		if tx.Bucket(bucketDeployments).Get(encodeUint(number)) == nil {
			return fmt.Errorf("%w: generation %d", ErrNotFound, number)
		}
		meta := tx.Bucket(bucketMeta)
		if err := meta.Put(keyApplied, encodeUint(number)); err != nil {
			return err
		}
		if healthy {
			return meta.Put(keyKnownGood, encodeUint(number))
		}
		return nil
	})
}

// CreateJob stores a new queued job and prunes the oldest finished jobs.
func (s *Store) CreateJob(job Job) (Job, error) {
	job.ID = uuid.Must(uuid.NewV7()).String()
	job.Status = JobQueued
	job.CreatedAt = s.now()
	err := s.db.Update(func(tx *bolt.Tx) error {
		jobs := tx.Bucket(bucketJobs)
		if err := putJSON(jobs, []byte(job.ID), job); err != nil {
			return err
		}
		return pruneJobs(jobs)
	})
	return job, err
}

// UpdateJob applies change to a stored job in one transaction.
func (s *Store) UpdateJob(id string, change func(*Job)) (Job, error) {
	var job Job
	err := s.db.Update(func(tx *bolt.Tx) error {
		jobs := tx.Bucket(bucketJobs)
		raw := jobs.Get([]byte(id))
		if raw == nil {
			return fmt.Errorf("%w: job %s", ErrNotFound, id)
		}
		if err := json.Unmarshal(raw, &job); err != nil {
			return err
		}
		change(&job)
		return putJSON(jobs, []byte(id), job)
	})
	return job, err
}

// Job returns one job.
func (s *Store) Job(id string) (Job, error) {
	var job Job
	err := s.db.View(func(tx *bolt.Tx) error {
		raw := tx.Bucket(bucketJobs).Get([]byte(id))
		if raw == nil {
			return fmt.Errorf("%w: job %s", ErrNotFound, id)
		}
		return json.Unmarshal(raw, &job)
	})
	return job, err
}

// Jobs returns up to limit jobs, newest first.
func (s *Store) Jobs(limit int) ([]Job, error) {
	if limit <= 0 || limit > maxJobs {
		limit = maxJobs
	}
	jobs := make([]Job, 0, limit)
	err := s.db.View(func(tx *bolt.Tx) error {
		cursor := tx.Bucket(bucketJobs).Cursor()
		for key, value := cursor.Last(); key != nil && len(jobs) < limit; key, value = cursor.Prev() {
			var job Job
			if err := json.Unmarshal(value, &job); err != nil {
				return err
			}
			jobs = append(jobs, job)
		}
		return nil
	})
	return jobs, err
}

// InterruptUnfinished marks every queued or running job as interrupted. The
// Supervisor calls it once at start, before it accepts new work, so a job
// that a crash or power loss stopped is never reported as still running.
func (s *Store) InterruptUnfinished() ([]Job, error) {
	var interrupted []Job
	err := s.db.Update(func(tx *bolt.Tx) error {
		jobs := tx.Bucket(bucketJobs)
		cursor := jobs.Cursor()
		var updates []Job
		for key, value := cursor.First(); key != nil; key, value = cursor.Next() {
			var job Job
			if err := json.Unmarshal(value, &job); err != nil {
				return err
			}
			if job.Status != JobQueued && job.Status != JobRunning {
				continue
			}
			now := s.now()
			job.Status = JobInterrupted
			job.FinishedAt = &now
			job.Error = &JobError{Code: "interrupted", Message: "The Supervisor stopped before this job finished."}
			updates = append(updates, job)
		}
		for _, job := range updates {
			if err := putJSON(jobs, []byte(job.ID), job); err != nil {
				return err
			}
		}
		interrupted = updates
		return nil
	})
	return interrupted, err
}

// RecordIssue stores the first detection time of an issue and returns it.
// A later call for the same key keeps the first time.
func (s *Store) RecordIssue(key string) (time.Time, error) {
	var since time.Time
	err := s.db.Update(func(tx *bolt.Tx) error {
		issues := tx.Bucket(bucketIssues)
		if raw := issues.Get([]byte(key)); raw != nil {
			return since.UnmarshalBinary(raw)
		}
		since = s.now()
		raw, err := since.MarshalBinary()
		if err != nil {
			return err
		}
		return issues.Put([]byte(key), raw)
	})
	return since, err
}

// ClearIssues forgets every issue that is not in active.
func (s *Store) ClearIssues(active []string) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		issues := tx.Bucket(bucketIssues)
		var stale [][]byte
		if err := issues.ForEach(func(key, _ []byte) error {
			if !slices.Contains(active, string(key)) {
				stale = append(stale, slices.Clone(key))
			}
			return nil
		}); err != nil {
			return err
		}
		for _, key := range stale {
			if err := issues.Delete(key); err != nil {
				return err
			}
		}
		return nil
	})
}

func pruneJobs(jobs *bolt.Bucket) error {
	count := jobs.Stats().KeyN
	if count <= maxJobs {
		return nil
	}
	var remove [][]byte
	cursor := jobs.Cursor()
	for key, value := cursor.First(); key != nil && count-len(remove) > maxJobs; key, value = cursor.Next() {
		var job Job
		if err := json.Unmarshal(value, &job); err != nil {
			return err
		}
		if job.Finished() {
			remove = append(remove, slices.Clone(key))
		}
	}
	for _, key := range remove {
		if err := jobs.Delete(key); err != nil {
			return err
		}
	}
	return nil
}

func putJSON(bucket *bolt.Bucket, key []byte, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return bucket.Put(key, raw)
}

func encodeUint(value uint64) []byte {
	raw := make([]byte, 8)
	binary.BigEndian.PutUint64(raw, value)
	return raw
}

func decodeUint(raw []byte) uint64 {
	if len(raw) != 8 {
		return 0
	}
	return binary.BigEndian.Uint64(raw)
}

// PutNetworkResult stores the outcome of the latest network change. It
// contains no secret.
func (s *Store) PutNetworkResult(value any) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		return putJSON(tx.Bucket(bucketMeta), keyNetworkLast, value)
	})
}

// NetworkResult reads the outcome of the latest network change into value.
// It returns ErrNotFound when none was stored.
func (s *Store) NetworkResult(value any) error {
	return s.db.View(func(tx *bolt.Tx) error {
		raw := tx.Bucket(bucketMeta).Get(keyNetworkLast)
		if raw == nil {
			return ErrNotFound
		}
		return json.Unmarshal(raw, value)
	})
}

// Records the Supervisor keeps in the metadata bucket. None holds a
// secret. Each write is one bbolt transaction, which bbolt syncs to disk
// before it returns, so a record that a caller wrote survives a crash.
const (
	// RecordUpdatePolicy is the release channel and pinned version.
	RecordUpdatePolicy = "update-policy"
	// RecordUpdateCheck is the result of the last release check.
	RecordUpdateCheck = "update-check"
	// RecordUpdateTransaction is the durable state of an uncommitted
	// Server update. It exists from before the first host change until
	// the update commits or rolls back.
	RecordUpdateTransaction = "update-transaction"
	// RecordUpdateHistory is the outcome of recent Server updates.
	RecordUpdateHistory = "update-history"
	// RecordSupervisorUpdate is the outcome of the last Supervisor update.
	RecordSupervisorUpdate = "supervisor-update"
	// RecordBackupDestination is the off-site backup configuration.
	RecordBackupDestination = "backup-destination"
	// RecordBackupRoots are the host directories a local administrator
	// approved for local backup repositories.
	RecordBackupRoots = "backup-roots"
	// RecordBackupStatus is the outcome of the last off-site operations.
	RecordBackupStatus = "backup-status"
	// RecordAdoptionTransaction is the durable state of an uncommitted
	// adoption of a Tilecast Container installation. Its rollback payload
	// is in the protected secret directory, not here.
	RecordAdoptionTransaction = "adoption-transaction"
	// RecordAdoptionHistory is the outcome of recent adoptions.
	RecordAdoptionHistory = "adoption-history"
	// RecordDetachTransaction is the durable state of an uncommitted return
	// to Tilecast Container.
	RecordDetachTransaction = "detach-transaction"
	// RecordRecoveryTransaction is the durable state of an uncommitted
	// restore of an installation onto this host.
	RecordRecoveryTransaction = "recovery-transaction"
	// RecordLocalRestore marks an offline restore whose outcome is not yet known.
	RecordLocalRestore = "local-restore"
	// RecordRecoveryHistory is the outcome of recent installation restores
	// and detaches.
	RecordRecoveryHistory = "recovery-history"
	// RecordBootstrapRecovery is the authorization of a first-run restore:
	// the hash and expiry of the recovery session token, never the token.
	RecordBootstrapRecovery = "bootstrap-recovery"
	// RecordCloudflareOperation is the durable state of an automatic
	// Cloudflare setup that has not finished: the identities of the
	// resources it created, never a credential.
	RecordCloudflareOperation = "cloudflare-operation"
	// RecordCloudflareResult is the outcome of the last automatic
	// Cloudflare setup and the resources that remain from it.
	RecordCloudflareResult = "cloudflare-result"
)

var records = map[string]bool{
	RecordUpdatePolicy: true, RecordUpdateCheck: true, RecordUpdateTransaction: true, RecordUpdateHistory: true,
	RecordSupervisorUpdate: true, RecordBackupDestination: true, RecordBackupRoots: true, RecordBackupStatus: true,
	RecordAdoptionTransaction: true, RecordAdoptionHistory: true, RecordDetachTransaction: true,
	RecordRecoveryTransaction: true, RecordRecoveryHistory: true, RecordBootstrapRecovery: true, RecordLocalRestore: true,
	RecordCloudflareOperation: true, RecordCloudflareResult: true,
}

// ErrExists answers the creation of a record that exists.
var ErrExists = errors.New("record exists")

// IsNotFound reports whether err means a missing record.
func (s *Store) IsNotFound(err error) bool { return errors.Is(err, ErrNotFound) }

// IsExist reports whether err means an existing record.
func (s *Store) IsExist(err error) bool { return errors.Is(err, ErrExists) }

// RawRecord reads the encoded record, or ErrNotFound.
func (s *Store) RawRecord(name string) ([]byte, error) {
	if !records[name] {
		return nil, fmt.Errorf("unknown record %q", name)
	}
	var raw []byte
	err := s.db.View(func(tx *bolt.Tx) error {
		value := tx.Bucket(bucketMeta).Get([]byte("record/" + name))
		if value == nil {
			return ErrNotFound
		}
		raw = slices.Clone(value)
		return nil
	})
	return raw, err
}

// PutRawRecord stores an encoded record. With create, it fails with
// ErrExists when the record exists.
func (s *Store) PutRawRecord(name string, raw []byte, create bool) error {
	if !records[name] {
		return fmt.Errorf("unknown record %q", name)
	}
	if !json.Valid(raw) {
		return fmt.Errorf("record %q is not JSON", name)
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		key := []byte("record/" + name)
		meta := tx.Bucket(bucketMeta)
		if create && meta.Get(key) != nil {
			return ErrExists
		}
		return meta.Put(key, raw)
	})
}

// FinishRecord removes a transaction record and prepends entry to a
// history record in one transaction, so a crash leaves either the open
// transaction or its finished outcome, never both or neither. The history
// keeps at most limit entries.
func (s *Store) FinishRecord(name, history string, entry any, limit int) error {
	if !records[name] {
		return fmt.Errorf("unknown record %q", name)
	}
	return s.prependHistory(name, history, entry, limit)
}

// AppendRecord prepends entry to a history record that no transaction
// record finishes.
func (s *Store) AppendRecord(history string, entry any, limit int) error {
	return s.prependHistory("", history, entry, limit)
}

func (s *Store) prependHistory(name, history string, entry any, limit int) error {
	if !records[history] {
		return fmt.Errorf("unknown record %q", history)
	}
	encoded, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		key := []byte("record/" + history)
		var entries []json.RawMessage
		if raw := meta.Get(key); raw != nil {
			if err := json.Unmarshal(raw, &entries); err != nil {
				// An unreadable history must not block the end of a
				// transaction; it is replaced.
				entries = nil
			}
		}
		entries = append([]json.RawMessage{encoded}, entries...)
		if limit > 0 && len(entries) > limit {
			entries = entries[:limit]
		}
		if err := putJSON(meta, key, entries); err != nil {
			return err
		}
		if name == "" {
			return nil
		}
		return meta.Delete([]byte("record/" + name))
	})
}

// Installation methods.
const (
	// MethodManaged is a fresh Managed installation.
	MethodManaged = "managed"
	// MethodAdopting is an adoption that has not committed. The
	// Supervisor does not reconcile the deployment on its own.
	MethodAdopting = "adopting"
	// MethodAdopted is a committed adoption of a Tilecast Container
	// installation.
	MethodAdopted = "adopted"
	// MethodDetached means the administrator returned the installation to
	// Tilecast Container. The Supervisor never recreates its services.
	MethodDetached = "detached"
)

// ErrMethod answers an installation method change that is not allowed.
var ErrMethod = errors.New("installation method change is not allowed")

// SetMethod changes the installation method from one of from to method.
// It initializes the installation record when none exists and from
// contains "". It returns the stored record.
func (s *Store) SetMethod(method string, from ...string) (Installation, error) {
	var installation Installation
	err := s.db.Update(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		raw := meta.Get(keyInstallation)
		current := ""
		if raw != nil {
			if err := json.Unmarshal(raw, &installation); err != nil {
				return err
			}
			current = installation.Method
		}
		if !slices.Contains(from, current) {
			return fmt.Errorf("%w: %q to %q", ErrMethod, current, method)
		}
		if raw == nil {
			installation = Installation{ID: uuid.NewString(), CreatedAt: s.now()}
		}
		installation.Method = method
		return putJSON(meta, keyInstallation, installation)
	})
	return installation, err
}

// SetInstallationID replaces the Supervisor installation identity during
// a replacement-host recovery, so off-site snapshot tags continue the
// recovered installation. Only a fresh installation may change it.
func (s *Store) SetInstallationID(id string) (Installation, error) {
	if _, err := uuid.Parse(id); err != nil {
		return Installation{}, fmt.Errorf("invalid installation ID: %w", err)
	}
	var installation Installation
	err := s.db.Update(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		raw := meta.Get(keyInstallation)
		if raw == nil {
			return ErrNotInitialized
		}
		if err := json.Unmarshal(raw, &installation); err != nil {
			return err
		}
		installation.ID = id
		return putJSON(meta, keyInstallation, installation)
	})
	return installation, err
}

// Abandon removes the installation record and the deployment pointers of
// an adoption that rolled back, so the host is again not a Managed
// installation and nothing reconciles. Generations are kept as history.
// It refuses any method other than adopting.
func (s *Store) Abandon() error {
	return s.db.Update(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		raw := meta.Get(keyInstallation)
		if raw == nil {
			return nil
		}
		var installation Installation
		if err := json.Unmarshal(raw, &installation); err != nil {
			return err
		}
		if installation.Method != MethodAdopting {
			return fmt.Errorf("%w: only an uncommitted adoption can be abandoned", ErrMethod)
		}
		for _, key := range [][]byte{keyInstallation, keyDesired, keyApplied, keyKnownGood} {
			if err := meta.Delete(key); err != nil {
				return err
			}
		}
		return nil
	})
}

// PutRecord stores a JSON record.
func (s *Store) PutRecord(name string, value any) error {
	if !records[name] {
		return fmt.Errorf("unknown record %q", name)
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		return putJSON(tx.Bucket(bucketMeta), []byte("record/"+name), value)
	})
}

// Record reads a JSON record into value. It returns ErrNotFound when none
// was stored.
func (s *Store) Record(name string, value any) error {
	if !records[name] {
		return fmt.Errorf("unknown record %q", name)
	}
	return s.db.View(func(tx *bolt.Tx) error {
		raw := tx.Bucket(bucketMeta).Get([]byte("record/" + name))
		if raw == nil {
			return ErrNotFound
		}
		return json.Unmarshal(raw, value)
	})
}

// PutRecordAndDelete stores an outcome and removes its transaction atomically.
func (s *Store) PutRecordAndDelete(name string, value any, remove string) error {
	if !records[name] || !records[remove] || name == remove {
		return fmt.Errorf("invalid record transition %q to %q", remove, name)
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		if err := putJSON(meta, []byte("record/"+name), value); err != nil {
			return err
		}
		return meta.Delete([]byte("record/" + remove))
	})
}

// DeleteRecord removes a record. Removing a missing record succeeds.
func (s *Store) DeleteRecord(name string) error {
	if !records[name] {
		return fmt.Errorf("unknown record %q", name)
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		return tx.Bucket(bucketMeta).Delete([]byte("record/" + name))
	})
}

// PutDesiredAndRecord stores the next desired generation and a record in
// one transaction, so a crash leaves either both or neither.
func (s *Store) PutDesiredAndRecord(expected uint64, desired deployment.DesiredState, reason, name string, record func(Generation) any) (Generation, error) {
	if !records[name] {
		return Generation{}, fmt.Errorf("unknown record %q", name)
	}
	if err := desired.Validate(); err != nil {
		return Generation{}, err
	}
	var generation Generation
	err := s.db.Update(func(tx *bolt.Tx) error {
		meta := tx.Bucket(bucketMeta)
		if meta.Get(keyInstallation) == nil {
			return ErrNotInitialized
		}
		if current := decodeUint(meta.Get(keyDesired)); current != expected {
			return fmt.Errorf("%w: generation %d is no longer the desired generation (now %d)", ErrRevisionConflict, expected, current)
		}
		deployments := tx.Bucket(bucketDeployments)
		number, err := deployments.NextSequence()
		if err != nil {
			return err
		}
		generation = Generation{Number: number, CreatedAt: s.now(), Reason: reason, Desired: desired}
		if err := putJSON(deployments, encodeUint(number), generation); err != nil {
			return err
		}
		if err := meta.Put(keyDesired, encodeUint(number)); err != nil {
			return err
		}
		return putJSON(meta, []byte("record/"+name), record(generation))
	})
	return generation, err
}
