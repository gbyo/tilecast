package admincli

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"github.com/tilecast/tilecast/apps/supervisor/internal/adoption"
	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// typed asks for a typed confirmation word on a terminal, or requires
// --yes without one.
func (o *options) typed(cmd *cobra.Command, yes bool, prompt, word string) error {
	if yes {
		return nil
	}
	if !o.isTTY() {
		return &exitError{code: ExitUsage, err: errors.New("confirmation required; pass --yes to continue without a terminal")}
	}
	fmt.Fprintf(cmd.ErrOrStderr(), "\n%s Type %s to continue: ", prompt, word)
	line, _ := bufio.NewReader(o.stdin).ReadString('\n')
	if strings.TrimSpace(line) != word {
		return &exitError{code: ExitFailure, err: errors.New("cancelled")}
	}
	return nil
}

// acknowledge checks that every required acknowledgement was given with
// --acknowledge, or asks for each one on a terminal.
func (o *options) acknowledge(cmd *cobra.Command, required []adoption.Acknowledgement, given []string, yes bool) ([]string, error) {
	accepted := slices.Clone(given)
	for _, ack := range required {
		if slices.Contains(accepted, ack.ID) {
			continue
		}
		if yes || !o.isTTY() {
			return nil, &exitError{code: ExitUsage, err: fmt.Errorf("the plan needs --acknowledge %s: %s", ack.ID, ack.Message)}
		}
		fmt.Fprintf(cmd.ErrOrStderr(), "\n%s\nAccept this change? [y/N] ", ack.Message)
		line, _ := bufio.NewReader(o.stdin).ReadString('\n')
		if answer := strings.ToLower(strings.TrimSpace(line)); answer != "y" && answer != "yes" {
			return nil, &exitError{code: ExitFailure, err: errors.New("cancelled")}
		}
		accepted = append(accepted, ack.ID)
	}
	return accepted, nil
}

func adoptCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "adopt",
		Short: "Move a Tilecast Container installation on this host under Tilecast Managed",
		Long: `adopt moves a Tilecast Container installation on this host under the
Supervisor. It keeps the installation identity, accounts, paired Players,
content, media, extensions, history, and settings, and reuses the Docker
volumes in place. discover and plan change nothing. apply runs the plan you
reviewed; if the host changed since, it changes nothing and asks you to
plan again. Until the adoption commits, any failure restores the Container
installation.`,
	}
	var localAddress string
	discover := &cobra.Command{
		Use:   "discover",
		Short: "List the Tilecast installations on this host",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.longContext(cmd, time.Minute)
			defer cancel()
			var discovery adoption.Discovery
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/adoption/discover", nil, &discovery); err != nil {
				return err
			}
			return opts.print(cmd, discovery, func(w io.Writer) { renderDiscovery(w, discovery) })
		},
	}
	plan := &cobra.Command{
		Use:   "plan [project]",
		Short: "Show what adopting an installation would do, without changing anything",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			result, err := opts.adoptionPlan(cmd, args, localAddress)
			if err != nil {
				return err
			}
			if err := opts.print(cmd, result, func(w io.Writer) { renderAdoptionPlan(w, result) }); err != nil {
				return err
			}
			if !result.Ready {
				return &exitError{code: ExitUnhealthy, err: errors.New("the installation cannot be adopted yet")}
			}
			return nil
		},
	}
	plan.Flags().StringVar(&localAddress, "local-address", "", "the host address Players use, when the plan cannot choose one")
	var fingerprint string
	var acks []string
	var yes, noWait bool
	apply := &cobra.Command{
		Use:   "apply [project]",
		Short: "Adopt an installation with the plan you reviewed",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			result, err := opts.adoptionPlan(cmd, args, localAddress)
			if err != nil {
				return err
			}
			renderAdoptionPlan(cmd.ErrOrStderr(), result)
			if !result.Ready {
				return &exitError{code: ExitUnhealthy, err: errors.New("the installation cannot be adopted yet")}
			}
			if fingerprint != "" && fingerprint != result.Fingerprint {
				return &exitError{code: ExitFailure, err: errors.New("the host changed since the plan you reviewed; review the plan again")}
			}
			accepted, err := opts.acknowledge(cmd, result.Translation.Acknowledgements, acks, yes)
			if err != nil {
				return err
			}
			if err := opts.typed(cmd, yes, "Tilecast stops for a few minutes while the installation moves. Players keep playing their downloaded content.", "ADOPT"); err != nil {
				return err
			}
			return opts.startJob(cmd, http.MethodPost, "/v1/adoption/apply", api.AdoptionApplyRequest{
				Project: result.Installation.Project, Fingerprint: result.Fingerprint, LocalAddress: localAddress, Acknowledgements: accepted,
			}, noWait)
		},
	}
	apply.Flags().StringVar(&localAddress, "local-address", "", "the host address Players use, when the plan cannot choose one")
	apply.Flags().StringVar(&fingerprint, "fingerprint", "", "refuse unless the plan still has this fingerprint")
	apply.Flags().StringSliceVar(&acks, "acknowledge", nil, "accept a change the plan lists (repeatable)")
	apply.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	apply.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	command.AddCommand(discover, plan, apply, hostStatusCommand(opts), recoverCommand(opts, "/v1/adoption/recover", "Finish an interrupted adoption: forward after its commit, back before it"))
	return command
}

func (o *options) adoptionPlan(cmd *cobra.Command, args []string, localAddress string) (adoption.Plan, error) {
	ctx, cancel := o.longContext(cmd, 5*time.Minute)
	defer cancel()
	project := ""
	if len(args) == 1 {
		project = args[0]
	} else {
		var discovery adoption.Discovery
		if err := o.client().Call(ctx, http.MethodGet, "/v1/adoption/discover", nil, &discovery); err != nil {
			return adoption.Plan{}, err
		}
		var containers []string
		for _, candidate := range discovery.Candidates {
			if candidate.Kind == adoption.KindContainer {
				containers = append(containers, candidate.Project)
			}
		}
		switch len(containers) {
		case 0:
			return adoption.Plan{}, &exitError{code: ExitFailure, err: errors.New("no Tilecast Container installation was found on this host")}
		case 1:
			project = containers[0]
		default:
			return adoption.Plan{}, &exitError{code: ExitUsage, err: fmt.Errorf("several installations were found (%s); name one", strings.Join(containers, ", "))}
		}
	}
	var plan adoption.Plan
	err := o.client().Call(ctx, http.MethodPost, "/v1/adoption/plan", api.AdoptionPlanRequest{Project: project, LocalAddress: localAddress}, &plan)
	return plan, err
}

func renderDiscovery(w io.Writer, discovery adoption.Discovery) {
	if len(discovery.Candidates) == 0 {
		fmt.Fprintln(w, "No Tilecast installation was found on this host.")
	}
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	if len(discovery.Candidates) > 0 {
		fmt.Fprintln(table, "PROJECT\tKIND\tCONTAINERS\tBLOCKERS")
	}
	for _, candidate := range discovery.Candidates {
		var blockers []string
		for _, issue := range candidate.Blockers {
			blockers = append(blockers, issue.Code)
		}
		fmt.Fprintf(table, "%s\t%s\t%d\t%s\n", candidate.Project, candidate.Kind, len(candidate.Containers), strings.Join(blockers, ", "))
	}
	table.Flush()
	for _, volume := range discovery.OrphanedVolumes {
		fmt.Fprintf(w, "Volume %s (%d MiB) is not used by any container. Nothing will change it.\n", volume.Name, volume.SizeBytes>>20)
	}
}

func renderAdoptionPlan(w io.Writer, plan adoption.Plan) {
	table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	fmt.Fprintf(table, "Project\t%s\n", plan.Installation.Project)
	if plan.Installation.OrganizationName != "" {
		fmt.Fprintf(table, "Organization\t%s\n", plan.Installation.OrganizationName)
	}
	fmt.Fprintf(table, "Installation\t%s\n", plan.Installation.ID)
	fmt.Fprintf(table, "Tilecast\t%s (stays the same)\n", plan.Installation.ServerVersion)
	if plan.Target.StudioOrigin != "" {
		fmt.Fprintf(table, "Studio address\t%s\n", plan.Target.StudioOrigin)
	}
	fmt.Fprintf(table, "Downtime\t%s\n", plan.Downtime)
	fmt.Fprintf(table, "Backup first\tabout %d MiB, %d MiB free\n", plan.Storage.BackupBytes>>20, plan.Storage.FreeBytes>>20)
	table.Flush()
	if len(plan.Volumes) > 0 {
		fmt.Fprintln(w, "\nVolumes (never removed):")
		for _, volume := range plan.Volumes {
			fmt.Fprintf(w, "  %s  %s, %s\n", volume.Name, volume.Purpose, volume.Action)
		}
	}
	if len(plan.Translation.Credentials) > 0 {
		fmt.Fprintln(w, "\nCredentials (values are never shown):")
		for _, credential := range plan.Translation.Credentials {
			fmt.Fprintf(w, "  %s: %s\n", credential.Name, credential.Action)
		}
	}
	if len(plan.Translation.Changes) > 0 {
		fmt.Fprintln(w, "\nChanges:")
		for _, change := range plan.Translation.Changes {
			fmt.Fprintf(w, "  %s: %s\n", change.Setting, change.Reason)
		}
	}
	for _, ack := range plan.Translation.Acknowledgements {
		fmt.Fprintf(w, "\nNeeds --acknowledge %s: %s\n", ack.ID, ack.Message)
	}
	if plan.Update != nil {
		fmt.Fprintf(w, "\nUpdate the Container installation first: %s\n  %s\n", plan.Update.Reason, plan.Update.Command)
	}
	for _, blocker := range plan.Blockers {
		fmt.Fprintf(w, "\nBlocked: %s\n", blocker.Message)
	}
	fmt.Fprintf(w, "\n%s\nFingerprint %s\n", plan.Rollback, plan.Fingerprint)
}

func hostStatusCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Show unfinished adoptions, detaches, and restores, and their history",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			var view api.HostTransactions
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/host/transactions", nil, &view); err != nil {
				return err
			}
			return opts.print(cmd, view, func(w io.Writer) {
				pending := false
				if view.Adoption != nil {
					pending = true
					fmt.Fprintf(w, "Adoption of %s: %s (decision %q). Run tilecast-admin adopt recover.\n", view.Adoption.Project, view.Adoption.Phase, view.Adoption.Decision)
				}
				if view.Detach != nil {
					pending = true
					fmt.Fprintf(w, "Return to Container: %s. Run tilecast-admin detach recover.\n", view.Detach.Phase)
				}
				if view.Recovery != nil {
					pending = true
					fmt.Fprintf(w, "Installation restore: %s. Run tilecast-admin recovery recover.\n", view.Recovery.Phase)
				}
				if !pending {
					fmt.Fprintln(w, "Nothing is unfinished.")
				}
				for _, entry := range view.AdoptionHistory {
					fmt.Fprintf(w, "%s  adoption of %s  %s %s\n", entry.FinishedAt.Local().Format(time.DateTime), entry.Project, entry.Result, entry.Message)
				}
				for _, entry := range view.History {
					fmt.Fprintf(w, "%s  %s  %s %s\n", entry.FinishedAt.Local().Format(time.DateTime), entry.Kind, entry.Result, entry.Message)
				}
			})
		},
	}
}

func recoverCommand(opts *options, path, short string) *cobra.Command {
	var noWait bool
	command := &cobra.Command{
		Use:   "recover",
		Short: short,
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return opts.startJob(cmd, http.MethodPost, path, struct{}{}, noWait)
		},
	}
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	return command
}

func detachCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "detach",
		Short: "Return this installation to Tilecast Container",
		Long: `detach returns the installation to Tilecast Container. It writes the
canonical compose.yml and a .env file with every credential to
/etc/tilecast/container (readable only by root), stops the Managed services
without removing a volume, and stops the Supervisor from managing them.
Then start the Container installation with the command it prints. Until
you start it, attach undoes the detach.`,
	}
	plan := &cobra.Command{
		Use:   "plan",
		Short: "Show what returning to Tilecast Container would do",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			result, err := opts.detachPlan(cmd)
			if err != nil {
				return err
			}
			return opts.print(cmd, result, func(w io.Writer) { renderDetachPlan(w, result) })
		},
	}
	var acks []string
	var yes, noWait bool
	apply := &cobra.Command{
		Use:   "apply",
		Short: "Stop the Managed services and write the Container files",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			result, err := opts.detachPlan(cmd)
			if err != nil {
				return err
			}
			renderDetachPlan(cmd.ErrOrStderr(), result)
			if !result.Ready {
				return &exitError{code: ExitUnhealthy, err: errors.New("the installation cannot return to Tilecast Container")}
			}
			required := make([]adoption.Acknowledgement, 0, len(result.Acknowledgements))
			for _, id := range result.Acknowledgements {
				required = append(required, adoption.Acknowledgement{ID: id, Message: "Accept " + id})
			}
			accepted, err := opts.acknowledge(cmd, required, acks, yes)
			if err != nil {
				return err
			}
			if err := opts.typed(cmd, yes, "Tilecast stops until you start the Container installation. The Container files hold every credential of this installation.", "DETACH"); err != nil {
				return err
			}
			if err := opts.startJob(cmd, http.MethodPost, "/v1/detach/apply", api.DetachApplyRequest{Acknowledgements: accepted, Confirm: "DETACH"}, noWait); err != nil {
				return err
			}
			if !noWait {
				opts.progress(cmd, "Start the Container installation with:\n  %s", strings.Join(result.Commands, "\n  "))
			}
			return nil
		},
	}
	apply.Flags().StringSliceVar(&acks, "acknowledge", nil, "accept a change the plan lists (repeatable)")
	apply.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	apply.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	command.AddCommand(plan, apply, recoverCommand(opts, "/v1/detach/recover", "Finish an interrupted return to Tilecast Container"))
	return command
}

func (o *options) detachPlan(cmd *cobra.Command) (supervisor.DetachPlan, error) {
	ctx, cancel := o.context(cmd.Context())
	defer cancel()
	var plan supervisor.DetachPlan
	err := o.client().Call(ctx, http.MethodGet, "/v1/detach/plan", nil, &plan)
	return plan, err
}

func renderDetachPlan(w io.Writer, plan supervisor.DetachPlan) {
	fmt.Fprintf(w, "Installation %s returns to Tilecast Container.\n", plan.InstallationID)
	fmt.Fprintf(w, "Files: %s/compose.yml and %s/.env (credentials; root only)\n", plan.Directory, plan.Directory)
	fmt.Fprintf(w, "Server image: %s\n", plan.ServerImage)
	fmt.Fprintf(w, "Settings written: %s\n", strings.Join(plan.Variables, ", "))
	for _, note := range plan.Notes {
		fmt.Fprintf(w, "Note: %s\n", note)
	}
	for _, id := range plan.Acknowledgements {
		fmt.Fprintf(w, "Needs --acknowledge %s\n", id)
	}
	for _, blocker := range plan.Blockers {
		fmt.Fprintf(w, "Blocked: %s\n", blocker)
	}
}

func attachCommand(opts *options) *cobra.Command {
	var yes, noWait bool
	command := &cobra.Command{
		Use:   "attach",
		Short: "Return a detached installation to Tilecast Managed without change",
		Long: `attach undoes a detach. Stop the Container installation first with
docker compose down in /etc/tilecast/container; its volumes are kept. If the
Container installation ran another Tilecast release, adopt it instead.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			opts.yes = yes
			if err := opts.confirm(cmd, "The Supervisor starts the Managed services again."); err != nil {
				return err
			}
			return opts.startJob(cmd, http.MethodPost, "/v1/attach", struct{}{}, noWait)
		},
	}
	command.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	return command
}

func recoveryCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "recovery",
		Short: "Restore an installation onto this fresh Tilecast Managed host",
		Long: `recovery restores an installation onto a fresh Tilecast Managed
installation that is not set up yet: an archive file you copied to this
host, or the newest archive of an installation in the off-site repository
(connect it first with tilecast-admin backup offsite configure). The
restored installation keeps its identity, so its Players reconnect.`,
	}
	installations := &cobra.Command{
		Use:   "installations",
		Short: "List the installations the off-site repository can restore",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.longContext(cmd, 5*time.Minute)
			defer cancel()
			var found []supervisor.RecoverableInstallation
			if err := opts.client().Call(ctx, http.MethodGet, "/v1/recovery/installations", nil, &found); err != nil {
				return err
			}
			return opts.print(cmd, found, func(w io.Writer) {
				table := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
				fmt.Fprintln(table, "INSTALLATION\tADDRESS\tVERSION\tARCHIVE TIME\tSIZE")
				for _, entry := range found {
					fmt.Fprintf(table, "%s\t%s\t%s\t%s\t%d MiB\n", entry.InstallationID, entry.PublicURL, entry.ServerVersion, entry.ArchiveTime.Local().Format(time.DateTime), entry.SizeBytes>>20)
				}
				table.Flush()
			})
		},
	}
	var noWait bool
	importCommand := &cobra.Command{
		Use:   "import <file>",
		Short: "Copy an archive file from this host into the Server backup root",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			file, err := os.Open(args[0])
			if err != nil {
				return err
			}
			defer file.Close()
			info, err := file.Stat()
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() {
				return &exitError{code: ExitUsage, err: errors.New("the archive must be a regular file")}
			}
			opts.progress(cmd, "Sending %s (%d MiB)...", filepath.Base(args[0]), info.Size()>>20)
			ctx, cancel := opts.longContext(cmd, 12*time.Hour)
			var job state.Job
			err = opts.client().Upload(ctx, "/v1/recovery/archives/"+url.PathEscape(filepath.Base(args[0])), info.Size(), file, &job)
			cancel()
			if err != nil {
				return err
			}
			return opts.follow(cmd, job, noWait)
		},
	}
	importCommand.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	var archive, installation, keyFile string
	var yes bool
	restore := &cobra.Command{
		Use:   "restore",
		Short: "Replace this fresh installation with a restored one",
		Long: `restore replaces this fresh installation with a restored one. Name an
archive in the Server backup root with --archive, or an installation of the
off-site repository with --installation. For an archive, --key-file reads
the Presentation Network key (TILECAST_PRESENTATION_NETWORK_KEY of the old
installation) from a file; without it, stored Wi-Fi credentials must be
entered again. The Server refuses the restore once an account exists.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			request := supervisor.InstallationRestoreRequest{Archive: archive, InstallationID: installation}
			switch {
			case archive != "" && installation == "":
				request.Source = supervisor.RestoreFromLocal
			case installation != "" && archive == "" && keyFile == "":
				request.Source = supervisor.RestoreFromOffsite
			default:
				return &exitError{code: ExitUsage, err: errors.New("name --archive (with an optional --key-file) or --installation")}
			}
			if keyFile != "" {
				key, err := readKeyFile(keyFile)
				if err != nil {
					return err
				}
				request.PresentationNetworkKey = key
			}
			if err := opts.typed(cmd, yes, "This fresh installation is replaced by the restored one.", "RESTORE"); err != nil {
				return err
			}
			return opts.startJob(cmd, http.MethodPost, "/v1/recovery/restore", api.InstallationRestoreBody{InstallationRestoreRequest: request, Confirm: "RESTORE"}, noWait)
		},
	}
	restore.Flags().StringVar(&archive, "archive", "", "an archive in the Server backup root")
	restore.Flags().StringVar(&installation, "installation", "", "an installation of the off-site repository")
	restore.Flags().StringVar(&keyFile, "key-file", "", "a file with the Presentation Network key of the archive's installation")
	restore.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask for confirmation")
	restore.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	command.AddCommand(installations, importCommand, restore, hostStatusCommand(opts), recoverCommand(opts, "/v1/recovery/recover", "Finish an interrupted installation restore"))
	return command
}

// readKeyFile reads a key file: the bare key, or a .env line that sets
// TILECAST_PRESENTATION_NETWORK_KEY. Only that line is read.
func readKeyFile(path string) (string, error) {
	content, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(content), "\n") {
		line = strings.TrimSpace(line)
		if value, ok := strings.CutPrefix(line, "TILECAST_PRESENTATION_NETWORK_KEY="); ok {
			return strings.Trim(value, `"'`), nil
		}
		if len(line) == 64 && !strings.Contains(line, "=") {
			return line, nil
		}
	}
	return "", &exitError{code: ExitUsage, err: errors.New("the key file has no Presentation Network key")}
}
