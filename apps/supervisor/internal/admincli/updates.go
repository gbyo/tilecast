package admincli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

func updateCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "update",
		Short: "Check, plan, install, and recover Tilecast Server updates",
		Long: `update installs Tilecast Server releases that the signed Tilecast Managed
release metadata lists. Every update creates and verifies a recovery
point first. When the new version fails, the Supervisor restores the
previous version and its data from that recovery point.

An installation never updates itself: install always needs this command or
an Owner in Studio.`,
	}
	command.AddCommand(updateStatusCommand(opts), updateCheckCommand(opts), updatePlanCommand(opts),
		updateInstallCommand(opts), updateChannelCommand(opts), updateRecoverCommand(opts))
	return command
}

func updateStatusCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show the installed release, the policy, the last check, and the history",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var view supervisor.UpdatesView
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/updates", nil, &view); err != nil {
				return err
			}
			return opts.print(cmd, view, func(w io.Writer) { renderUpdates(w, view) })
		},
	}
}

func renderUpdates(w io.Writer, view supervisor.UpdatesView) {
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	if view.Installed != nil {
		verified := "not verified"
		if view.Installed.Verified {
			verified = "verified"
		}
		fmt.Fprintf(table, "Installed\tTilecast %s (%s, %s)\n", view.Installed.Version, view.Installed.Channel, verified)
	}
	fmt.Fprintf(table, "Supervisor\t%s (protocol %d)\n", view.Supervisor.Version, view.Supervisor.Protocol)
	pin := "none"
	if view.Policy.PinnedVersion != "" {
		pin = view.Policy.PinnedVersion
	}
	fmt.Fprintf(table, "Channel\t%s (pinned: %s, automatic checks: %t)\n", view.Policy.Channel, pin, view.Policy.AutomaticChecks)
	if !view.Configured {
		fmt.Fprintf(table, "Releases\tthis build has no release trust anchor\n")
	}
	if check := view.Check; check != nil {
		fmt.Fprintf(table, "Last check\t%s\n", check.CheckedAt.Local().Format(time.DateTime))
		switch {
		case check.Error != nil:
			fmt.Fprintf(table, "Check result\t%s (%s)\n", check.Error.Message, check.Error.Code)
		case check.Available != nil && check.Available.Assessment.Installable:
			fmt.Fprintf(table, "Available\tTilecast %s. Run: tilecast-admin update plan\n", check.Available.Version)
		case check.Available != nil && check.Available.Assessment.Newer:
			fmt.Fprintf(table, "Available\tTilecast %s cannot be installed yet\n", check.Available.Version)
			for _, blocker := range check.Available.Assessment.Blockers {
				fmt.Fprintf(table, "\t%s (%s)\n", blocker.Detail, blocker.Code)
			}
		default:
			fmt.Fprintf(table, "Available\tup to date\n")
		}
		if supervisorPackage := check.Available; supervisorPackage != nil && supervisorPackage.Supervisor != nil && supervisorPackage.Supervisor.Newer {
			fmt.Fprintf(table, "Supervisor update\t%s. Run: tilecast-admin supervisor-update install %s\n", supervisorPackage.Supervisor.Version, supervisorPackage.Supervisor.Version)
		}
	}
	if pending := view.Pending; pending != nil {
		fmt.Fprintf(table, "In progress\t%s to %s, phase %s\n", pending.From, pending.To, pending.Phase)
	}
	table.Flush()
	if len(view.History) > 0 {
		fmt.Fprintln(w)
		history := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
		fmt.Fprintln(history, "FINISHED\tFROM\tTO\tRESULT\tDETAIL")
		for _, entry := range view.History {
			fmt.Fprintf(history, "%s\t%s\t%s\t%s\t%s\n", entry.FinishedAt.Local().Format(time.DateTime), entry.From, entry.To, entry.Result, entry.Message)
		}
		history.Flush()
	}
}

func updateCheckCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "check",
		Short: "Refresh the signed release metadata and look for an update",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.longContext(cmd, 3*time.Minute)
			defer cancel()
			var check supervisor.UpdateCheck
			if err := opts.client().Call(ctx, http.MethodPost, "/v1/updates/check", struct{}{}, &check); err != nil {
				return err
			}
			if err := opts.print(cmd, check, func(w io.Writer) {
				renderUpdates(w, supervisor.UpdatesView{Check: &check, Policy: supervisor.UpdatePolicy{Channel: check.Channel, PinnedVersion: check.PinnedVersion}, Configured: true})
			}); err != nil {
				return err
			}
			if check.Error != nil {
				return &exitError{code: ExitFailure, err: errors.New(check.Error.Message)}
			}
			return nil
		},
	}
}

func updatePlanCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "plan [version]",
		Short: "Show what installing the available update would do, without changing anything",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			version := ""
			if len(args) == 1 {
				version = args[0]
			}
			plan, err := opts.plan(cmd, version)
			if err != nil {
				return err
			}
			if err := opts.print(cmd, plan, func(w io.Writer) { renderPlan(w, plan) }); err != nil {
				return err
			}
			if !plan.Installable {
				return &exitError{code: ExitUnhealthy, err: errors.New("the update cannot be installed now")}
			}
			return nil
		},
	}
}

func (o *options) plan(cmd *cobra.Command, version string) (supervisor.UpdatePlan, error) {
	ctx, cancel := o.longContext(cmd, 5*time.Minute)
	defer cancel()
	var plan supervisor.UpdatePlan
	err := o.client().Call(ctx, http.MethodPost, "/v1/updates/plan", api.VersionRequest{Version: version}, &plan)
	return plan, err
}

func renderPlan(w io.Writer, plan supervisor.UpdatePlan) {
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	fmt.Fprintf(table, "Installed\tTilecast %s\n", plan.Installed.Version)
	if plan.Target != nil {
		target := plan.Target
		fmt.Fprintf(table, "Update\tTilecast %s (%s)\n", target.Version, target.Channel)
		if target.Inherited {
			fmt.Fprintf(table, "Server build\t%s (inherited from an earlier release)\n", target.ServerCommit)
		}
		if target.Notes != nil {
			fmt.Fprintf(table, "Release notes\t%s\n", target.Notes.URL)
		}
	}
	fmt.Fprintf(table, "Restarts\t%v\n", plan.Restarts)
	if plan.RecoveryEstimateBytes > 0 {
		fmt.Fprintf(table, "Recovery point\tabout %d MiB\n", plan.RecoveryEstimateBytes>>20)
	}
	table.Flush()
	fmt.Fprintln(w)
	checks := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	fmt.Fprintln(checks, "CHECK\tRESULT\tDETAIL")
	for _, item := range plan.Checks {
		detail := item.Detail
		if item.Code != "" && item.Status != "pass" {
			detail += " (" + item.Code + ")"
		}
		fmt.Fprintf(checks, "%s\t%s\t%s\n", item.ID, item.Status, detail)
	}
	checks.Flush()
	fmt.Fprintln(w, "\nThe Server stops while the recovery point is created and the new version")
	fmt.Fprintln(w, "starts. Players keep playing their downloaded content; screens reconnect after.")
}

func updateInstallCommand(opts *options) *cobra.Command {
	var noWait bool
	command := &cobra.Command{
		Use:   "install <version>",
		Short: "Install the available update after creating a verified recovery point",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			plan, err := opts.plan(cmd, args[0])
			if err != nil {
				return err
			}
			if !plan.Installable {
				if !opts.json {
					renderPlan(cmd.ErrOrStderr(), plan)
				}
				return &exitError{code: ExitUnhealthy, err: errors.New("the update cannot be installed now")}
			}
			if !opts.json && !opts.quiet {
				renderPlan(cmd.ErrOrStderr(), plan)
			}
			if err := opts.confirm(cmd, fmt.Sprintf("Install Tilecast %s now? Tilecast Server stops during the update.", args[0])); err != nil {
				return err
			}
			ctx, cancel := opts.context(cmd.Context())
			var job state.Job
			err = opts.client().Call(ctx, http.MethodPost, "/v1/updates/install", api.VersionRequest{Version: args[0]}, &job)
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

func updateChannelCommand(opts *options) *cobra.Command {
	var pin string
	var noPin, manualChecks bool
	command := &cobra.Command{
		Use:   "channel stable|beta",
		Short: "Choose the release channel, pin a version, and turn automatic checks on or off",
		Long: `channel changes which releases the installation is offered. It installs
nothing. A pin holds the installation at one listed release; Managed never
selects a release older than the installed one.`,
		Args:      cobra.ExactArgs(1),
		ValidArgs: []string{"stable", "beta"},
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx, cancel := opts.longContext(cmd, 3*time.Minute)
			defer cancel()
			var current supervisor.UpdatesView
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/updates", nil, &current); err != nil {
				return err
			}
			request := api.PolicyRequest{Channel: args[0], PinnedVersion: current.Policy.PinnedVersion, AutomaticChecks: !manualChecks}
			if pin != "" {
				request.PinnedVersion = pin
			}
			if noPin {
				request.PinnedVersion = ""
			}
			var policy supervisor.UpdatePolicy
			if err := opts.client().Call(ctx, http.MethodPut, "/v1/updates/policy", request, &policy); err != nil {
				return err
			}
			return opts.print(cmd, policy, func(w io.Writer) {
				fmt.Fprintf(w, "Channel %s, pinned %q, automatic checks %t.\n", policy.Channel, policy.PinnedVersion, policy.AutomaticChecks)
			})
		},
	}
	command.Flags().StringVar(&pin, "pin", "", "hold the installation at this release version")
	command.Flags().BoolVar(&noPin, "no-pin", false, "remove the version pin")
	command.Flags().BoolVar(&manualChecks, "manual-checks", false, "turn off the automatic check every six hours")
	return command
}

func updateRecoverCommand(opts *options) *cobra.Command {
	var noWait bool
	command := &cobra.Command{
		Use:   "recover",
		Short: "Resume the recovery of an interrupted or failed update",
		Long: `recover continues the recorded update transaction from the phase it reached.
When the new version may have changed the database, it restores the
recovery point with the previous Server and starts the previous version. It
takes no target: it can only return to the deployment recorded before the
update started.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := opts.confirm(cmd, "Recovery stops Tilecast Server and may restore its database and media from the recovery point."); err != nil {
				return err
			}
			ctx, cancel := opts.context(cmd.Context())
			var job state.Job
			err := opts.client().Call(ctx, http.MethodPost, "/v1/updates/recover", struct{}{}, &job)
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

func supervisorUpdateCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "supervisor-update",
		Short: "Show or install Supervisor package updates",
	}
	command.AddCommand(&cobra.Command{
		Use:   "status",
		Short: "Show the running Supervisor and the available package",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var view supervisor.UpdatesView
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/updates", nil, &view); err != nil {
				return err
			}
			status := view.Supervisor
			return opts.print(cmd, status, func(w io.Writer) {
				fmt.Fprintf(w, "Supervisor %s (protocol %d)\n", status.Version, status.Protocol)
				if status.Available != nil && status.Available.Newer {
					fmt.Fprintf(w, "Package %s is available (%d bytes, sha256 %s).\n", status.Available.Version, status.Available.SizeBytes, status.Available.SHA256)
				}
				if status.Pending {
					fmt.Fprintln(w, "A package update is in progress.")
				}
				if status.Last != nil {
					fmt.Fprintf(w, "Last update: %s to %s, %s %s\n", status.Last.From, status.Last.To, status.Last.Result, status.Last.Message)
				}
			})
		},
	})
	var yes bool
	install := &cobra.Command{
		Use:   "install <version>",
		Short: "Install the Supervisor package of a release with dpkg",
		Long: `install downloads the Supervisor package that the signed release inventory
lists, verifies its digest, size, and control fields, keeps the running
package for a rollback, and hands the update to tilecast-supervisor-update.service.
Tilecast Server and the Players keep running. The Supervisor restarts.`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			opts.yes = yes
			if err := opts.confirm(cmd, "The Supervisor restarts on the new package."); err != nil {
				return err
			}
			ctx, cancel := opts.context(cmd.Context())
			var job state.Job
			err := opts.client().Call(ctx, http.MethodPost, "/v1/supervisor-update", api.VersionRequest{Version: args[0]}, &job)
			cancel()
			if err != nil {
				return err
			}
			return opts.print(cmd, job, func(w io.Writer) {
				fmt.Fprintf(w, "Started job %s. The Supervisor restarts during the update; check the result with: tilecast-admin supervisor-update status\n", job.ID)
			})
		},
	}
	install.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	command.AddCommand(install)
	return command
}

// longContext bounds a request that waits for the Internet or a container.
func (o *options) longContext(cmd *cobra.Command, bound time.Duration) (context.Context, context.CancelFunc) {
	if o.timeout <= 0 {
		return context.WithCancel(cmd.Context())
	}
	return context.WithTimeout(cmd.Context(), max(o.timeout, bound))
}
