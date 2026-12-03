package admincli

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

func backupCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "backup",
		Short: "Create, verify, list, and restore backups, and manage the off-site repository",
		Long: `backup uses the Tilecast Server backup engine in a maintenance container, so
it works when Tilecast Server is stopped. create and restore stop the
Server while they run. Off-site copies go to a Restic repository.`,
	}
	command.AddCommand(backupListCommand(opts), backupCreateCommand(opts), backupVerifyCommand(opts),
		backupRestoreCommand(opts), backupRecoveryPointsCommand(opts), backupRootCommand(opts), offsiteCommand(opts))
	return command
}

func (o *options) startJob(cmd *cobra.Command, method, path string, body any, noWait bool) error {
	ctx, cancel := o.context(cmd.Context())
	var job state.Job
	err := o.client().Call(ctx, method, path, body, &job)
	cancel()
	if err != nil {
		return err
	}
	return o.follow(cmd, job, noWait)
}

func backupListCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List the archives of the Server backup catalog",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.longContext(cmd, 5*time.Minute)
			defer cancel()
			var archives []supervisor.LocalArchive
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/backups", nil, &archives); err != nil {
				return err
			}
			return opts.print(cmd, archives, func(w io.Writer) {
				table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
				fmt.Fprintln(table, "CREATED\tKIND\tVERIFICATION\tSIZE\tVERSION\tARCHIVE")
				for _, archive := range archives {
					fmt.Fprintf(table, "%s\t%s\t%s\t%d MiB\t%s\t%s\n", archive.CreatedAt.Local().Format(time.DateTime), archive.Kind, archive.Verification, archive.SizeBytes>>20, archive.TilecastVersion, archive.FileName)
				}
				table.Flush()
			})
		},
	}
}

func backupCreateCommand(opts *options) *cobra.Command {
	var noWait bool
	command := &cobra.Command{
		Use:   "create",
		Short: "Stop the Server, create and verify a full backup, and start the Server again",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := opts.confirm(cmd, "Tilecast Server stops while the backup is created. Players keep playing their downloaded content."); err != nil {
				return err
			}
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/create", struct{}{}, noWait)
		},
	}
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	command.Flags().BoolVarP(&opts.yes, "yes", "y", false, "do not ask for confirmation")
	return command
}

func backupVerifyCommand(opts *options) *cobra.Command {
	var noWait bool
	command := &cobra.Command{
		Use:   "verify <archive>",
		Short: "Check every checksum of an archive in the Server backup root",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/verify", api.ArchiveRequest{Archive: args[0]}, noWait)
		},
	}
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	return command
}

func backupRestoreCommand(opts *options) *cobra.Command {
	var planOnly, yes, noWait bool
	command := &cobra.Command{
		Use:   "restore <archive>",
		Short: "Plan or apply the restore of an archive of this installation",
		Long: `restore verifies the archive, shows what it replaces, and asks you to type
RESTORE. It stops Tilecast Server, keeps a pre-restore archive of the
current state, restores the database and media with the Server's own
restore command, and starts the Server again. It refuses an archive of a
different installation and never overrides the database lock that a
running Server holds.`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx, cancel := opts.longContext(cmd, 30*time.Minute)
			var plan supervisor.RestorePlanView
			err := opts.client().Call(ctx, http.MethodPost, "/v1/backups/restore/plan", api.ArchiveRequest{Archive: args[0]}, &plan)
			cancel()
			if err != nil {
				return err
			}
			if planOnly || opts.json && !yes {
				return opts.print(cmd, plan, func(w io.Writer) { renderRestorePlan(w, plan) })
			}
			renderRestorePlan(cmd.ErrOrStderr(), plan)
			if len(plan.MissingSecretKeys) > 0 {
				return &exitError{code: ExitUnhealthy, err: fmt.Errorf("the archive holds plugin secrets protected by keys this Server does not hold (%s); import the exported keys first", strings.Join(plan.MissingSecretKeys, ", "))}
			}
			if !plan.Restorable {
				return &exitError{code: ExitUnhealthy, err: errors.New("this archive belongs to a different installation; Managed does not restore it here")}
			}
			if !yes {
				if !opts.isTTY() {
					return &exitError{code: ExitUsage, err: errors.New("confirmation required; pass --yes to continue without a terminal")}
				}
				fmt.Fprint(cmd.ErrOrStderr(), "\nThis REPLACES the database and all media. Type RESTORE to continue: ")
				var answer string
				_, _ = fmt.Fscanln(opts.stdin, &answer)
				if strings.TrimSpace(answer) != "RESTORE" {
					return &exitError{code: ExitFailure, err: errors.New("cancelled")}
				}
			}
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/restore", api.RestoreRequest{Archive: args[0], Confirm: "RESTORE"}, noWait)
		},
	}
	command.Flags().BoolVar(&planOnly, "plan", false, "show the restore plan and change nothing")
	command.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for the typed confirmation")
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	return command
}

func renderRestorePlan(w io.Writer, plan supervisor.RestorePlanView) {
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	fmt.Fprintf(table, "Archive\t%s\nCreated\t%s\nTilecast\t%s (schema %d)\nSize\t%d MiB\nArchive installation\t%s\nThis installation\t%s\nCurrent schema\t%d (this Server supports %d)\n",
		plan.Archive, plan.CreatedAt, plan.TilecastVersion, plan.SchemaVersion, plan.SizeBytes>>20, plan.InstallationID, plan.CurrentInstallationID, plan.CurrentSchemaVersion, plan.BinarySchemaVersion)
	table.Flush()
	if plan.IdentityMismatch {
		fmt.Fprintln(w, "\nThis archive belongs to a DIFFERENT installation. Moving an installation is not a restore.")
	}
}

func backupRecoveryPointsCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "recovery-points",
		Short: "List the update recovery points that the Supervisor protects",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var points []supervisor.UpdateResult
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/backups/recovery-points", nil, &points); err != nil {
				return err
			}
			return opts.print(cmd, points, func(w io.Writer) {
				table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
				fmt.Fprintln(table, "UPDATE\tFROM\tTO\tRESULT\tARCHIVE")
				for _, point := range points {
					fmt.Fprintf(table, "%s\t%s\t%s\t%s\t%s\n", point.StartedAt.Local().Format(time.DateTime), point.From, point.To, point.Result, point.RecoveryPoint.Archive)
				}
				table.Flush()
			})
		},
	}
}

func backupRootCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "root",
		Short: "Approve host directories for local off-site repositories",
		Long: `root controls which host directories a local Restic repository may use, for
example a separately mounted drive. Studio can choose only an approved
directory. System locations are refused.`,
	}
	list := &cobra.Command{
		Use: "list", Short: "List approved directories", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var roots []string
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/backups/roots", nil, &roots); err != nil {
				return err
			}
			return opts.print(cmd, roots, func(w io.Writer) {
				for _, root := range roots {
					fmt.Fprintln(w, root)
				}
			})
		},
	}
	approve := &cobra.Command{
		Use: "approve <directory>", Short: "Approve a directory", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var roots []string
			if err := opts.client().Call(ctx, http.MethodPost, "/v1/backups/roots", api.RootRequest{Root: args[0]}, &roots); err != nil {
				return err
			}
			return opts.print(cmd, roots, func(w io.Writer) {
				fmt.Fprintf(w, "Approved %s. A repository on the disk of the Docker data does not protect against a disk failure.\n", args[0])
			})
		},
	}
	remove := &cobra.Command{
		Use: "remove <directory>", Short: "Withdraw an approval", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var roots []string
			if err := opts.client().Call(ctx, http.MethodDelete, "/v1/backups/roots", api.RootRequest{Root: args[0]}, &roots); err != nil {
				return err
			}
			return opts.print(cmd, roots, func(w io.Writer) { fmt.Fprintf(w, "Removed %s.\n", args[0]) })
		},
	}
	command.AddCommand(list, approve, remove)
	return command
}

func offsiteCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "offsite",
		Short: "Show and check the off-site Restic repository",
		Long: `offsite shows the off-site Restic repository and runs its operations. Owners
configure the destination in Studio. Keep the repository password outside
this installation: without it, the off-site backups cannot be read.`,
	}
	status := &cobra.Command{
		Use: "status", Short: "Show the destination and the last operations", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var view supervisor.OffsiteView
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/backups/offsite", nil, &view); err != nil {
				return err
			}
			return opts.print(cmd, view, func(w io.Writer) { renderOffsite(w, view) })
		},
	}
	var full, noWait bool
	check := &cobra.Command{
		Use: "check", Short: "Verify the repository (--full reads every data blob)", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/offsite/check", api.CheckRequest{Full: full}, noWait)
		},
	}
	check.Flags().BoolVar(&full, "full", false, "download and verify every data blob")
	check.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	snapshots := &cobra.Command{
		Use: "snapshots", Short: "List the archive snapshots of this installation", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.longContext(cmd, 5*time.Minute)
			defer cancel()
			var list []supervisor.OffsiteSnapshot
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/backups/offsite/snapshots", nil, &list); err != nil {
				return err
			}
			return opts.print(cmd, list, func(w io.Writer) {
				table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
				fmt.Fprintln(table, "SNAPSHOT\tTIME\tARCHIVE\tPROTECTED")
				for _, snapshot := range list {
					fmt.Fprintf(table, "%s\t%s\t%s\t%t\n", snapshot.ShortID, snapshot.Time.Local().Format(time.DateTime), snapshot.Archive, snapshot.Protected)
				}
				table.Flush()
			})
		},
	}
	copyCommand := &cobra.Command{
		Use: "copy <archive>", Short: "Copy an archive and the recovery material off-site", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/offsite/copy", api.ArchiveRequest{Archive: args[0]}, false)
		},
	}
	stage := &cobra.Command{
		Use: "stage <snapshot-id>", Short: "Restore a snapshot into the Server backup root for verification and restore", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if !restic.ValidSnapshotID(args[0]) {
				return &exitError{code: ExitUsage, err: errors.New("give the full snapshot ID from: tilecast-admin backup offsite snapshots --json")}
			}
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/offsite/snapshots/"+args[0]+"/stage", struct{}{}, false)
		},
	}
	prune := &cobra.Command{
		Use: "prune", Short: "Apply retention to this installation's snapshots and remove unreferenced data", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/offsite/prune", struct{}{}, false)
		},
	}
	unlock := &cobra.Command{
		Use: "unlock", Short: "Remove stale repository locks (a live process keeps its lock)", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := opts.confirm(cmd, "Run this only when no other backup program uses the repository."); err != nil {
				return err
			}
			return opts.startJob(cmd, http.MethodPost, "/v1/backups/offsite/unlock", struct{}{}, false)
		},
	}
	unlock.Flags().BoolVarP(&opts.yes, "yes", "y", false, "do not ask for confirmation")
	command.AddCommand(status, check, snapshots, copyCommand, stage, prune, unlock)
	return command
}

func renderOffsite(w io.Writer, view supervisor.OffsiteView) {
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	if !view.Configured {
		fmt.Fprintln(table, "Destination\tnot configured. Configure one in Studio under Settings, Backups.")
	} else {
		fmt.Fprintf(table, "Destination\t%s (%s)\nRepository\t%s\n", view.Description, view.Destination.Type, view.RepositoryID)
		fmt.Fprintf(table, "Retention\t%d daily, %d weekly, %d monthly\n", view.Retention.KeepDaily, view.Retention.KeepWeekly, view.Retention.KeepMonthly)
		if view.SameDisk {
			fmt.Fprintln(table, "Warning\tthe repository is on the disk of the Docker data; it does not survive a disk failure")
		}
	}
	if view.ResticAvailable {
		fmt.Fprintf(table, "Restic\t%s\n", view.ResticVersion)
	} else {
		fmt.Fprintf(table, "Restic\tnot available (install restic %s or later)\n", restic.MinimumVersion)
	}
	if copy := view.Status.LastCopy; copy != nil {
		fmt.Fprintf(table, "Last copy\t%s, %s, snapshot %s\n", copy.At.Local().Format(time.DateTime), copy.Archive, copy.SnapshotID)
	}
	if check := view.Status.LastCheck; check != nil {
		fmt.Fprintf(table, "Last check\t%s, full %t, ok %t\n", check.At.Local().Format(time.DateTime), check.Full, check.OK)
	}
	if failure := view.Status.LastFailure; failure != nil {
		fmt.Fprintf(table, "Last failure\t%s %s: %s\n", failure.At.Local().Format(time.DateTime), failure.Operation, failure.Message)
	}
	table.Flush()
}
