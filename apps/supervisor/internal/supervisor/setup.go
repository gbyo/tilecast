package supervisor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// ErrSetupComplete answers a setup code request after the first Owner
// exists. A setup code can no longer do anything.
var ErrSetupComplete = errors.New("first-run setup is already complete")

// SetupStateProbe reports whether the Server still needs first-run setup.
type SetupStateProbe func(ctx context.Context, serverURL string) (bool, error)

// SetSetupStateProbe replaces the setup state probe. Tests use it.
func (s *Supervisor) SetSetupStateProbe(probe SetupStateProbe) { s.setup = probe }

// IssuedSetupCode is a new setup code. Code is the only copy of the
// plaintext: it is returned to the local administrator and is never
// written to the state file, a job, or a log.
type IssuedSetupCode struct {
	Code      string    `json:"code"`
	ExpiresAt time.Time `json:"expiresAt"`
	Job       state.Job `json:"job"`
}

// IssueSetupCode replaces the setup code and recreates the Server so that
// it reads the new hash. Every earlier code stops working. It refuses when
// the Server reports that setup is complete; when the Server cannot be
// reached it issues the code, because an administrator may need it to
// finish a setup that a failed start interrupted.
func (s *Supervisor) IssueSetupCode(ctx context.Context, requester string) (IssuedSetupCode, error) {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return IssuedSetupCode{}, ErrNoDeployment
	}
	if err != nil {
		return IssuedSetupCode{}, err
	}
	if required, err := s.setup(ctx, serverURL(generation.Desired)); err == nil && !required {
		return IssuedSetupCode{}, ErrSetupComplete
	}
	code, document, err := setupcode.Issue(time.Now())
	if err != nil {
		return IssuedSetupCode{}, err
	}
	parsed, err := setupcode.Parse(document)
	if err != nil {
		return IssuedSetupCode{}, err
	}
	// The secret is replaced inside the job, so a busy Supervisor changes
	// nothing and the old code keeps working.
	job, err := s.jobs.Start(jobs.Request{Kind: JobSetupCode, Requester: requester, Generation: generation.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		if s.secrets.Exists(secrets.SMTPRollback) {
			return &jobs.CodedError{Code: "rollback_failed", Message: "A previous email change needs repair"}
		}
		report.Phase("setup-code", 1)
		if err := s.secrets.Replace(secrets.SetupCode, document); err != nil {
			return &jobs.CodedError{Code: "secret_write_failed", Message: "The setup code could not be stored", Err: err}
		}
		if err := report.Checkpoint("setup-code-stored"); err != nil {
			return err
		}
		return s.reconcile(ctx, report, generation)
	})
	if err != nil {
		return IssuedSetupCode{}, err
	}
	return IssuedSetupCode{Code: code, ExpiresAt: parsed.ExpiresAt, Job: job}, nil
}

// httpSetupState reads setupRequired from the public Server status.
func httpSetupState(ctx context.Context, serverURL string) (bool, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, serverURL+"/api/v1/auth/status", nil)
	if err != nil {
		return false, err
	}
	response, err := readinessClient.Do(request)
	if err != nil {
		return false, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return false, fmt.Errorf("auth status returned HTTP %d", response.StatusCode)
	}
	var body struct {
		Data struct {
			SetupRequired *bool `json:"setupRequired"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&body); err != nil {
		return false, err
	}
	if body.Data.SetupRequired == nil {
		return false, errors.New("auth status has no setupRequired field")
	}
	return *body.Data.SetupRequired, nil
}
