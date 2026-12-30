package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/backup"
	"github.com/tilecast/tilecast/apps/server/internal/campaigns"
	"github.com/tilecast/tilecast/apps/server/internal/config"
	"github.com/tilecast/tilecast/apps/server/internal/connectivity"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/contenthealth"
	"github.com/tilecast/tilecast/apps/server/internal/contentmodel"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/demo"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/discovery"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/contributions"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/github"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/pipeline"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/registry"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/trust"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/wasm"
	"github.com/tilecast/tilecast/apps/server/internal/externalplugins"
	"github.com/tilecast/tilecast/apps/server/internal/fleetops"
	"github.com/tilecast/tilecast/apps/server/internal/fonts"
	"github.com/tilecast/tilecast/apps/server/internal/httpapi"
	"github.com/tilecast/tilecast/apps/server/internal/integrations"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
	"github.com/tilecast/tilecast/apps/server/internal/managedpresentations"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/mosaic"
	"github.com/tilecast/tilecast/apps/server/internal/notify"
	"github.com/tilecast/tilecast/apps/server/internal/playbackplan"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/pluginproviders"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"
	"github.com/tilecast/tilecast/apps/server/internal/presentations"
	"github.com/tilecast/tilecast/apps/server/internal/presentnet"
	"github.com/tilecast/tilecast/apps/server/internal/previews"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
	"github.com/tilecast/tilecast/apps/server/internal/snapshots"
	"github.com/tilecast/tilecast/apps/server/internal/span"
	"github.com/tilecast/tilecast/apps/server/internal/takeovers"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
	"github.com/tilecast/tilecast/apps/server/internal/version"
)

func main() {
	if len(os.Args) > 1 {
		if cliCommands[os.Args[1]] {
			runCLI(os.Args[1], os.Args[2:])
			return
		}
		switch os.Args[1] {
		case "serve":
			// Fall through to the server below.
		case "help", "-h", "--help":
			printUsage()
			return
		default:
			fmt.Fprintf(os.Stderr, "unknown command %q\n\n", os.Args[1])
			printUsage()
			os.Exit(2)
		}
	}
	serve()
}

func serve() {
	cfg, err := config.Load()
	if err != nil {
		fail("configuration is invalid", err)
	}

	logger := newLogger(cfg.LogLevel)
	ctx := context.Background()

	if err := database.Migrate(ctx, cfg.DatabaseURL); err != nil {
		fail("database migration failed", err)
	}

	db, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		fail("database connection failed", err)
	}
	defer db.Close()
	releaseDefinitions, err := contentdefs.Load()
	if err != nil {
		fail("content definition validation failed", err)
	}
	// The effective catalog starts as the release catalog. Installed
	// package contributions join it once the contributions service
	// rebuilds from retained bytes below.
	contentDefinitions := contentdefs.NewProvider(releaseDefinitions)
	if err = media.ValidateContentAdapters(contentDefinitions.Snapshot()); err != nil {
		fail("content adapter validation failed", err)
	}

	authService := auth.NewService(db, cfg.SessionTTL)
	if cfg.SetupCodeFile != "" {
		setupCode, err := auth.LoadSetupCode(cfg.SetupCodeFile)
		if err != nil {
			fail("setup code configuration failed", err)
		}
		authService.RequireSetupCode(setupCode)
	}
	webAuthnConfig, passkeyUnavailable := auth.ResolveWebAuthnConfig("Tilecast", cfg.PublicURL, cfg.WebAuthn.RPID, cfg.WebAuthn.Origins)
	if err = authService.ConfigurePasskeys(webAuthnConfig, passkeyUnavailable); err != nil {
		fail("passkey configuration failed", err)
	}
	if passkeyUnavailable != "" {
		logger.Info("passkeys are disabled", "reason", passkeyUnavailable)
	}
	presence := devices.NewPresenceHub()
	deviceService := devices.NewService(db, presence, cfg.PublicURL)
	mediaStorage, err := media.NewLocalStorage(cfg.Media.Root)
	if err != nil {
		fail("media storage initialization failed", err)
	}
	if err := media.ValidateExecutable(cfg.Media.FFmpegPath); err != nil {
		fail("FFmpeg validation failed", err)
	}
	if err := media.ValidateExecutable(cfg.Media.FFprobePath); err != nil {
		fail("FFprobe validation failed", err)
	}
	mediaService := media.NewService(db, mediaStorage, media.Config{
		MaxUploadBytes: cfg.Media.MaxUploadBytes, ReservedFreeBytes: cfg.Media.ReservedFreeBytes,
		FFmpegPath: cfg.Media.FFmpegPath, FFprobePath: cfg.Media.FFprobePath,
		Profile: media.CompatibilityProfile{MaxWidth: cfg.Media.VideoMaxWidth, MaxHeight: cfg.Media.VideoMaxHeight, MaxFrameRate: cfg.Media.VideoMaxFrameRate},
		Workers: cfg.Media.Workers, KeepOriginals: cfg.Media.KeepOriginals,
		Website:           media.WebsitePolicy{AllowPrivateHTTP: cfg.Website.AllowPrivateHTTP, DefaultTimeoutSeconds: cfg.Website.DefaultTimeoutSeconds, MaxTimeoutSeconds: cfg.Website.MaxTimeoutSeconds, MinRefreshSeconds: cfg.Website.MinRefreshSeconds, MaxAllowedHosts: cfg.Website.MaxAllowedHosts, MaxWebsites: cfg.Website.MaxWebsites},
		SourceFetch:       media.SourceFetchPolicy{AllowPrivateNetworks: cfg.Sources.AllowPrivateNetworks, Timeout: time.Duration(cfg.Sources.TimeoutSeconds) * time.Second, MaximumBytes: cfg.Sources.MaximumResponseBytes, MaximumRedirects: cfg.Sources.MaximumRedirects, MinimumRefresh: time.Duration(cfg.Sources.MinimumRefreshSeconds) * time.Second, MaximumRefresh: time.Duration(cfg.Sources.MaximumRefreshSeconds) * time.Second},
		AirQualityBaseURL: cfg.Sources.AirQualityBaseURL,
	})
	fontService := fonts.NewService(db, mediaStorage, fonts.NewCatalog(!cfg.FontCatalogEnabled))
	playlistService := playlists.NewService(db, deviceService)
	spanService := span.NewService(db, mediaStorage, span.Config{FFmpegPath: cfg.Media.FFmpegPath, FFprobePath: cfg.Media.FFprobePath}, deviceService)
	playlistService.SetSpanProjector(spanService)
	presentationService := presentations.NewService(db, deviceService)
	presentationService.SetPresentationReadiness(playlistService)
	playlistService.SetPresentationOverrides(presentationService)
	backupGuard := backup.NewGuard()
	if cfg.MaintenanceMode != "" {
		backupGuard.SetMaintenance(cfg.MaintenanceMode)
		logger.Warn("maintenance fence is active; administrator changes, pairing, and background work are paused until the host operation commits", "mode", cfg.MaintenanceMode)
	}
	takeoverService := takeovers.NewService(db, playlistService, deviceService, time.Duration(cfg.Operations.MaxTakeoverDurationHours)*time.Hour)
	managedPresentationService := managedpresentations.NewService(db)
	// Plugin secrets use envelope encryption under the KEKs in
	// TILECAST_SECRETS_KEY_FILE. A missing file is created at first start;
	// a file that exists but cannot be used stops startup, because replacing
	// it would make every stored secret unreadable.
	secretRing, secretRingCreated, secretRingErr := pluginsecrets.LoadOrCreate(cfg.SecretsKeyFile)
	if secretRingErr != nil {
		fail("load "+pluginsecrets.KeyFileEnvironmentVariable, secretRingErr)
	}
	if secretRingCreated {
		logger.Warn("created a new plugin secrets key file; export it with tilecast-server secrets export-kek and store it apart from backups", "path", cfg.SecretsKeyFile)
	}
	pluginSecrets := pluginsecrets.NewStore(db, secretRing, logger)
	pluginService := plugins.NewService(db, deviceService, plugins.WithSecrets(pluginSecrets), plugins.WithLogger(logger), plugins.WithTakeovers(takeoverService), plugins.WithManagedPresentations(managedPresentationService), plugins.WithBackgroundJobsAllowed(backupGuard.BackgroundJobsAllowed), plugins.WithPublicURL(cfg.PublicURL), plugins.WithScreens(deviceService), plugins.WithDataSourceInvalidator(playlistService), plugins.WithAttachments(mediaService))
	// Plugin capabilities resolve through roles from the stored
	// definitions, so they are current before the first request.
	if err := pluginService.SyncCapabilities(ctx); err != nil {
		fail("plugin capabilities failed to load", err)
	}
	// The marketplace joins cached catalog listings into the plugin
	// store. The server knows the official catalog address itself, so the
	// marketplace is always on and needs no operator configuration.
	marketplaceCatalog := catalog.NewService(db)
	pluginService.SetMarketplaceSource(func(ctx context.Context) (plugins.MarketplaceSnapshot, error) {
		cached, err := marketplaceCatalog.Cached(ctx)
		if err != nil {
			return plugins.MarketplaceSnapshot{}, err
		}
		return plugins.MarketplaceSnapshotFrom(cached, time.Now()), nil
	})
	// Extension packages install through the installer and pipeline
	// services. Release identities are reserved so a package can never
	// shadow bundled behavior, and unsigned packages stay disabled on release
	// builds even when the development flag is set. Reservation
	// checks the release catalog only: the effective catalog also holds
	// installed packages' own contributions, which an update, rollback,
	// or reinstall of the same package must not collide with.
	reservedIdentities := releaseReservedIdentities(releaseDefinitions)
	allowUnsigned := cfg.Packages.AllowUnsigned
	if allowUnsigned && version.IsRelease() {
		logger.Warn("unsigned extension packages are disabled on release builds", "flag", "TILECAST_ALLOW_UNSIGNED_EXTENSIONS")
		allowUnsigned = false
	}
	installerOptions := []installer.Option{installer.WithReserved(reservedIdentities), installer.WithFeeds(pluginService), installer.WithAdoptionTargets(playlistService)}
	if allowUnsigned {
		installerOptions = append(installerOptions, installer.WithUnsignedDevelopmentAllowed())
	}
	installService := installer.NewService(db, version.Display(), installerOptions...)
	gitHubClient, err := github.NewClient("", cfg.Updates.GitHubToken)
	if err != nil {
		fail("github client configuration failed", err)
	}
	pipelineOptions := []pipeline.Option{
		pipeline.WithGitHub(gitHubClient),
		pipeline.WithRegistry(registry.NewRepository()),
		pipeline.WithAttestations(trust.NewAttestationVerifier()),
		pipeline.WithCatalog(marketplaceCatalog),
	}
	if allowUnsigned {
		pipelineOptions = append(pipelineOptions, pipeline.WithAllowUnsigned())
	}
	pipelineService := pipeline.NewService(db, installService, cfg.Packages.Root, version.Display(), pipelineOptions...)
	marketplaceCatalog.SetReleaseSource(pipelineService, version.Display(), logger)
	wasmStore := wasm.NewPostgresKV(db)
	wasmService, err := wasm.NewService(ctx, installService, pipelineService.ContentDir, wasmStore, logger,
		wasm.WithVerifiedModuleReader(func(ctx context.Context, ref, digest, module string) ([]byte, error) {
			return pipelineService.PluginFile(ctx, ref, digest, ".", module, wasm.MaxModuleBytes)
		}))
	if err != nil {
		fail("wasm execution host failed", err)
	}
	defer wasmService.Close(ctx) //nolint:errcheck
	pipelineService.SetWASM(wasmService, wasmStore)
	defer pipelineService.Close()
	contributionService := contributions.NewService(db, installService, releaseDefinitions, contentDefinitions,
		pipelineService.ContentDir, media.RegisteredDataSourceAdapter, media.ValidateContentAdapters,
		contributions.WithLogger(logger),
		contributions.WithVerifiedPluginFiles(pipelineService.PluginFile),
		contributions.WithLocalContentDir(pipelineService.LocalContentDir))
	pipelineService.SetContributions(contributionService)
	externalPluginService := externalplugins.NewService(db, contributionService, deviceService)
	playlistService.SetExternalPluginProjector(externalPluginService)
	// Startup composes from retained bytes only. A package whose bytes are
	// missing is skipped with a warning instead of pulling from the
	// registry, so an unreachable network cannot block the server from
	// starting. Later pipeline resyncs may still pull.
	if err := contributionService.RebuildLocal(ctx); err != nil {
		if contributions.SkipsOnly(err) {
			logger.Warn("some package contributions did not join the catalog", "error", err)
		} else {
			fail("package contributions rebuild failed", err)
		}
	}
	pluginService.SetCustomSource(func(ctx context.Context) ([]plugins.CustomSnapshot, error) {
		sources, err := pipelineService.ListCustomSources(ctx)
		if err != nil {
			return nil, err
		}
		out := make([]plugins.CustomSnapshot, 0, len(sources))
		for _, source := range sources {
			out = append(out, plugins.CustomSnapshot{
				PackageID:     source.PackageID,
				Manifest:      source.Manifest,
				RepositoryURL: source.RepositoryURL,
				Digest:        source.ResolvedDigest,
			})
		}
		return out, nil
	})
	// Data Source providers are discovered generically: every hosted plugin
	// implementing plugin.DataSourceProvider contributes, and core never
	// names a plugin to find them.
	providers, err := pluginService.DataSourceProviders()
	if err != nil {
		fail("data source provider discovery failed", err)
	}
	if err := mediaService.SetDataSourceProviders(providers...); err != nil {
		fail("data source provider registration failed", err)
	}
	pluginService.SetManifestInvalidator(playlistService)
	playlistService.SetPluginProjector(pluginService)
	// Plugin-owned Widget creation locks the owning plugin's installation
	// row in the creation transaction so removal cannot race it. The gate
	// is injected so media never imports plugin implementation details.
	mediaService.SetPluginSourceGate(pluginService)
	// Package-owned content creation takes the same share lock on the package
	// installation row, so Remove, update, and rollback serialize with it.
	mediaService.SetPackageSourceGate(installService)
	mediaService.SetContentDefinitions(contentDefinitions)
	playlistService.SetContentDefinitions(contentDefinitions)
	playlistService.SetPackagePayloads(contributionService)
	pluginService.SetContentDefinitions(contentDefinitions)
	managedPresentationService.SetContentDefinitions(contentDefinitions)
	if err := pluginService.MaterializeInstalledFeeds(ctx); err != nil {
		fail("plugin feeds failed to materialize", err)
	}
	layoutService := layouts.NewService(db)
	layoutService.SetContentDefinitions(contentDefinitions)
	layoutService.SetNotifier(deviceService)
	layoutService.SetManifestInvalidator(playlistService)
	mediaService.SetAssetInvalidator(playlistService)
	playlistService.SetSourceProjector(mediaService)
	scheduleLimits := scheduling.Limits{MaxSchedules: cfg.Scheduling.MaxSchedules, MaxTargetsPerSchedule: cfg.Scheduling.MaxTargetsPerSchedule, MaxGroupsPerScreen: cfg.Scheduling.MaxGroupsPerScreen, PrefetchDays: cfg.Scheduling.PrefetchDays, ActivationGraceSeconds: cfg.Scheduling.ActivationGraceSeconds, ClockSkewWarningSeconds: cfg.Scheduling.ClockSkewWarningSeconds}
	schedulingService := scheduling.NewService(db, deviceService, scheduleLimits)
	schedulingService.SetPresentationReadiness(playlistService)
	playlistService.SetScheduling(schedulingService)
	settingsService := settings.NewService(db, deviceService, settings.HardLimits{MaxUploadBytes: cfg.Media.MaxUploadBytes, MaxTakeoverMinutes: cfg.Operations.MaxTakeoverDurationHours * 60, MaxWebsiteTimeout: cfg.Website.MaxTimeoutSeconds, MaxPrefetchDays: cfg.Scheduling.PrefetchDays, PrivateHTTPAllowed: cfg.Website.AllowPrivateHTTP})
	schedulingService.SetOrganizationSettingsProvider(settingsService)
	// One service registry for packages (tilecast.call_v1) and bundled
	// Plugin Manifest API 3 plugins (the SDK's typed Go client).
	serviceDispatcher := services.NewDispatcher(services.Dependencies{
		DB: db, Devices: deviceService, Playlists: playlistService,
		Layouts: layoutService, Media: mediaService, Scheduling: schedulingService,
		Takeovers: takeoverService, Managed: managedPresentationService,
		Settings: settingsService, Shared: pluginService.Shared(),
		ExternalPlugins: externalPluginService, Plugins: pluginService, PackageKV: wasmStore,
		Limits: services.Limits{MaxTakeoverTargets: cfg.Operations.MaxTakeoverTargets, MaxPendingCommands: cfg.Operations.MaxPendingCommands, DefaultCommandExpiryMinutes: cfg.Operations.DefaultCommandExpiryMinutes},
	})
	wasmService.SetServiceCaller(serviceDispatcher)
	pluginService.SetServiceCaller(serviceDispatcher)
	// Presentation Networks seal Wi-Fi credentials with an environment-backed
	// key. A missing key must not stop the server: signage, AirPlay without a
	// Presentation Network, and every other feature keep working, and Studio
	// reports a specific operator-facing limitation for the one capability that
	// cannot function. A key that is present but malformed *is* fatal, because
	// ignoring it would leave an operator believing credentials were protected.
	presentationNetworkCipher, cipherErr := presentnet.LoadCipher(cfg.PresentationNetworkKey)
	if cipherErr != nil {
		fail("load "+presentnet.KeyEnvironmentVariable, cipherErr)
	}
	presentationNetworkService := presentnet.NewService(db, presentationNetworkCipher)
	presentationNetworkService.SetConfigBumper(settingsService)
	if !presentationNetworkService.CredentialsAvailable() {
		logger.Info("Presentation Network credentials are unavailable",
			"reason", presentnet.KeyEnvironmentVariable+" is not set")
	}
	campaignService := campaigns.NewService(db, deviceService)
	campaignService.SetPresentationChecker(playlistService)
	campaignService.SetScheduler(schedulingService)
	campaignService.SetSchedulingLimits(scheduleLimits)
	updateService, updateErr := updates.NewService(db, updates.NewGitHubProvider(cfg.Updates.GitHubToken), updates.Config{Root: cfg.Updates.Root, TrustedPublicKey: cfg.Updates.TrustedPublicKey, MLDSAPolicy: cfg.Updates.MLDSAPolicy, MaxAPKBytes: cfg.Updates.MaxAPKBytes, GitHubClientID: cfg.Updates.GitHubClientID, GitHubTokenConfigured: strings.TrimSpace(cfg.Updates.GitHubToken) != ""})
	if updateErr != nil {
		fail("initialize player update service", updateErr)
	}
	backupService, err := backup.NewService(db, cfg.Backup.Root, backupGuard)
	if err != nil {
		fail("initialize backup service", err)
	}
	backupWorker := backup.NewWorker(backupService, backup.WorkerConfig{
		DatabaseURL:       cfg.DatabaseURL,
		MediaRoot:         cfg.Media.Root,
		UpdatesRoot:       cfg.Updates.Root,
		ReservedFreeBytes: cfg.Backup.ReservedFreeBytes,
		Limits:            backup.Limits{MaxFiles: cfg.Backup.MaxArchiveFiles, MaxExpandedBytes: cfg.Backup.MaxArchiveBytes},
		Build:             version.CurrentBuild(),
		SecretKEKIDs:      pluginSecrets.AvailableKEKIDs,
		AfterRestore:      pluginSecrets.ResetCache,
	}, logger)
	backupWorker.Start(ctx)
	defer backupWorker.Stop()
	// A session-level advisory lock marks a live server so the CLI can
	// refuse to restore while the server is running.
	serverLockConn, lockErr := pgx.Connect(ctx, cfg.DatabaseURL)
	if lockErr != nil {
		fail("acquire server lock connection", lockErr)
	}
	defer serverLockConn.Close(context.Background())
	var lockAcquired bool
	if err := serverLockConn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, backup.ServerAdvisoryLockID).Scan(&lockAcquired); err != nil {
		fail("acquire server advisory lock", err)
	}
	if !lockAcquired {
		logger.Warn("another Tilecast server appears to hold the database lock; backup CLI safety checks may misbehave")
	}
	_, _ = db.Exec(ctx, `INSERT INTO media_jobs(id,kind,status,run_after) VALUES(gen_random_uuid(),'clean_expired_uploads','queued',now())`)
	mediaWorkers := media.NewWorkerPool(mediaService, logger)
	mediaWorkers.SetExtraProcessor(spanService.ProcessJob)
	mediaWorkers.SetGate(backupGuard.BackgroundJobsAllowed)
	mediaWorkers.Start(ctx)
	defer mediaWorkers.Stop()
	sourceWorker := media.NewDataSourceRefreshWorker(mediaService, logger)
	sourceWorker.SetGate(backupGuard.BackgroundJobsAllowed)
	sourceWorker.Start(ctx)
	defer sourceWorker.Stop()
	notifyConfig := notify.DefaultConfig()
	notifyConfig.SMTPHost = cfg.Notifications.SMTPHost
	notifyConfig.SMTPPort = cfg.Notifications.SMTPPort
	notifyConfig.SMTPUsername = cfg.Notifications.SMTPUsername
	notifyConfig.SMTPPassword = cfg.Notifications.SMTPPassword
	notifyConfig.SMTPTLS = cfg.Notifications.SMTPTLS
	notifyConfig.SMTPAllowInsecure = cfg.Notifications.SMTPAllowInsecure
	notifyConfig.SMTPAllowPlaintextAuth = cfg.Notifications.SMTPAllowPlaintextAuth
	notifyConfig.PublicURL = cfg.PublicURL
	notifyService := notify.NewService(db, settingsService, notifyConfig,
		notify.NewSMTPSender(notifyConfig), notify.NewWebhookSender(notifyConfig), logger)
	if !notifyConfig.EmailConfigured() {
		logger.Info("notification email is unavailable", "reason", "TILECAST_SMTP_HOST is not set")
	}
	contentHealthService := contenthealth.NewService(db, settingsService)
	contentHealthService.SetContentDefinitions(contentDefinitions)
	fleetService := fleetops.NewService(db, playlistService, deviceService, logger)
	integrationService := integrations.NewService(db)
	approvalService := approvals.NewService(db, settingsService)
	approvalService.SetProvider(approvals.TypePlaylist, playlistService)
	approvalService.SetProvider(approvals.TypeLayout, layoutService)
	approvalService.SetProvider(approvals.TypeCampaign, campaignService)
	// Install both publication gates before processing submissions due
	// during downtime.
	playlistService.SetApprovalGate(approvalService)
	layoutService.SetApprovalGate(approvalService.GateTx)
	presentationService.SetWidgetReviewGate(approvalService)
	if err := approvalService.ReconcileScheduled(ctx); err != nil {
		logger.Error("scheduled publication startup reconciliation failed", "error", err)
	}
	// Low-level Layout callers cannot publish around the editorial policy. The
	// HTTP publication path goes through approvals.Service and records the
	// immutable submission/publication history.
	layoutService.SetPublicationGuard(func(ctx context.Context, _ uuid.UUID, _ uuid.UUID, _ int64) error {
		if approvalService.Policy(ctx) != approvals.PolicyOff {
			return approvals.ErrReviewRequired
		}
		return nil
	})
	// The snapshot service drives scheduled captures through the same live
	// preview lease Studio uses, so there is one capture path.
	snapshotService := snapshots.NewService(db, settingsService, previews.NewService(db, deviceService), logger)
	snapshotWorker := snapshots.NewWorker(snapshotService, logger)
	snapshotWorker.SetGate(backupGuard.BackgroundJobsAllowed)
	snapshotWorker.Start(ctx)
	defer snapshotWorker.Stop()
	// The assignment path gets the transactional gate, which holds the content
	// locked against a concurrent edit until the assignment commits. The bulk
	// preview gets the advisory one: it reports what would happen and writes
	// nothing, and the apply that follows goes through the assignment path.
	fleetService.SetApprovalGate(approvalService.Gate)
	fleetService.SetScopeAuthorizer(authz.New(db))
	// Core events (docs/plugin-events.md): each domain service emits in the
	// transaction of its change, and the plugin service queues a delivery
	// for each subscriber.
	deviceService.SetEvents(pluginService)
	takeoverService.SetEvents(pluginService)
	schedulingService.SetEvents(pluginService)
	contentHealthService.SetEvents(pluginService)
	// Provider slots (docs/plugin-providers.md): plugin notification
	// channels are a sender of the notification outbox, and plugin Content
	// Health checks run in the content sweep, each through a narrow
	// interface of the core feature.
	notifyService.SetChannelProvider(pluginproviders.Channels{Plugins: pluginService})
	contentHealthService.SetPluginChecks(pluginproviders.Checks{Plugins: pluginService},
		contentmodel.NewBuilder(db, playlistService, layoutService, mediaService), logger)
	notifyWorker := notify.NewWorker(notifyService, logger)
	// Sweeps run before the outbox scan, so an outage they record in this
	// pass is notified in the same pass.
	notifyWorker.AddSweeper(connectivity.NewSweeper(db, pluginService))
	notifyWorker.AddSweeper(takeoverService)
	notifyWorker.AddSweeper(contentHealthService)
	notifyWorker.SetGate(backupGuard.BackgroundJobsAllowed)
	// Plugin checks run on their own schedule: the notification worker waits
	// for its sweepers, and a check must never delay an alert.
	pluginCheckWorker := contenthealth.NewPluginCheckWorker(contentHealthService, logger)
	pluginCheckWorker.SetGate(backupGuard.BackgroundJobsAllowed)
	pluginCheckWorker.Start(ctx)
	defer pluginCheckWorker.Stop()
	notifyWorker.Start(ctx)
	defer notifyWorker.Stop()
	// Mosaic is the opt-in project usage and reliability reporting. It sends
	// nothing until an administrator confirms a choice, never on development
	// or demo builds, and never when TILECAST_MOSAIC_DISABLED is set. Its
	// failures stay inside its own worker.
	mosaicService := mosaic.NewService(db, mosaic.Config{
		Disabled: cfg.Mosaic.Disabled, Endpoint: cfg.Mosaic.Endpoint,
		Release: version.IsRelease(), Demo: cfg.DemoMode(),
		Version: version.Version, Channel: version.Channel, Started: time.Now(),
		Settings: settingsService.OrganizationValues,
		Listed: func(ctx context.Context, packageID string) bool {
			_, _, err := marketplaceCatalog.ListingFor(ctx, packageID)
			return err == nil
		},
	}, logger)
	mosaicService.SetGate(backupGuard.BackgroundJobsAllowed)
	mosaicService.Start(ctx)
	defer mosaicService.Stop()
	workerCtx, stopWorkers := context.WithCancel(ctx)
	workersDone := make(chan struct{})
	go func() { defer close(workersDone); pluginService.RunWorkers(workerCtx) }()
	maintenanceDone := make(chan struct{})
	go func() { defer close(maintenanceDone); pluginService.RunMaintenance(workerCtx) }()
	secretsDone := make(chan struct{})
	go func() {
		defer close(secretsDone)
		pluginSecrets.RunMigrationWorker(workerCtx, func() <-chan struct{} {
			done := make(chan struct{})
			time.AfterFunc(10*time.Minute, func() { close(done) })
			return done
		})
	}()
	defer func() { stopWorkers(); <-workersDone; <-maintenanceDone; <-secretsDone }()
	if cfg.MDNSEnabled {
		identity, identityErr := deviceService.Identity(ctx)
		if identityErr != nil {
			fail("read server identity for discovery", identityErr)
		}
		if identity.InstallationID == "" {
			logger.Info("mDNS discovery will begin after initial setup and a server restart")
		} else {
			discoveryServer, discoveryErr := discovery.Advertise(identity, cfg.PublicURL)
			if discoveryErr != nil {
				logger.Warn("mDNS discovery is unavailable", "error", discoveryErr)
			} else {
				defer discoveryServer.Shutdown()
				logger.Info("advertising Tilecast on the local network", "service", "_tilecast._tcp.local")
			}
		}
	}
	var demoRuntime *demo.Runtime
	if cfg.DemoMode() {
		demoRuntime = startDemo(ctx, cfg, logger, demo.Services{
			DB: db, Auth: authService, Devices: deviceService, Presence: presence, Media: mediaService,
			Playlists: playlistService, Layouts: layoutService, Scheduling: schedulingService, Approvals: approvalService,
			Plugins: pluginService, Campaigns: campaignService, Settings: settingsService, Fonts: fontService,
			Planner: playbackplan.NewSnapshotCurrent(db, playlistService, schedulingService, presentationService),
		})
		defer demoRuntime.Stop()
	}
	// A Managed deployment names the Supervisor socket. The link never
	// decides whether the installation is Managed; the configuration does.
	var managedLink *managed.Link
	if cfg.Supervisor.Managed() {
		managedLink = managed.NewLink(cfg.Supervisor.Socket, cfg.Supervisor.Token, version.Display(), logger)
		go managedLink.Run(ctx)
		link := managedLink
		backupWorker.SetAfterScheduled(func(fileName string) {
			copyCtx, cancel := context.WithTimeout(ctx, time.Minute)
			defer cancel()
			if err := link.ReplicateScheduled(copyCtx, fileName); err != nil {
				logger.Warn("copy the scheduled backup off-site", "error", err)
			}
		})
	}
	handler := httpapi.New(httpapi.Dependencies{
		Auth:                 authService,
		PublicURL:            cfg.PublicURL,
		TrustedProxies:       cfg.TrustedProxies,
		TrustedProxyService:  cfg.TrustedProxyService,
		LocalPlayerURL:       cfg.LocalPlayerURL,
		WebAuthn:             cfg.WebAuthn,
		Devices:              deviceService,
		Media:                mediaService,
		Fonts:                fontService,
		Playlists:            playlistService,
		Campaigns:            campaignService,
		Presentations:        presentationService,
		Plugins:              pluginService,
		Marketplace:          marketplaceCatalog,
		Installer:            installService,
		Packages:             pipelineService,
		WASM:                 wasmService,
		Layouts:              layoutService,
		Scheduling:           schedulingService,
		Settings:             settingsService,
		Updates:              updateService,
		Takeovers:            takeoverService,
		Notifications:        notifyService,
		ContentHealth:        contentHealthService,
		Fleet:                fleetService,
		Integrations:         integrationService,
		Approvals:            approvalService,
		Snapshots:            snapshotService,
		Mosaic:               mosaicService,
		Span:                 spanService,
		PresentationNetworks: presentationNetworkService,
		DB:                   db,
		Logger:               logger,
		CookieName:           cfg.CookieName,
		SecureCookies:        cfg.CookieSecure,
		ReleasePublishToken:  cfg.Updates.PublishToken,
		Backups:              backupService,
		PluginSecrets:        pluginSecrets,
		BackupWorker:         backupWorker,
		BackupLimits:         backup.Limits{MaxFiles: cfg.Backup.MaxArchiveFiles, MaxExpandedBytes: cfg.Backup.MaxArchiveBytes},
		Operations: httpapi.OperationsConfig{
			MaxTakeoverDurationHours:    cfg.Operations.MaxTakeoverDurationHours,
			MaxTakeoverTargets:          cfg.Operations.MaxTakeoverTargets,
			MaxPendingCommands:          cfg.Operations.MaxPendingCommands,
			DefaultCommandExpiryMinutes: cfg.Operations.DefaultCommandExpiryMinutes,
			MaxIdentifySeconds:          cfg.Operations.MaxIdentifySeconds,
			CommandRetentionDays:        cfg.Operations.CommandRetentionDays,
		},
		Demo:       demoRuntime,
		Managed:    managedLink,
		Deployment: cfg.Inventory,
		StorageRoots: httpapi.StorageRoots{
			Media: cfg.Media.Root, Backups: cfg.Backup.Root, Updates: cfg.Updates.Root, Packages: cfg.Packages.Root,
			MediaReservedBytes: int64(cfg.Media.ReservedFreeBytes), BackupReservedBytes: cfg.Backup.ReservedFreeBytes,
		},
	})

	server := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       0,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	shutdownCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// External package background jobs run on their declared intervals;
	// the first overdue pass runs at startup so a restart loses no jobs.
	// The candidate is restarted without the fence after committing. Until
	// then, do not claim or run external package jobs.
	if cfg.MaintenanceMode == "" {
		go wasm.NewScheduler(db, wasmService.InvokeJob, time.Minute, logger).Run(shutdownCtx)
		go wasm.NewRealtimeScheduler(db, wasmService.InvokeJob, logger).Run(shutdownCtx)
	}
	// Refresh the marketplace in the background, so a fresh boot picks up
	// the current catalog without delaying traffic; the bundled snapshot
	// serves until the refresh lands. A refresh also verifies new plugin
	// releases, so it runs apart from the maintenance loop below. An
	// operator's manual refresh stays available for fetching now.
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			if backupGuard.BackgroundJobsAllowed() {
				if err := marketplaceCatalog.RefreshIfStale(shutdownCtx); err != nil {
					logger.Error("marketplace catalog refresh failed", "error", err)
				}
			}
			select {
			case <-shutdownCtx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		// AirPlay has a player-local deadline as a second line of defense, but
		// the server also expires sessions when a player is offline so the
		// transient identity and commands do not remain active in Studio/DB.
		if backupGuard.BackgroundJobsAllowed() {
			deviceService.ExpireAirplaySessions(shutdownCtx)
		}
		// A group interrupted mid-preparation by a restart is resolved from
		// durable state, not from a goroutine that no longer exists. Expiry runs
		// first so an already-expired session is never resumed.
		if backupGuard.BackgroundJobsAllowed() {
			handler.ReconcileAirplaySessions(shutdownCtx)
		}
		for {
			select {
			case <-shutdownCtx.Done():
				return
			case <-ticker.C:
				if !backupGuard.BackgroundJobsAllowed() {
					continue
				}
				if err := approvalService.ReconcileScheduled(shutdownCtx); err != nil {
					logger.Error("scheduled publication reconciliation failed", "error", err)
				}
				deviceService.ExpireAirplaySessions(shutdownCtx)
				handler.ReconcileAirplaySessions(shutdownCtx)
				if err := authService.PurgeExpiredSessions(shutdownCtx); err != nil {
					logger.Error("session purge failed", "error", err)
				}
				if err := authService.PurgeExpiredChallenges(shutdownCtx); err != nil {
					logger.Error("challenge purge failed", "error", err)
				}
				updateService.Cleanup(shutdownCtx, cfg.Updates.RetentionDays)
				_, _ = db.Exec(shutdownCtx, `UPDATE player_commands SET state='expired',completed_at=now(),updated_at=now() WHERE state IN ('pending','delivered','acknowledged','running') AND expires_at<=now()`)
				_, _ = db.Exec(shutdownCtx, `DELETE FROM player_commands WHERE completed_at<now()-make_interval(days=>COALESCE((SELECT (settings->>'retention.command_history_days')::int FROM organization_runtime_settings),$1))`, cfg.Operations.CommandRetentionDays)
				_, _ = db.Exec(shutdownCtx, `DELETE FROM audit_logs WHERE created_at<now()-make_interval(days=>COALESCE((SELECT (settings->>'retention.audit_days')::int FROM organization_runtime_settings),365))`)
				// One transition ends a Takeover: it also emits takeover.ended@1.
				if _, err := takeoverService.ExpireDue(shutdownCtx, time.Now().UTC()); err != nil {
					logger.Error("takeover expiry failed", "error", err)
				}
			}
		}
	}()

	go func() {
		logger.Info("Tilecast server listening", "address", cfg.HTTPAddr, "environment", cfg.Environment)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fail("server stopped unexpectedly", err)
		}
	}()

	<-shutdownCtx.Done()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		logger.Error("graceful shutdown failed", "error", err)
	}
}

// startDemo seeds the disposable demo installation before the server accepts
// traffic. Demo Mode is logged loudly because it signs every visitor in as the
// Owner.
func startDemo(ctx context.Context, cfg config.Config, logger *slog.Logger, services demo.Services) *demo.Runtime {
	logger.Warn("DEMO MODE IS ENABLED: every visitor is signed in as the Owner and the database is disposable sample data",
		"scenario", cfg.Demo.Scenario, "reset_on_start", cfg.Demo.ResetOnStart, "public_url", cfg.PublicURL)
	baseURL, err := demo.LoopbackURL(cfg.HTTPAddr)
	if err != nil {
		fail("configure Demo Mode", err)
	}
	runtime, err := demo.NewRuntime(services, demo.Options{
		Scenario: cfg.Demo.Scenario, ResetOnStart: cfg.Demo.ResetOnStart, Players: cfg.Demo.Players, BaseURL: baseURL,
	}, logger)
	if err != nil {
		fail("configure Demo Mode", err)
	}
	if err = runtime.Start(ctx); err != nil {
		fail("seed Demo Mode", err)
	}
	return runtime
}

func newLogger(level string) *slog.Logger {
	var parsed slog.Level
	if err := parsed.UnmarshalText([]byte(level)); err != nil {
		parsed = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: parsed}))
}

func fail(message string, err error) {
	slog.Error(message, "error", err)
	os.Exit(1)
}

// releaseReservedIdentities reports identities a package may never claim.
// It reads the release catalog only: the effective catalog also holds the
// installed packages' own contributions, so checking it would reject an
// update, rollback, or reinstall of a package against itself.
func releaseReservedIdentities(release *contentdefs.Catalog) func(kind, id string) (string, bool) {
	return func(kind, id string) (string, bool) {
		switch kind {
		case "plugin":
			if def, ok := plugins.Lookup(id); ok {
				return "release plugin " + def.ID, true
			}
		case "widget":
			if _, ok := release.Widget(id); ok {
				return "release widget " + id, true
			}
		case "dataSource":
			if _, ok := release.DataSource(id); ok {
				return "release data source " + id, true
			}
			if owner, ok := plugins.BundledFeedOwner(id); ok {
				return "release plugin " + owner, true
			}
		}
		return "", false
	}
}
