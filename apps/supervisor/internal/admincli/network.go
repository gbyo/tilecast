package admincli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/tilecast/tilecast/apps/supervisor/internal/netinfo"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

func networkCommand(opts *options) *cobra.Command {
	command := &cobra.Command{
		Use:   "network",
		Short: "Show or recover how browsers and Players reach Tilecast",
		Long: `network shows the Studio address, the Player addresses, remote access,
discovery, and a change that waits for confirmation.

Change the network settings in Studio under Settings, System, Network.
When a change leaves Studio unreachable, these commands restore access
from the host without Studio.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error { return networkStatus(cmd, opts) },
	}
	command.AddCommand(
		&cobra.Command{
			Use: "status", Short: "Show the network configuration and its health", Args: cobra.NoArgs,
			RunE: func(cmd *cobra.Command, _ []string) error { return networkStatus(cmd, opts) },
		},
		networkInterfacesCommand(opts), networkCancelCommand(opts), networkResetCommand(opts), networkCloudflareCommand(opts),
	)
	return command
}

func networkStatus(cmd *cobra.Command, opts *options) error {
	ctx, cancel := opts.context(cmd.Context())
	defer cancel()
	view, err := opts.client().Network(ctx)
	if err != nil {
		return err
	}
	return opts.print(cmd, view, func(w io.Writer) { renderNetwork(w, view) })
}

func renderNetwork(w io.Writer, view supervisor.NetworkView) {
	mode := map[string]string{
		"none": "local network only", "managed-https": "managed HTTPS (Caddy)",
		"cloudflare-tunnel": "Cloudflare Tunnel", "external-proxy": "your reverse proxy",
	}[view.Network.Remote.Mode]
	fmt.Fprintf(w, "Studio address:     %s\n", view.StudioOrigin)
	fmt.Fprintf(w, "Remote access:      %s\n", mode)
	for _, origin := range view.PlayerOrigins {
		fmt.Fprintf(w, "Players (%s):%s%s\n", origin.Kind, strings.Repeat(" ", max(1, 7-len(origin.Kind))), origin.URL)
	}
	fmt.Fprintf(w, "Recovery address:   %s (on this host only)\n", view.RecoveryURL)
	if view.Upstream != "" {
		fmt.Fprintf(w, "Proxy upstream:     %s\n", view.Upstream)
	}
	if view.Network.Discovery.Enabled {
		detail := view.Discovery.State
		if view.Discovery.Name != "" {
			detail += " as " + view.Discovery.Name
		}
		if view.Discovery.Detail != "" {
			detail += ": " + view.Discovery.Detail
		}
		fmt.Fprintf(w, "Discovery:          %s\n", detail)
	} else {
		fmt.Fprintln(w, "Discovery:          off")
	}
	if certificate := view.Certificate; certificate != nil {
		line := certificate.State
		if !certificate.NotAfter.IsZero() {
			line += ", valid until " + certificate.NotAfter.Local().Format("2006-01-02")
		}
		if certificate.Detail != "" {
			line += ": " + certificate.Detail
		}
		fmt.Fprintf(w, "Certificate:        %s\n", line)
	}
	if view.Legacy {
		fmt.Fprintln(w, "\nThese settings come from an earlier version. Saving a network change in Studio stores them in the current format.")
	}
	if transaction := view.Transaction; transaction != nil {
		fmt.Fprintf(w, "\nA network change is %s: %s -> %s\n", transaction.Phase, transaction.PreviousOrigin, transaction.CandidateOrigin)
		if transaction.Deadline != nil {
			fmt.Fprintf(w, "Confirm it in Studio at %s before %s, or it is undone.\n", transaction.CandidateOrigin, transaction.Deadline.Local().Format(time.Kitchen))
		}
		fmt.Fprintln(w, "Undo it now with: sudo tilecast-admin network cancel")
	} else if last := view.LastResult; last != nil && last.Phase != supervisor.PhaseCommitted {
		fmt.Fprintf(w, "\nThe last network change was %s (%s): %s\n", last.Phase, last.Code, last.Message)
	}
	if cloudflare := view.Cloudflare; cloudflare != nil {
		if authorization := cloudflare.Authorization; authorization != nil {
			fmt.Fprintf(w, "\nA Cloudflare authorization waits for Studio until %s.\n", authorization.ExpiresAt.Local().Format(time.Kitchen))
		}
		if op := cloudflare.Operation; op != nil {
			fmt.Fprintf(w, "\nAutomatic Cloudflare setup of %s is %s.\n", op.Hostname, op.Phase)
			if op.Phase == supervisor.CloudflareCleanupRequired {
				fmt.Fprintln(w, "These Cloudflare resources may remain. Remove them in Studio with a new API token, or in the Cloudflare dashboard:")
				for _, resource := range op.Resources() {
					if resource.State == supervisor.ResourceCreated || resource.State == supervisor.ResourceUnknown {
						fmt.Fprintf(w, "  %s %s %s (%s)\n", resource.Kind, resource.Name, resource.ID, resource.State)
					}
				}
			}
		}
	}
}

func networkInterfacesCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use: "interfaces", Short: "List the host interfaces and addresses Tilecast can use", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			report, err := opts.client().Interfaces(ctx)
			if err != nil {
				return err
			}
			return opts.print(cmd, report, func(w io.Writer) { renderInterfaces(w, report) })
		},
	}
}

func renderInterfaces(w io.Writer, report netinfo.Report) {
	for _, iface := range report.Interfaces {
		if iface.Excluded {
			continue
		}
		state := "up"
		if !iface.Up {
			state = "down"
		}
		note := ""
		if iface.RequiresExplicit {
			note = ", VPN: choose it only on purpose"
		}
		if iface.DefaultRoute {
			note += ", default route"
		}
		fmt.Fprintf(w, "%s (%s, %s%s)\n", iface.Name, iface.Kind, state, note)
		for _, address := range iface.Addresses {
			usable := "usable"
			if !address.Usable {
				usable = "not usable: " + address.Reason
			} else if address.Dynamic {
				usable = "usable, assigned by DHCP"
			}
			fmt.Fprintf(w, "  %s/%d  %s\n", address.Address, address.Prefix, usable)
		}
	}
	if recommendation := report.Recommendation; recommendation != nil {
		fmt.Fprintf(w, "\nRecommended local address: %s on %s\n", recommendation.Address, recommendation.Interface)
	} else {
		fmt.Fprintln(w, "\nNo single local address is recommended. Choose one of the usable addresses.")
	}
}

func networkCancelCommand(opts *options) *cobra.Command {
	return &cobra.Command{
		Use:   "cancel",
		Short: "Undo a network change that waits for confirmation",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			if err := opts.client().CancelNetwork(ctx); err != nil {
				return err
			}
			opts.progress(cmd, "The change is being undone. Follow it with: tilecast-admin jobs")
			return nil
		},
	}
}

func networkResetCommand(opts *options) *cobra.Command {
	var noWait bool
	var loopbackOnly bool
	var address string
	var port int
	command := &cobra.Command{
		Use:   "reset",
		Short: "Turn off remote access and use the local network only",
		Long: `reset turns off managed HTTPS, Cloudflare Tunnel, or an external proxy, and
removes the stored tunnel token. Studio is then served on the local
address, or only on this host when there is none. A pending network
change is undone first. Player pairings, accounts, and content are kept.

Use --address to choose a local address, for example after the host
received a different address from DHCP. Run tilecast-admin network
interfaces to list them. Use --loopback-only to recover even when the
local address or hostname no longer works. Access Studio through an
SSH tunnel to the recovery port.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if loopbackOnly && (cmd.Flags().Changed("address") || cmd.Flags().Changed("port")) {
				return &exitError{code: ExitUsage, err: errors.New("--loopback-only cannot be combined with --address or --port")}
			}
			if address != "" {
				parsed, err := netip.ParseAddr(address)
				if err != nil {
					return &exitError{code: ExitUsage, err: fmt.Errorf("--address %q is not an IP address", address)}
				}
				address = parsed.String()
			}
			message := "Remote access to Studio stops. Remote Players lose their connection until remote access is set up again."
			if loopbackOnly {
				message = "All network access to Studio and Players stops. Studio remains reachable on the host recovery port."
			}
			if err := opts.confirm(cmd, message); err != nil {
				return err
			}
			// A pending change may need a full deployment rollback before
			// the reset can start. Honor an explicit request timeout, but
			// do not impose the ordinary 30-second default on that wait.
			ctx, cancel := context.WithCancel(cmd.Context())
			if cmd.Flags().Changed("timeout") {
				cancel()
				ctx, cancel = opts.context(cmd.Context())
			}
			resetPort := port
			if loopbackOnly {
				resetPort = 0 // Keep the existing recovery port.
			}
			job, err := opts.client().ResetNetwork(ctx, address, resetPort, loopbackOnly)
			cancel()
			if err != nil {
				return err
			}
			return opts.follow(cmd, job, noWait)
		},
	}
	command.Flags().StringVar(&address, "address", "", "local address to publish Tilecast on")
	command.Flags().IntVar(&port, "port", 8080, "port for --address")
	command.Flags().BoolVar(&loopbackOnly, "loopback-only", false, "disable local Player access and keep only the host recovery binding")
	command.Flags().BoolVar(&noWait, "no-wait", false, "return after the job starts")
	command.Flags().BoolVarP(&opts.yes, "yes", "y", false, "do not ask for confirmation")
	return command
}

func networkCloudflareCommand(opts *options) *cobra.Command {
	var tokenFile string
	command := &cobra.Command{
		Use:   "cloudflare",
		Short: "Authorize automatic Cloudflare setup from this host",
		Long: `cloudflare authorize reads a Cloudflare API token on this host and keeps
it in the Supervisor's memory for 30 minutes. Studio then lists your
domains and continues automatic setup without the token crossing the
local network. Use it when Studio is open over plain HTTP.

Create the token with the link that Studio shows. Paste it at the
prompt, or pass --token-file to read it from a file such as /dev/stdin.
The token is never stored on disk or printed.`,
		Args: cobra.NoArgs,
	}
	authorize := &cobra.Command{
		Use: "authorize", Short: "Verify an API token and offer it to Studio", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			token, err := readCloudflareToken(cmd, opts, tokenFile)
			if err != nil {
				return err
			}
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			authorization, err := opts.client().AuthorizeCloudflare(ctx, token)
			if err != nil {
				return err
			}
			return opts.print(cmd, authorization, func(w io.Writer) {
				usable := 0
				for _, zone := range authorization.Zones {
					if zone.Usable {
						usable++
					}
				}
				fmt.Fprintf(w, "Cloudflare accepted the %s token. It can set up %d of %d domains.\n", authorization.Kind, usable, len(authorization.Zones))
				fmt.Fprintf(w, "Continue in Studio under Settings, System, Network before %s.\n", authorization.ExpiresAt.Local().Format(time.Kitchen))
				fmt.Fprintln(w, "Discard it earlier with: sudo tilecast-admin network cloudflare forget")
			})
		},
	}
	authorize.Flags().StringVar(&tokenFile, "token-file", "", "read the API token from this file instead of a prompt")
	forget := &cobra.Command{
		Use: "forget", Short: "Discard the Cloudflare authorization in the Supervisor's memory", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := opts.context(cmd.Context())
			defer cancel()
			if err := opts.client().ForgetCloudflare(ctx); err != nil {
				return err
			}
			fmt.Fprintln(cmd.OutOrStdout(), "The Cloudflare authorization was discarded.")
			return nil
		},
	}
	command.AddCommand(authorize, forget)
	return command
}

// readCloudflareToken reads the token without echo from a terminal, or
// the first line of a file or of standard input.
func readCloudflareToken(cmd *cobra.Command, opts *options, path string) (string, error) {
	var token string
	switch {
	case path != "":
		raw, err := os.ReadFile(path)
		if err != nil {
			return "", fmt.Errorf("read the token file: %w", err)
		}
		token, _, _ = strings.Cut(string(raw), "\n")
	case opts.isTTY():
		fmt.Fprint(cmd.ErrOrStderr(), "Cloudflare API token: ")
		raw, err := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Fprintln(cmd.ErrOrStderr())
		if err != nil {
			return "", fmt.Errorf("read the token: %w", err)
		}
		token = string(raw)
	default:
		line, err := bufio.NewReader(io.LimitReader(opts.stdin, 4096)).ReadString('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return "", fmt.Errorf("read the token: %w", err)
		}
		token = line
	}
	token = strings.TrimSpace(token)
	if token == "" {
		return "", errors.New("no token was entered")
	}
	return token, nil
}
