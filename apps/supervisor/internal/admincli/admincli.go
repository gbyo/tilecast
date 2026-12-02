// Package admincli is tilecast-admin, the local administration command for
// Tilecast Managed. It talks only to the Supervisor management socket on the
// same host. It is separate from the remote tilecast CLI, which talks to a
// Tilecast Server over HTTPS.
//
// Output conventions match the remote CLI: stdout carries result data,
// stderr carries progress, --json renders data as JSON, and a command that
// interrupts signage asks for confirmation on a terminal and requires --yes
// otherwise.
package admincli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"
	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"golang.org/x/term"
)

// Exit codes. Scripts can rely on them.
const (
	ExitOK          = 0
	ExitFailure     = 1
	ExitUsage       = 2
	ExitUnreachable = 3
	ExitBusy        = 4
	ExitJobFailed   = 5
	ExitUnhealthy   = 6
)

type exitError struct {
	code int
	err  error
}

func (e *exitError) Error() string { return e.err.Error() }
func (e *exitError) Unwrap() error { return e.err }

type options struct {
	socket    string
	json      bool
	quiet     bool
	timeout   time.Duration
	yes       bool
	stdin     io.Reader
	isTTY     func() bool
	apiClient *api.Client
}

// Main runs the command and returns the process exit code.
func Main(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	opts := &options{stdin: stdin, isTTY: func() bool { return term.IsTerminal(int(os.Stdin.Fd())) }}
	defer func() {
		if opts.apiClient != nil {
			opts.apiClient.CloseIdleConnections()
		}
	}()
	root := newRoot(opts)
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)
	err := root.ExecuteContext(ctx)
	if err == nil {
		return ExitOK
	}
	fmt.Fprintln(stderr, "error:", err)
	var exit *exitError
	if errors.As(err, &exit) {
		return exit.code
	}
	var apiErr *api.APIError
	switch {
	case errors.Is(err, api.ErrUnavailable):
		fmt.Fprintln(stderr, "Check the service with: systemctl status tilecast-supervisor")
		return ExitUnreachable
	case errors.As(err, &apiErr) && apiErr.Code == "operation_in_progress":
		return ExitBusy
	case errors.As(err, &apiErr) && (apiErr.Code == "forbidden" || apiErr.Code == "unauthenticated"):
		fmt.Fprintln(stderr, "Run tilecast-admin with sudo, or as a member of the tilecast-admin group.")
		return ExitFailure
	case isUsageError(err):
		return ExitUsage
	}
	return ExitFailure
}

func isUsageError(err error) bool {
	message := err.Error()
	return strings.HasPrefix(message, "unknown command") || strings.HasPrefix(message, "unknown flag") ||
		strings.HasPrefix(message, "accepts ") || strings.Contains(message, "requires at least") ||
		strings.HasPrefix(message, "invalid argument")
}

func newRoot(opts *options) *cobra.Command {
	root := &cobra.Command{
		Use:   "tilecast-admin",
		Short: "Administer Tilecast Managed on this host",
		Long: `tilecast-admin administers the Tilecast Managed installation on this host
through the Tilecast Supervisor. It works when Tilecast Server is stopped
or unhealthy. Run it with sudo or as a member of the tilecast-admin group.

To manage content and screens remotely, use the tilecast CLI or Studio.`,
		Version:       supervisor.Version,
		SilenceUsage:  true,
		SilenceErrors: true,
	}
	flags := root.PersistentFlags()
	flags.StringVar(&opts.socket, "socket", api.DefaultSocket, "Supervisor management socket")
	flags.BoolVar(&opts.json, "json", false, "render result data as JSON on stdout")
	flags.BoolVar(&opts.quiet, "quiet", false, "suppress progress output")
	flags.DurationVar(&opts.timeout, "timeout", 30*time.Second, "bound for each request (0 disables)")
	root.AddCommand(
		statusCommand(opts), doctorCommand(opts), logsCommand(opts),
		serviceCommand(opts, supervisor.JobStart, "Start the managed services", false),
		serviceCommand(opts, supervisor.JobStop, "Stop the managed services (signage stops updating; Players keep offline playback)", true),
		serviceCommand(opts, supervisor.JobRestart, "Restart the managed services", true),
		repairCommand(opts), jobsCommand(opts), setupCodeCommand(opts), rotateCredentialCommand(opts),
		networkCommand(opts), updateCommand(opts), supervisorUpdateCommand(opts), backupCommand(opts),
		adoptCommand(opts), detachCommand(opts), attachCommand(opts), recoveryCommand(opts),
	)
	return root
}

func (o *options) client() *api.Client {
	if o.apiClient == nil {
		o.apiClient = api.NewClient(o.socket)
	}
	return o.apiClient
}

func (o *options) context(parent context.Context) (context.Context, context.CancelFunc) {
	if o.timeout <= 0 {
		return context.WithCancel(parent)
	}
	return context.WithTimeout(parent, o.timeout)
}

func (o *options) print(cmd *cobra.Command, payload any, human func(io.Writer)) error {
	if o.json {
		encoder := json.NewEncoder(cmd.OutOrStdout())
		encoder.SetIndent("", "  ")
		return encoder.Encode(payload)
	}
	human(cmd.OutOrStdout())
	return nil
}

func (o *options) progress(cmd *cobra.Command, format string, args ...any) {
	if !o.quiet && !o.json {
		fmt.Fprintf(cmd.ErrOrStderr(), format+"\n", args...)
	}
}

func statusCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show the installation, services, and open issues",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			status, err := opts.client().Status(ctx)
			if err != nil {
				return err
			}
			if err := opts.print(cmd, status, func(w io.Writer) { renderStatus(w, status) }); err != nil {
				return err
			}
			if hasCritical(status.Issues) {
				return &exitError{code: ExitUnhealthy, err: errors.New("the installation has critical issues")}
			}
			return nil
		},
	}
}

func renderStatus(w io.Writer, status supervisor.Status) {
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	fmt.Fprintf(table, "Supervisor\t%s (protocol %d)\n", status.Supervisor.Version, status.Supervisor.Protocol)
	if status.Deployment != nil {
		d := status.Deployment
		fmt.Fprintf(table, "Tilecast Server\t%s (%s channel)\n", d.ServerVersion, d.Channel)
		fmt.Fprintf(table, "Address\t%s\n", d.PublicURL)
		fmt.Fprintf(table, "Deployment\tgeneration %d desired, %d applied, %d known good\n", d.Pointers.Desired, d.Pointers.Applied, d.Pointers.KnownGood)
	} else {
		fmt.Fprintf(table, "Deployment\tnot configured\n")
	}
	if status.Engine != nil {
		fmt.Fprintf(table, "Docker Engine\t%s (API %s)\n", status.Engine.Version, status.Engine.APIVersion)
	}
	if status.RunningJob != "" {
		fmt.Fprintf(table, "Running job\t%s\n", status.RunningJob)
	}
	table.Flush()
	if len(status.Services) > 0 {
		fmt.Fprintln(w)
		table = tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
		fmt.Fprintln(table, "SERVICE\tSTATE\tHEALTH\tSTATUS")
		for _, service := range status.Services {
			health := service.Health
			if health == "" {
				health = "-"
			}
			fmt.Fprintf(table, "%s\t%s\t%s\t%s\n", service.Service, service.State, health, service.Status)
		}
		table.Flush()
	}
	renderIssues(w, status.Issues)
}

func renderIssues(w io.Writer, issues []supervisor.Issue) {
	fmt.Fprintln(w)
	if len(issues) == 0 {
		fmt.Fprintln(w, "No issues.")
		return
	}
	fmt.Fprintf(w, "%d issue(s):\n", len(issues))
	for _, issue := range issues {
		fmt.Fprintf(w, "  [%s] %s\n", strings.ToUpper(string(issue.Severity)), issue.Title)
		if issue.Detail != "" {
			fmt.Fprintf(w, "    %s\n", issue.Detail)
		}
		fmt.Fprintf(w, "    Detected %s.", issue.Since.Local().Format(time.DateTime))
		if len(issue.Repairs) > 0 {
			fmt.Fprintf(w, " Try: tilecast-admin %s", issue.Repairs[0])
		}
		fmt.Fprintln(w)
	}
}

func hasCritical(issues []supervisor.Issue) bool {
	for _, issue := range issues {
		if issue.Severity == supervisor.SeverityCritical {
			return true
		}
	}
	return false
}

func doctorCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "doctor",
		Short: "Run diagnostic checks on the host and the managed services",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			report, err := opts.client().Doctor(ctx)
			if err != nil {
				return err
			}
			if err := opts.print(cmd, report, func(w io.Writer) {
				table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
				for _, check := range report.Checks {
					fmt.Fprintf(table, "%s\t%s\t%s\n", strings.ToUpper(check.Status), check.Label, check.Detail)
				}
				table.Flush()
				renderIssues(w, report.Issues)
			}); err != nil {
				return err
			}
			for _, check := range report.Checks {
				if check.Status == "fail" {
					return &exitError{code: ExitUnhealthy, err: errors.New("one or more checks failed")}
				}
			}
			if hasCritical(report.Issues) {
				return &exitError{code: ExitUnhealthy, err: errors.New("one or more critical issues remain")}
			}
			return nil
		},
	}
}

func logsCommand(opts *options) *cobra.Command {
	var tail int
	var follow, timestamps bool
	command := &cobra.Command{
		Use:       "logs [server|postgres]",
		Short:     "Show the output of a managed service",
		Args:      cobra.MaximumNArgs(1),
		ValidArgs: []string{"server", "postgres"},
		RunE: func(cmd *cobra.Command, args []string) error {
			service := "server"
			if len(args) == 1 {
				service = args[0]
			}
			ctx := cmd.Context()
			if !follow {
				var cancel context.CancelFunc
				ctx, cancel = opts.context(ctx)
				defer cancel()
			}
			return opts.client().Logs(ctx, service, tail, follow, timestamps, cmd.OutOrStdout())
		},
	}
	command.Flags().IntVarP(&tail, "tail", "n", 200, "number of lines from the end")
	command.Flags().BoolVarP(&follow, "follow", "f", false, "keep streaming new output")
	command.Flags().BoolVarP(&timestamps, "timestamps", "t", false, "show timestamps")
	return command
}

func serviceCommand(opts *options, action, short string, confirm bool) *cobra.Command {
	var noWait bool
	command := &cobra.Command{
		Use:       action + " [server|postgres]...",
		Short:     short,
		ValidArgs: []string{"server", "postgres"},
		Args:      cobra.MaximumNArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			if confirm {
				target := "all managed services"
				if len(args) > 0 {
					target = strings.Join(args, " and ")
				}
				if err := opts.confirm(cmd, fmt.Sprintf("This will %s %s. Studio is unavailable until it finishes.", action, target)); err != nil {
					return err
				}
			}
			ctx, cancel := opts.context(cmd.Context())
			job, err := opts.client().ServiceAction(ctx, action, args)
			cancel()
			if err != nil {
				return err
			}
			return opts.follow(cmd, job, noWait)
		},
	}
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	if confirm {
		command.Flags().BoolVarP(&opts.yes, "yes", "y", false, "do not ask for confirmation")
	}
	return command
}

func repairCommand(opts *options) *cobra.Command {
	var noWait bool
	command := &cobra.Command{
		Use:   "repair",
		Short: "Make the managed services match the stored deployment again",
		Long: `repair re-applies the stored deployment. It pulls missing pinned images,
recreates containers whose configuration differs, starts stopped services,
and waits until Tilecast Server is ready. It never deletes data.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := opts.confirm(cmd, "Repair may recreate containers and briefly interrupt Studio."); err != nil {
				return err
			}
			ctx, cancel := opts.context(cmd.Context())
			job, err := opts.client().Reconcile(ctx)
			cancel()
			if err != nil {
				return err
			}
			return opts.follow(cmd, job, noWait)
		},
	}
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	command.Flags().BoolVarP(&opts.yes, "yes", "y", false, "do not ask for confirmation")
	return command
}

func jobsCommand(opts *options) *cobra.Command {
	var limit int
	command := &cobra.Command{
		Use:   "jobs [job-id]",
		Short: "List recent maintenance jobs, or show one job",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			if len(args) == 1 {
				job, err := opts.client().Job(ctx, args[0])
				if err != nil {
					return err
				}
				return opts.print(cmd, job, func(w io.Writer) { renderJob(w, job) })
			}
			list, err := opts.client().Jobs(ctx, limit)
			if err != nil {
				return err
			}
			return opts.print(cmd, list, func(w io.Writer) {
				table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
				fmt.Fprintln(table, "JOB\tKIND\tSTATUS\tPHASE\tCREATED")
				for _, job := range list {
					fmt.Fprintf(table, "%s\t%s\t%s\t%s\t%s\n", job.ID, job.Kind, job.Status, job.Phase, job.CreatedAt.Local().Format(time.DateTime))
				}
				table.Flush()
			})
		},
	}
	command.Flags().IntVar(&limit, "limit", 20, "number of jobs to list")
	return command
}

func renderJob(w io.Writer, job state.Job) {
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	fmt.Fprintf(table, "Job\t%s\nKind\t%s\nStatus\t%s\nPhase\t%s\nProgress\t%d%%\nRequested by\t%s\n", job.ID, job.Kind, job.Status, job.Phase, job.Progress, job.Requester)
	if job.Error != nil {
		fmt.Fprintf(table, "Error\t%s (%s)\n", job.Error.Message, job.Error.Code)
	}
	for _, checkpoint := range job.Checkpoints {
		fmt.Fprintf(table, "Checkpoint\t%s at %s\n", checkpoint.Name, checkpoint.At.Local().Format(time.TimeOnly))
	}
	table.Flush()
}

// follow waits for a job and reports its phases on stderr.
func (o *options) follow(cmd *cobra.Command, job state.Job, noWait bool) error {
	if noWait {
		return o.print(cmd, job, func(w io.Writer) { fmt.Fprintf(w, "Started job %s.\n", job.ID) })
	}
	job, err := o.wait(cmd, job)
	if err != nil {
		return err
	}
	if err := o.print(cmd, job, func(w io.Writer) {
		if job.Status == state.JobSucceeded {
			fmt.Fprintf(w, "Job %s succeeded.\n", job.ID)
		}
	}); err != nil {
		return err
	}
	if job.Status != state.JobSucceeded {
		message := string(job.Status)
		if job.Error != nil {
			message = job.Error.Message
		}
		return &exitError{code: ExitJobFailed, err: fmt.Errorf("job %s %s: %s", job.ID, job.Status, message)}
	}
	return nil
}

// wait polls a job until it finishes and reports phase changes.
func (o *options) wait(cmd *cobra.Command, job state.Job) (state.Job, error) {
	o.progress(cmd, "Job %s started (%s).", job.ID, job.Kind)
	lastPhase := ""
	for !job.Finished() {
		select {
		case <-cmd.Context().Done():
			o.progress(cmd, "Stopped waiting. The job continues; check it with: tilecast-admin jobs %s", job.ID)
			return job, &exitError{code: ExitFailure, err: cmd.Context().Err()}
		case <-time.After(750 * time.Millisecond):
		}
		ctx, cancel := o.context(cmd.Context())
		next, err := o.client().Job(ctx, job.ID)
		cancel()
		if err != nil {
			return job, err
		}
		job = next
		if job.Phase != lastPhase && job.Phase != "" {
			o.progress(cmd, "  %s (%d%%)", job.Phase, job.Progress)
			lastPhase = job.Phase
		}
	}
	return job, nil
}

func setupCodeCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "setup-code",
		Short: "Issue a new one-time code for first-run setup",
		Long: `setup-code issues a new one-time setup code and restarts Tilecast Server so
that it accepts the new code. Every earlier code stops working. The code is
valid for 24 hours and only until the first Owner account exists.

The code is printed once. Tilecast does not store it.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := opts.confirm(cmd, "This replaces the current setup code and restarts Tilecast Server."); err != nil {
				return err
			}
			ctx, cancel := opts.context(cmd.Context())
			issued, err := opts.client().IssueSetupCode(ctx)
			cancel()
			if err != nil {
				return err
			}
			job, err := opts.wait(cmd, issued.Job)
			if err != nil {
				return err
			}
			issued.Job = job
			if job.Status != state.JobSucceeded {
				message := string(job.Status)
				if job.Error != nil {
					message = job.Error.Message
				}
				if job.Reached("setup-code-stored") {
					// The new hash is on disk. The restart that makes
					// the Server read it may or may not have happened.
					return &exitError{code: ExitJobFailed, err: fmt.Errorf("job %s %s: %s. The new code %s was stored and may be active; if Studio rejects it, run setup-code again", job.ID, job.Status, message, issued.Code)}
				}
				return &exitError{code: ExitJobFailed, err: fmt.Errorf("job %s %s: %s. The new code is not active", job.ID, job.Status, message)}
			}
			return opts.print(cmd, issued, func(w io.Writer) {
				fmt.Fprintf(w, "Setup code: %s\n", issued.Code)
				fmt.Fprintf(w, "Expires:    %s\n", issued.ExpiresAt.Local().Format("2006-01-02 15:04 MST"))
				fmt.Fprintln(w, "Open Tilecast Studio and enter this code to create the first Owner account.")
			})
		},
	}
	command.Flags().BoolVarP(&opts.yes, "yes", "y", false, "do not ask for confirmation")
	return command
}

func rotateCredentialCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "rotate-server-credential",
		Short: "Replace the credential that Tilecast Server uses to reach the Supervisor",
		Long: `rotate-server-credential replaces the credential of the Server socket and
restarts Tilecast Server with the new one. The old credential stops working
at once. Use it when the credential may have leaked, for example after the
Server was compromised or a backup of /etc/tilecast was exposed.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := opts.confirm(cmd, "This replaces the Server credential and restarts Tilecast Server."); err != nil {
				return err
			}
			ctx, cancel := opts.context(cmd.Context())
			job, err := opts.client().RotateServerCredential(ctx)
			cancel()
			if err != nil {
				return err
			}
			return opts.follow(cmd, job, false)
		},
	}
	command.Flags().BoolVarP(&opts.yes, "yes", "y", false, "do not ask for confirmation")
	return command
}

func (o *options) confirm(cmd *cobra.Command, prompt string) error {
	if err := cmd.Context().Err(); err != nil {
		return err
	}
	if o.yes {
		return nil
	}
	if !o.isTTY() {
		return &exitError{code: ExitUsage, err: errors.New("confirmation required; pass --yes to continue without a terminal")}
	}
	fmt.Fprintf(cmd.ErrOrStderr(), "%s Continue? [y/N] ", prompt)
	answers := make(chan string, 1)
	go func() {
		var answer string
		_, _ = fmt.Fscanln(o.stdin, &answer)
		answers <- answer
	}()
	select {
	case <-cmd.Context().Done():
		return cmd.Context().Err()
	case answer := <-answers:
		if err := cmd.Context().Err(); err != nil {
			return err
		}
		if answer != "y" && answer != "Y" && answer != "yes" {
			return &exitError{code: ExitFailure, err: errors.New("cancelled")}
		}
	}
	return nil
}
