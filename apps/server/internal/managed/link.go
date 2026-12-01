package managed

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"sync"
	"time"
)

// LinkState is the state of the Server socket connection.
type LinkState string

const (
	// LinkConnected: the last request was authenticated and answered.
	LinkConnected LinkState = "connected"
	// LinkUnavailable: the Supervisor did not answer, or refused the
	// Server credential. The installation stays Managed.
	LinkUnavailable LinkState = "unavailable"
	// LinkIncompatible: the Supervisor speaks another protocol.
	LinkIncompatible LinkState = "incompatible"
)

// Reasons for an unavailable or incompatible link.
const (
	ReasonUnreachable        = "unreachable"
	ReasonCredentialRejected = "credential_rejected"
	ReasonProtocol           = "protocol"
	ReasonNotChecked         = "not_checked"
)

const (
	heartbeatInterval = time.Minute
	retryInterval     = 15 * time.Second
	// minimumRecheck limits handshakes that Studio requests cause while
	// the Supervisor is down.
	minimumRecheck = 5 * time.Second
)

// Snapshot is the observed state of the link.
type Snapshot struct {
	State         LinkState  `json:"state"`
	Reason        string     `json:"reason,omitempty"`
	Handshake     *Handshake `json:"-"`
	CheckedAt     time.Time  `json:"checkedAt"`
	LastContactAt *time.Time `json:"lastContactAt,omitempty"`
}

// Link is the Server end of the Server socket. It is nil-safe: a nil Link
// is Tilecast Container.
type Link struct {
	client        *Client
	serverVersion string
	logger        *slog.Logger
	now           func() time.Time

	mu        sync.Mutex
	handshake *Handshake
	state     LinkState
	reason    string
	checkedAt time.Time
	contact   time.Time

	// status keeps the last Supervisor status briefly and shares one
	// request between concurrent callers. A status takes the Supervisor a
	// few seconds, and one Studio page asks for it several times.
	statusMu      sync.Mutex
	statusValue   *Status
	statusAt      time.Time
	statusPending *statusCall
	statusGen     uint64
}

type statusCall struct {
	done  chan struct{}
	value Status
	err   error
}

// statusTTL is how long a Supervisor status answers later callers.
const statusTTL = 3 * time.Second

// NewLink returns the link for a Managed installation.
func NewLink(socket, token, serverVersion string, logger *slog.Logger) *Link {
	return &Link{client: NewClient(socket, token), serverVersion: serverVersion, logger: logger, now: time.Now, state: LinkUnavailable, reason: ReasonNotChecked}
}

// Managed reports whether the installation is Managed. It depends only on
// the deployment configuration, never on whether the Supervisor answers.
func (l *Link) Managed() bool { return l != nil }

// Run keeps the link checked: a handshake every minute while connected,
// every 15 seconds otherwise. The handshake is also the contact that tells
// the Supervisor the Server can still reach its socket.
func (l *Link) Run(ctx context.Context) {
	if l == nil {
		return
	}
	for {
		_, err := l.refresh(ctx)
		wait := heartbeatInterval
		if err != nil {
			wait = retryInterval
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// Snapshot returns the last observed state.
func (l *Link) Snapshot() Snapshot {
	if l == nil {
		return Snapshot{}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	snapshot := Snapshot{State: l.state, Reason: l.reason, Handshake: l.handshake, CheckedAt: l.checkedAt}
	if !l.contact.IsZero() {
		contact := l.contact
		snapshot.LastContactAt = &contact
	}
	return snapshot
}

func (l *Link) refresh(ctx context.Context) (Handshake, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	handshake, err := l.client.Handshake(ctx, l.serverVersion)
	l.observe(err, &handshake)
	return handshake, err
}

// observe records the outcome of a request. A successful handshake
// replaces the negotiated values.
func (l *Link) observe(err error, handshake *Handshake) {
	if errors.Is(err, context.Canceled) {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	previous := l.state
	l.checkedAt = l.now()
	var apiErr *APIError
	switch {
	case err == nil:
		l.state, l.reason = LinkConnected, ""
		l.contact = l.checkedAt
		if handshake != nil {
			copied := *handshake
			l.handshake = &copied
		}
	case errors.Is(err, ErrIncompatible):
		l.state, l.reason = LinkIncompatible, ReasonProtocol
	case errors.As(err, &apiErr) && (apiErr.Status == http.StatusUnauthorized || apiErr.Status == http.StatusForbidden):
		l.state, l.reason = LinkUnavailable, ReasonCredentialRejected
	case errors.Is(err, ErrUnavailable):
		l.state, l.reason = LinkUnavailable, ReasonUnreachable
	default:
		// An operation error, such as a refused request, proves that the
		// link works.
		if apiErr != nil {
			l.state, l.reason = LinkConnected, ""
			l.contact = l.checkedAt
		}
	}
	if previous != l.state && l.logger != nil {
		l.logger.Info("Supervisor link changed", "state", l.state, "reason", l.reason)
	}
}

// ready makes sure a handshake succeeded recently enough to use the link.
func (l *Link) ready(ctx context.Context) error {
	if l == nil {
		return ErrNotManaged
	}
	l.mu.Lock()
	state, handshake, checked := l.state, l.handshake, l.checkedAt
	l.mu.Unlock()
	if state == LinkConnected && handshake != nil {
		return nil
	}
	if l.now().Sub(checked) < minimumRecheck {
		if state == LinkIncompatible {
			return ErrIncompatible
		}
		return ErrUnavailable
	}
	_, err := l.refresh(ctx)
	return err
}

// Supports reports whether the negotiated protocol offers an operation.
func (l *Link) Supports(operation string) bool {
	if l == nil {
		return false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.state == LinkConnected && l.handshake != nil && slices.Contains(l.handshake.Operations, operation)
}

// call runs one request on a ready link and records the outcome.
func call[T any](ctx context.Context, l *Link, request func(*Client) (T, error)) (T, error) {
	var zero T
	if err := l.ready(ctx); err != nil {
		return zero, err
	}
	result, err := request(l.client)
	l.observe(err, nil)
	return result, err
}

// Status returns the Supervisor overview. Concurrent callers share one
// request, and a result answers for a few seconds.
func (l *Link) Status(ctx context.Context) (Status, error) {
	if l == nil {
		return Status{}, ErrNotManaged
	}
	l.statusMu.Lock()
	if l.statusValue != nil && l.now().Sub(l.statusAt) < statusTTL {
		value := *l.statusValue
		l.statusMu.Unlock()
		return value, nil
	}
	if pending := l.statusPending; pending != nil {
		l.statusMu.Unlock()
		select {
		case <-pending.done:
		case <-ctx.Done():
			return Status{}, ctx.Err()
		}
		return pending.value, pending.err
	}
	pending := &statusCall{done: make(chan struct{})}
	gen := l.statusGen
	l.statusPending = pending
	l.statusMu.Unlock()

	// The shared request is not tied to the first caller's request, so a
	// browser that goes away does not fail the others.
	shared, cancel := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
	value, err := call(shared, l, func(c *Client) (Status, error) { return c.Status(shared) })
	cancel()

	l.statusMu.Lock()
	if l.statusPending == pending {
		l.statusPending = nil
	}
	pending.value, pending.err = value, err
	if err == nil && l.statusGen == gen {
		l.statusValue, l.statusAt = &value, l.now()
	}
	close(pending.done)
	l.statusMu.Unlock()
	return value, err
}

// ForgetStatus drops the cached status, after a change or when a caller needs a fresh one.
func (l *Link) ForgetStatus() {
	if l == nil {
		return
	}
	l.statusMu.Lock()
	l.statusGen++
	l.statusPending = nil
	l.statusValue = nil
	l.statusAt = time.Time{}
	l.statusMu.Unlock()
}

// Diagnostics runs every diagnostic check.
func (l *Link) Diagnostics(ctx context.Context) (Diagnostics, error) {
	return call(ctx, l, func(c *Client) (Diagnostics, error) { return c.Diagnostics(ctx) })
}

// Jobs returns recent jobs.
func (l *Link) Jobs(ctx context.Context, limit int) ([]Job, error) {
	return call(ctx, l, func(c *Client) ([]Job, error) { return c.Jobs(ctx, limit) })
}

// Job returns one job.
func (l *Link) Job(ctx context.Context, id string) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) { return c.Job(ctx, id) })
}

// Resources samples the managed containers.
func (l *Link) Resources(ctx context.Context) ([]ServiceUsage, error) {
	return call(ctx, l, func(c *Client) ([]ServiceUsage, error) { return c.Resources(ctx) })
}

// Repair starts a reconcile.
func (l *Link) Repair(ctx context.Context, actor *ActorRequest) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) { return c.Repair(ctx, actor) })
}

// Restart restarts managed services.
func (l *Link) Restart(ctx context.Context, services []string, actor *ActorRequest) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) { return c.Restart(ctx, services, actor) })
}

// Email returns the mail relay settings.
func (l *Link) Email(ctx context.Context) (EmailView, error) {
	return call(ctx, l, func(c *Client) (EmailView, error) { return c.Email(ctx) })
}

// UpdateEmail starts a job that changes the mail relay.
func (l *Link) UpdateEmail(ctx context.Context, change EmailChange) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) { return c.UpdateEmail(ctx, change) })
}

// LogResult is bounded service output.
type LogResult struct {
	Text      []byte
	Truncated bool
}

// Logs returns recent, redacted service output.
func (l *Link) Logs(ctx context.Context, service string, tail int) (LogResult, error) {
	return call(ctx, l, func(c *Client) (LogResult, error) {
		text, truncated, err := c.Logs(ctx, service, tail)
		return LogResult{Text: text, Truncated: truncated}, err
	})
}
