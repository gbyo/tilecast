package main

import (
	"context"
	"path/filepath"
	"time"

	"github.com/spf13/cobra"

	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/selfupdate"
)

// selfUpdateCommand is the executor of tilecast-supervisor-update.service.
// It takes no argument: it applies the root-only request that the
// Supervisor wrote after it verified the package.
func selfUpdateCommand(options *globalOptions) *cobra.Command {
	command := &cobra.Command{
		Use:    "self-update",
		Short:  "Apply a verified Supervisor package update (run by tilecast-supervisor-update.service)",
		Hidden: true,
	}
	command.AddCommand(&cobra.Command{
		Use:   "apply",
		Short: "Install the requested package with dpkg, check the new Supervisor, and roll back on failure",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			logger := options.logger()
			client := api.NewClient(options.socket)
			executor := &selfupdate.Executor{
				Dir:       selfupdate.Dir(filepath.Join(options.stateDir, "packages")),
				StateFile: filepath.Join(options.stateDir, "supervisor.db"),
				Logger:    logger,
				Host: selfupdate.SystemHost{Health: func(ctx context.Context) (string, int, error) {
					ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
					defer cancel()
					status, err := client.Status(ctx)
					if err != nil {
						return "", 0, err
					}
					return status.Supervisor.Version, status.Supervisor.Protocol, nil
				}},
			}
			ctx, cancel := context.WithTimeout(cmd.Context(), 25*time.Minute)
			defer cancel()
			return executor.Execute(ctx)
		},
	})
	return command
}
