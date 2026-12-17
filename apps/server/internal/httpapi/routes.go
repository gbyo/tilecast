package httpapi

import (
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/integrations"
	"github.com/tilecast/tilecast/apps/server/internal/web"
)

// Every management route names the capability it needs with
// requireCapability, next to the credential scope it needs with requireScope.
// The capability is the role's authority; the scope is a bearer grant's
// ceiling. Routes without a capability are the account's own surfaces
// (preferences, security, its own access) that every signed-in account has.

func (s *server) routes() chi.Router {
	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.Recoverer)
	r.Use(transferDeadline)
	r.Use(s.securityHeaders)
	r.Use(s.requestLog)
	r.Use(s.restoreGate)
	r.Use(s.maintenanceGate)
	r.Get("/healthz", s.health)
	// Linux provisioning. Unauthenticated on purpose: a machine being installed
	// has no credential yet, and these serve only what an operator has already
	// published — the vetted script and a release they chose to cache.
	r.With(s.installRateLimit).Get("/install.sh", s.installScript)
	r.With(s.installRateLimit).Get("/install-edge.sh", s.installEdgeScript)
	r.With(s.installRateLimit).Get("/install-airplay.sh", s.airplayInstallScript)
	r.With(s.installRateLimit).Get("/install/tilecast-player.service", s.playerServiceUnit)
	// The Presentation Network helper installer and its system unit. Same
	// unauthenticated boundary as the other provisioning assets: they serve only
	// what an operator already published, and a box being installed has no
	// credential yet.
	r.With(s.installRateLimit).Get("/install-presentation-network.sh", s.presentationNetworkInstallScript)
	r.With(s.installRateLimit).Get("/install/tilecast-networkd.service", s.presentationNetworkServiceUnit)
	r.Get("/readyz", s.ready)
	// Browser map assets stay same-origin so Studio is not exposed to
	// OpenFreeMap CORS/origin policy changes. The upstream host is fixed by the
	// handler; this route cannot be used as a general-purpose proxy.
	r.With(s.requireUser, s.requireEnrollment, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/maps/openfreemap/*", s.openFreeMapProxy)
	r.Route("/api/v1", func(api chi.Router) {
		api.Get("/system/health", s.health)
		api.Get("/system/identity", s.systemIdentity)
		api.With(s.installRateLimit).Get("/install/linux", s.installableLinuxRelease)
		api.With(s.installRateLimit).Get("/install/linux/artifact", s.installableLinuxArtifact)
		api.With(s.installRateLimit).Head("/install/linux/artifact", s.installableLinuxArtifact)
		api.With(s.installRateLimit).Get("/install/edge", s.edgeInstallAvailability)
		api.With(s.installRateLimit).Get("/install/edge/latest/{architecture}", s.installableEdgeRelease)
		api.With(s.installRateLimit).Get("/install/edge/releases/{releaseId}/{asset}", s.installableEdgeAsset)
		api.With(s.installRateLimit).Head("/install/edge/releases/{releaseId}/{asset}", s.installableEdgeAsset)
		api.With(s.installRateLimit).Get("/install/airplay/uxplay", s.installableUxPlayArtifact)
		api.With(s.installRateLimit).Head("/install/airplay/uxplay", s.installableUxPlayArtifact)
		api.With(s.installRateLimit).Get("/install/airplay/uxplay.sha256", s.installableUxPlayChecksum)
		api.With(s.installRateLimit).Get("/install/presentation-network/helper", s.presentationNetworkHelper)
		api.With(s.installRateLimit).Head("/install/presentation-network/helper", s.presentationNetworkHelper)
		api.With(s.installRateLimit).Get("/install/presentation-network/helper.sha256", s.presentationNetworkHelperChecksum)
		api.Get("/auth/status", s.authStatus)
		api.With(s.authRateLimit).Post("/auth/setup", s.setup)
		api.With(s.authRateLimit).Post("/auth/setup/code", s.verifySetupCode)
		// First-run restore of an existing installation. The session opens
		// only with the setup code; every other route needs the session
		// header. See setup_recovery.go.
		api.With(s.authRateLimit).Post("/setup/recovery/session", s.openRecoverySession)
		api.Delete("/setup/recovery/session", s.endRecoverySession)
		api.Get("/setup/recovery/archives", s.recoveryArchives)
		api.Get("/setup/recovery/offsite", s.recoveryOffsite)
		api.With(s.operationsRateLimit).Put("/setup/recovery/offsite", s.connectRecoveryRepository)
		api.With(s.operationsRateLimit).Post("/setup/recovery/offsite/host-key", s.recoveryHostKey)
		api.Get("/setup/recovery/installations", s.recoverableInstallations)
		api.With(s.operationsRateLimit).Post("/setup/recovery/restore", s.restoreInstallation)
		api.Get("/setup/recovery/jobs/{id}", s.recoveryJob)
		api.With(s.authRateLimit).Post("/auth/login", s.login)
		api.With(s.requireSession, s.requireCSRF).Post("/auth/logout", s.logout)
		api.With(s.authRateLimit).Post("/auth/mfa/verify", s.verifyMFA)
		api.With(s.authRateLimit).Post("/auth/mfa/passkey/options", s.beginMFAPasskey)
		api.With(s.authRateLimit).Post("/auth/passkey/login/options", s.beginPasskeyLogin)
		api.With(s.authRateLimit).Post("/auth/passkey/login", s.finishPasskeyLogin)

		// Narrow built-in OAuth: authorization codes with PKCE for first-party
		// clients. The token endpoints are public and rate-limited; PKCE is
		// the client authentication. Approval stays inside the enrolled
		// dashboard session on the routes below.
		api.With(s.authRateLimit).Post("/oauth/token", s.oauthToken)
		api.With(s.authRateLimit).Post("/oauth/ios-session", s.oauthIOSSession)
		api.With(s.authRateLimit).Post("/oauth/revoke", s.oauthRevoke)

		// Security self-service sits outside the dashboard group because a
		// session waiting on enrollment must still be able to enroll.
		api.Group(func(security chi.Router) {
			security.Use(s.requireUser)
			security.With(s.requireSession).Get("/me/security", s.listFactors)
			security.With(s.requireCSRF, s.requireSession).Post("/me/security/totp", s.beginTOTPEnrollment)
			security.With(s.requireCSRF, s.requireSession).Post("/me/security/totp/confirm", s.confirmTOTPEnrollment)
			security.With(s.requireCSRF, s.requireSession).Post("/me/security/totp/remove", s.disableTOTP)
			security.With(s.requireCSRF, s.requireSession).Post("/me/security/recovery-codes", s.regenerateRecoveryCodes)
			security.With(s.requireCSRF, s.requireSession).Post("/me/security/passkeys/options", s.beginPasskeyRegistration)
			security.With(s.requireCSRF, s.requireSession).Post("/me/security/passkeys", s.finishPasskeyRegistration)
			security.With(s.requireCSRF, s.requireSession).Patch("/me/security/passkeys/{id}", s.renamePasskey)
			security.With(s.requireCSRF, s.requireSession).Post("/me/security/passkeys/{id}/remove", s.deletePasskey)
			security.With(s.requireScope("admin")).Get("/me/security/grants", s.listOAuthGrants)
			security.With(s.requireCSRF, s.requireScope("admin")).Delete("/me/security/grants/{id}", s.revokeOAuthGrant)
			security.With(s.requireScope("admin")).Get("/me/security/pats", s.listPATs)
			security.With(s.requireCSRF, s.requireScope("admin")).Post("/me/security/pats", s.createPAT)
		})

		api.With(s.pairingRateLimit).Post("/player/pairing-sessions", s.createPairingSession)
		api.Get("/player/pairing-sessions/{id}", s.pollPairingSession)
		api.With(s.pairingRateLimit).Post("/player/enroll", s.enrollPlayer)
		s.mountBrowserPlayer(api)
		api.With(s.requireDevice).Post("/player/heartbeat", s.playerHeartbeat)
		api.With(s.requireDevice).Get("/player/socket", s.playerSocket)
		api.With(s.requireDevice).Get("/player/live-stream-session", s.playerLiveStreamSession)
		api.With(s.requireDevice).Get("/player/assets/{assetId}/variants/{variantId}", s.playerAssetVariant)
		api.With(s.requireDevice).Head("/player/assets/{assetId}/variants/{variantId}", s.playerAssetVariant)
		api.With(s.requireDevice).Get("/player/span-panels/{id}", s.playerSpanPanel)
		api.With(s.requireDevice).Head("/player/span-panels/{id}", s.playerSpanPanel)
		api.With(s.requireDevice).Get("/player/packages/{packageId}/widgets/{widgetId}", s.playerPackageWidget)
		api.With(s.requireDevice).Head("/player/packages/{packageId}/widgets/{widgetId}", s.playerPackageWidget)
		api.With(s.requireDevice).Get("/player/packages/{packageId}/widgets/{widgetId}/frame", s.playerPackageWidgetFrame)
		api.With(s.requireDevice).Head("/player/packages/{packageId}/widgets/{widgetId}/frame", s.playerPackageWidgetFrame)
		api.With(s.requireDevice).Get("/player/packages/{packageId}/plugins/{pluginId}/frame", s.playerPackagePluginFrame)
		api.With(s.requireDevice).Head("/player/packages/{packageId}/plugins/{pluginId}/frame", s.playerPackagePluginFrame)
		api.With(s.requireDevice).Get("/player/manifest", s.playerManifest)
		api.With(s.requireDevice).Get("/player/commands", s.playerCommands)
		api.With(s.requireDevice).Get("/player/config", s.playerConfig)
		// Presentation Network provisioning material. The permanent player
		// credential is required, the network is derived from the authenticated
		// screen's own assignment rather than from the request, and the response
		// is no-store. See presentation_networks.go.
		api.With(s.requireDevice).Get("/player/presentation-network", s.playerPresentationNetworkSecret)
		api.With(s.requireDevice).Post("/player/commands/{id}/acknowledge", s.acknowledgePlayerCommand)
		api.With(s.requireDevice).Post("/player/commands/{id}/result", s.resultPlayerCommand)
		api.With(s.requireDevice).Get("/player/updates/{releaseId}", s.playerUpdateMetadata)
		api.With(s.requireDevice).Get("/player/updates/{releaseId}/apk", s.playerUpdateArtifact)
		api.With(s.requireDevice).Head("/player/updates/{releaseId}/apk", s.playerUpdateArtifact)
		api.With(s.requireDevice).Get("/player/updates/{releaseId}/artifact", s.playerUpdateArtifact)
		api.With(s.requireDevice).Head("/player/updates/{releaseId}/artifact", s.playerUpdateArtifact)
		api.With(s.requireDevice).Post("/player/update-deployments/{deploymentId}/status", s.playerUpdateStatus)
		api.With(s.operationsRateLimit, s.requireReleasePublisher, s.blockDuringBackup).Post("/player-releases/upload", s.uploadPlayerRelease)

		// Integration tokens are a third authentication boundary, next to the
		// dashboard cookie and the device credential. These routes take neither
		// a session nor a CSRF token, and each one names the scope it needs.
		api.With(s.operationsRateLimit, s.requireIntegrationToken(integrations.ScopeDataSourceWrite), s.blockDuringBackup).
			Put("/integration/data-sources/{id}/rows", s.replaceDataSourceRows)
		api.With(s.operationsRateLimit, s.requireIntegrationToken(integrations.ScopeActivityRead)).
			Get("/integration/activity/fleet", s.integrationFleetHealth)
		api.With(s.operationsRateLimit, s.requireIntegrationToken(integrations.ScopeActivityRead)).
			Get("/integration/metrics", s.integrationMetrics)

		// The OAuth provider's redirect of a plugin connection. It carries no
		// credential and changes nothing; it returns the connection's fixed
		// Studio page (see plugin_connections.go).
		api.Get("/plugins/{pluginId}/connections/{connectionId}/callback", s.pluginConnectionOAuthCallback)

		// Inbound plugin webhooks: no session and no CSRF token. The plugin
		// host authenticates each request as the webhook declares (see
		// plugin_webhooks.go). Other methods answer 405.
		api.Post("/hooks/{pluginId}/{webhookId}", s.receivePluginWebhook)

		api.Group(func(dashboard chi.Router) {
			// Every dashboard route is registered through the guarded
			// router, which applies the route's declared object rule (see
			// authorization.go) and refuses to start when a screen-domain
			// route declares none.
			dashboard = guardedRouter{Router: dashboard, s: s, prefix: "/api/v1"}
			dashboard.Use(s.requireUser)
			dashboard.Use(s.requireEnrollment)
			dashboard.Use(s.withAuditContext)
			dashboard.With(s.authRateLimit, s.requireScope("read")).Post("/oauth/watch-delegations", s.oauthWatchDelegation)
			dashboard.With(s.operationsRateLimit, s.requireSession).Get("/oauth/authorize", s.oauthAuthorize)
			dashboard.With(s.operationsRateLimit, s.requireCSRF, s.requireSession).Post("/oauth/approve", s.oauthApprove)
			dashboard.With(s.operationsRateLimit, s.requireCSRF, s.requireSession).Post("/oauth/deny", s.oauthDeny)
			s.demoRoutes(dashboard)
			// Compact operational status for native clients. See operations_status.go.
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/fleet", s.operationsFleet)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/overview", s.operationsOverview)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/screens", s.operationsScreens)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/screens/{id}", s.operationsScreen)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/screens/{id}/settings", s.operationsScreenSettings)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/commands", s.operationsCommands)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/groups/{id}/settings", s.operationsGroupSettings)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/groups/{id}", s.operationsGroup)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/operations/groups/{id}/commands", s.operationsGroupCommand)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/activity", s.operationsActivity)
			dashboard.With(opsNoStore, s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/operations/deployments/{id}", s.operationsDeployment)
			dashboard.With(opsNoStore, s.requireAnyCapability(auth.CapPlaylistRead, auth.CapLayoutRead), s.requireScope("read")).Get("/operations/content", s.operationsContent)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens", s.listScreens)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/archive", s.listArchivedScreens)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}", s.getScreen)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/player-history", s.listScreenPlayerHistory)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireCSRF, s.requireScope("write")).Post("/screens/{id}/live-stream", s.startLiveStream)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireCSRF, s.requireScope("write")).Post("/screens/{id}/live-stream/{sessionId}/renew", s.renewLiveStream)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireCSRF, s.requireScope("write")).Delete("/screens/{id}/live-stream/{sessionId}", s.endLiveStream)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/live-stream/{sessionId}/mjpeg", s.watchLiveStream)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/live-stream/{sessionId}/h264", s.watchLiveStreamH264)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/reliability", s.screenReliability)
			// AirPlay Present is a temporary, high-priority external
			// presentation. Only screen managers can start/stop it; read access
			// is available to any enrolled dashboard session.
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Post("/airplay/sessions", s.createAirplaySession)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/airplay/sessions/{id}", s.getAirplaySession)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Post("/airplay/sessions/{id}/stop", s.stopAirplaySession)
			// Presentation Networks are reusable organization Wi-Fi definitions a
			// Linux player joins temporarily for AirPlay. They are administrative
			// settings, so they carry the same Owner/Administrator + CSRF boundary as
			// every other settings and screen-assignment operation. Credentials are
			// write-only: no read here can produce a stored PSK or password.
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireScope("read")).Get("/presentation-networks", s.listPresentationNetworks)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireScope("read")).Get("/presentation-networks/{id}", s.getPresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/presentation-networks", s.createPresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Patch("/presentation-networks/{id}", s.updatePresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Delete("/presentation-networks/{id}", s.deletePresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Put("/presentation-networks/{id}/screens", s.replacePresentationNetworkAssignments)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/presentation-networks/{id}/test", s.testPresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/presentation-network", s.getScreenPresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Put("/screens/{id}/presentation-network", s.putScreenPresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Delete("/screens/{id}/presentation-network", s.deleteScreenPresentationNetwork)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/presentation-overrides", s.listPresentationOverrides)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Post("/presentation-overrides", s.createPresentationOverride)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Post("/presentation-overrides/{id}/stop", s.stopPresentationOverride)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/locations", s.listLocations)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins", s.listPlugins)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/dependency-graph", s.dependencyGraph)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugins/{pluginId}/install", s.installPlugin)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Delete("/plugins/{pluginId}/installation", s.removePlugin)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/{pluginId}/automation", s.getPluginAutomation)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/{pluginId}/connections", s.listPluginConnections)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/{pluginId}/connections/{connectionId}", s.getPluginConnection)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugins/{pluginId}/connections", s.createPluginConnection)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Put("/plugins/{pluginId}/connections/{connectionId}", s.updatePluginConnection)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Put("/plugins/{pluginId}/connections/{connectionId}/consents", s.setPluginConnectionConsents)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Delete("/plugins/{pluginId}/connections/{connectionId}", s.deletePluginConnection)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugins/{pluginId}/connections/{connectionId}/oauth/start", s.startPluginConnectionOAuth)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.operationsRateLimit, s.requireCSRF, s.requireSession, s.requireScope("admin")).Post("/plugins/{pluginId}/connections/{connectionId}/oauth/complete", s.completePluginConnectionOAuth)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugins/{pluginId}/connections/{connectionId}/oauth/disconnect", s.disconnectPluginConnectionOAuth)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/{pluginId}/feeds", s.listPluginFeeds)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/{pluginId}/feeds/{datasetId}/records", s.listPluginFeedRecords)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Put("/plugins/{pluginId}/feeds/{datasetId}/overrides", s.setPluginFeedOverride)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/{pluginId}/status", s.getPluginStatus)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugins/{pluginId}/webhooks", s.listPluginWebhooks)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugins/{pluginId}/webhooks/{webhookId}/tokens", s.createPluginWebhookToken)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Delete("/plugins/{pluginId}/webhooks/{webhookId}/tokens/{tokenId}", s.revokePluginWebhookToken)
			dashboard.With(s.requireCapability(auth.CapPluginDeliveriesManage), s.requireCSRF, s.requireScope("admin")).Post("/plugins/{pluginId}/deliveries/{deliveryId}/retry", s.retryPluginDelivery)
			dashboard.With(s.requireCapability(auth.CapPluginDeliveriesManage), s.requireCSRF, s.requireScope("admin")).Delete("/plugins/{pluginId}/deliveries/{deliveryId}", s.discardPluginDelivery)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugin-store", s.listPluginStore)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugin-store/{packageId}", s.getPluginStoreEntry)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugin-store/{packageId}/artwork/icon", s.getMarketplaceIcon)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/plugin-store/{packageId}/artwork/screenshots/{index}", s.getMarketplaceScreenshot)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugin-store/marketplace/refresh", s.refreshMarketplaceCatalog)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugin-store/resolve-github", s.resolveGitHubRepository)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugin-store/{packageId}/resolve", s.resolveMarketplacePackage)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/plugin-store/{packageId}/install", s.installStorePackage)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/packages", s.listPackages)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/packages/{packageId}", s.getPackage)
			dashboard.With(s.requireAnyCapability(auth.CapWidgetRead, auth.CapPlaylistRead, auth.CapLayoutRead), s.requireScope("read")).Get("/packages/{packageId}/widgets/{widgetId}/frame", s.previewWidgetFrame)
			dashboard.With(s.requireAnyCapability(auth.CapWidgetRead, auth.CapPlaylistRead, auth.CapLayoutRead), s.requireScope("read")).Get("/packages/{packageId}/widgets/{widgetId}/preview", s.packageWidgetGalleryImage)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/packages/{packageId}/studio/frame", s.studioFrame)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/packages/{packageId}/jobs", s.packageJobs)
			dashboard.With(s.requireCapability(auth.CapPluginsUse), s.requireScope("read")).Get("/packages/{packageId}/settings/organization", s.getPackageSettings)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Put("/packages/{packageId}/settings/organization", s.updatePackageSettings)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("write")).Post("/packages/{packageId}/studio/bridge", s.studioBridge)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/packages/{packageId}/update-check", s.checkPackageUpdate)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/packages/{packageId}/update", s.applyPackageUpdate)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Post("/packages/{packageId}/rollback", s.rollbackPackage)
			dashboard.With(s.requireCapability(auth.CapPluginsManage), s.requireCSRF, s.requireScope("admin")).Delete("/packages/{packageId}", s.removePackage)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/locations", s.createLocation)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Patch("/locations/{id}", s.updateLocation)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Delete("/locations/{id}", s.deleteLocation)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screen-groups", s.listScreenGroups)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screen-groups/{id}", s.getScreenGroup)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screen-groups/{id}/span", s.getSpanStatus)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireScope("read")).Get("/screen-groups/{id}/display-control/preview", s.previewGroupDisplayControl)
			dashboard.With(s.requireCapability(auth.CapScheduleRead), s.requireScope("read")).Get("/schedules", s.listSchedules)
			dashboard.With(s.requireCapability(auth.CapScheduleRead), s.requireScope("read")).Get("/schedules/{id}", s.getSchedule)
			dashboard.With(s.requireScope("read")).Get("/settings", s.getSettings)
			if s.fonts != nil {
				// Every signed-in person reads the font library so font pickers work;
				// changing it is organization branding.
				dashboard.With(s.requireScope("read")).Get("/fonts", s.listFonts)
				dashboard.With(s.requireScope("read")).Get("/fonts/{id}/faces/{faceId}/file", s.fontFaceFile)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireScope("read")).Get("/fonts/catalog", s.searchFontCatalog)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireScope("read")).Get("/fonts/catalog/{sourceId}", s.getFontCatalogFamily)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireScope("read")).Get("/fonts/catalog/{sourceId}/preview", s.fontCatalogPreview)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Post("/fonts/google", s.importGoogleFont)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Post("/fonts/uploads", s.uploadFont)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Delete("/fonts/{id}", s.deleteFont)
			}
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireScope("admin")).Get("/users", s.listUsers)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireCSRF, s.requireScope("admin")).Post("/users", s.createUser)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireCSRF, s.requireScope("admin")).Patch("/users/{id}", s.updateUser)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireCSRF, s.requireScope("admin")).Delete("/users/{id}", s.deleteUser)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireCSRF, s.requireScope("admin")).Delete("/users/{id}/permanent", s.permanentlyDeleteUser)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireCSRF, s.requireScope("admin")).Post("/users/{id}/security/reset", s.resetUserFactors)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireScope("admin")).Get("/users/{id}/screen-scopes", s.getUserScreenScopes)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireCSRF, s.requireScope("admin")).Put("/users/{id}/screen-scopes", s.putUserScreenScopes)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireScope("admin")).Get("/users/{id}/content-access", s.getUserContentAccess)
			dashboard.With(s.requireCapability(auth.CapUsersManage), s.requireCSRF, s.requireScope("admin")).Put("/users/{id}/content-access", s.putUserContentAccess)
			// Roles: the closed capability vocabulary and the role bundles built
			// from it. Reading them is part of managing people, so either access
			// administration capability may list them.
			dashboard.With(s.requireAnyCapability(auth.CapUsersManage, auth.CapRolesManage), s.requireScope("admin")).Get("/roles", s.listRoles)
			dashboard.With(s.requireAnyCapability(auth.CapUsersManage, auth.CapRolesManage), s.requireScope("admin")).Get("/roles/capabilities", s.listCapabilities)
			dashboard.With(s.requireAnyCapability(auth.CapUsersManage, auth.CapRolesManage), s.requireScope("admin")).Get("/roles/{key}", s.getRole)
			dashboard.With(s.requireCapability(auth.CapRolesManage), s.requireCSRF, s.requireScope("admin")).Post("/roles", s.createRole)
			dashboard.With(s.requireCapability(auth.CapRolesManage), s.requireCSRF, s.requireScope("admin")).Patch("/roles/{key}", s.updateRole)
			dashboard.With(s.requireCapability(auth.CapRolesManage), s.requireCSRF, s.requireScope("admin")).Delete("/roles/{key}", s.deleteRole)
			dashboard.With(s.requireScope("read")).Get("/me/access", s.getMyAccess)
			// Studio's navigation for native clients that have not loaded Studio.
			dashboard.With(s.requireScope("read")).Get("/navigation", s.getNavigation)
			dashboard.With(s.requireScope("read")).Get("/me/preferences", s.getPreferences)
			dashboard.With(s.requireCSRF, s.requireScope("write")).Patch("/me/preferences", s.updatePreferences)
			dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.requireScope("write")).Patch("/settings", s.updateSettings)
			dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.requireScope("admin")).Post("/settings/reset", s.resetSettings)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screen-groups/{id}/policy", s.getGroupPolicy)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Put("/screen-groups/{id}/policy", s.putGroupPolicy)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Delete("/screen-groups/{id}/policy", s.deleteGroupPolicy)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/policy", s.getScreenPolicy)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/effective-policy", s.getEffectivePolicy)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Put("/screens/{id}/policy", s.putScreenPolicy)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Delete("/screens/{id}/policy", s.deleteScreenPolicy)
			dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireScope("read")).Get("/system/status", s.systemStatus)
			dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireCSRF, s.requireScope("admin")).Post("/system/maintenance/{action}", s.systemMaintenance)
			// Installation management. Every route needs system.manage and a
			// Studio browser session; host operations and installation
			// configuration changes also need the Owner role and CSRF. The
			// Supervisor validates and rate-limits each request again.
			studioSystem := dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireStudioSession)
			studioSystem.Get("/system/installation", s.systemInstallation)
			studioSystem.Get("/system/storage", s.systemStorage)
			studioSystem.Get("/system/resources", s.systemResources)
			studioSystem.Get("/system/configuration", s.systemConfiguration)
			studioSystem.Get("/system/managed/diagnostics", s.managedDiagnostics)
			studioSystem.Get("/system/managed/jobs", s.managedJobs)
			studioSystem.Get("/system/managed/jobs/{id}", s.managedJob)
			studioSystem.Get("/system/managed/email", s.managedEmail)
			studioSystem.Get("/system/managed/tuning", s.managedTuning)
			studioSystem.With(s.requireOwner).Get("/system/managed/logs", s.managedLogs)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/repair", s.managedRepair)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/restart", s.managedRestart)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Put("/system/managed/email", s.updateManagedEmail)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Put("/system/managed/tuning", s.updateManagedTuning)
			// Network: reads need system.manage; host interfaces, checks,
			// changes, confirmation, and cancellation are Owner operations.
			studioSystem.Get("/system/managed/network", s.managedNetwork)
			studioSystem.With(s.requireOwner).Get("/system/managed/network/interfaces", s.managedInterfaces)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/plan", s.planManagedNetwork)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/changes", s.changeManagedNetwork)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/transaction/confirm", s.confirmManagedNetwork)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/transaction/cancel", s.cancelManagedNetwork)
			studioSystem.With(s.requireOwner).Get("/system/managed/network/cloudflare/authorization", s.managedCloudflareAuthorization)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/cloudflare/authorization", s.authorizeManagedCloudflare)
			studioSystem.With(s.requireOwner, s.requireCSRF).Delete("/system/managed/network/cloudflare/authorization", s.forgetManagedCloudflare)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/cloudflare/hostname", s.checkManagedCloudflareHostname)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/cloudflare/plan", s.planManagedCloudflare)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/cloudflare/provision", s.provisionManagedCloudflare)
			studioSystem.With(s.requireOwner, s.requireCSRF).Post("/system/managed/network/cloudflare/cancel", s.cancelManagedCloudflare)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/network/cloudflare/cleanup", s.cleanupManagedCloudflare)
			studioSystem.With(s.requireOwner, s.requireCSRF).Post("/system/managed/network/cloudflare/dismiss", s.dismissManagedCloudflare)
			// Updates are an Owner identity check; installing one, recovering
			// one, and updating the Supervisor also need the current password.
			studioSystem.Get("/system/managed/updates", s.managedUpdates)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/updates/check", s.checkManagedUpdates)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/updates/plan", s.planManagedUpdate)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/updates/install", s.installManagedUpdate)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Put("/system/managed/updates/policy", s.setManagedUpdatePolicy)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/updates/recover", s.recoverManagedUpdate)
			studioSystem.With(s.requireOwner, s.operationsRateLimit, s.requireCSRF).Post("/system/managed/supervisor-update", s.updateManagedSupervisor)
			// Off-site backups hold credentials and copies of every record:
			// they need system.backups, which only Owners hold.
			studioBackups := dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireStudioSession, s.requireOwner)
			studioBackups.Get("/system/managed/backups/recovery-points", s.managedRecoveryPoints)
			studioBackups.Get("/system/managed/backups/offsite", s.managedOffsite)
			studioBackups.Get("/system/managed/backups/offsite/snapshots", s.managedSnapshots)
			studioBackups.With(s.operationsRateLimit, s.requireCSRF).Put("/system/managed/backups/offsite", s.configureManagedOffsite)
			studioBackups.With(s.operationsRateLimit, s.requireCSRF).Post("/system/managed/backups/offsite/host-key", s.scanManagedHostKey)
			studioBackups.With(s.operationsRateLimit, s.requireCSRF).Post("/system/managed/backups/offsite/copy", s.copyManagedOffsite)
			studioBackups.With(s.operationsRateLimit, s.requireCSRF).Post("/system/managed/backups/offsite/check", s.checkManagedOffsite)
			studioBackups.With(s.operationsRateLimit, s.requireCSRF).Post("/system/managed/backups/offsite/snapshots/{id}/stage", s.stageManagedSnapshot)
			studioBackups.With(s.operationsRateLimit, s.requireCSRF).Post("/system/managed/backups/offsite/prune", s.pruneManagedOffsite)
			if s.backups != nil {
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireScope("admin")).Get("/system/plugin-secrets", s.pluginSecretStatus)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireCSRF, s.requireScope("admin")).Post("/system/plugin-secrets/export-confirmations", s.confirmPluginSecretExport)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireScope("admin")).Get("/system/backups", s.listBackups)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireCSRF, s.requireScope("admin")).Post("/system/backups", s.createBackup)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireScope("admin")).Get("/system/backups/jobs/current", s.currentBackupJob)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireScope("admin")).Get("/system/backups/jobs/{id}", s.getBackupJob)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireCSRF, s.requireScope("admin")).Post("/system/backups/{id}/verify", s.verifyBackup)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireScope("admin")).Get("/system/backups/{id}/plan", s.restorePlan)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireCSRF, s.requireScope("admin")).Post("/system/backups/{id}/restore", s.restoreBackup)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireScope("admin")).Get("/system/backups/{id}/download", s.downloadBackup)
				dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireCSRF, s.requireScope("write")).Delete("/system/backups/{id}", s.deleteBackup)
			}
			if s.mosaic != nil {
				// Mosaic is installation-level: one decision for the whole
				// installation, made by an account that manages the system.
				dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireScope("read")).Get("/system/mosaic", s.getMosaic)
				dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireScope("read")).Get("/system/mosaic/preview", s.previewMosaic)
				dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireCSRF, s.requireScope("admin")).Put("/system/mosaic/preferences", s.putMosaicPreferences)
				dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireCSRF, s.requireScope("write")).Post("/system/mosaic/prompt", s.claimMosaicPrompt)
				dashboard.With(s.requireCapability(auth.CapSystemManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("admin")).Post("/system/mosaic/report", s.sendMosaicReport)
				dashboard.With(s.requireCapability(auth.CapSystemManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("admin")).Post("/system/mosaic/deletion", s.deleteMosaicData)
			}
			dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireScope("admin")).Get("/system/settings/export", s.exportSettings)
			dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireCSRF, s.requireScope("admin")).Post("/system/settings/import/preview", s.previewSettingsImport)
			dashboard.With(s.requireCapability(auth.CapSystemBackups), s.requireCSRF, s.requireScope("admin")).Post("/system/settings/import/apply", s.applySettingsImport)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/takeovers", s.listTakeovers)
			if s.snapshots != nil {
				// Scoped like every other per-screen route.
				dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/snapshots", s.listScreenSnapshots)
				dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/snapshots/{snapshotId}/image", s.getScreenSnapshotImage)
				dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireScope("read")).Get("/system/snapshots/usage", s.snapshotUsage)
			}
			if s.approvals != nil {
				// Anyone who can author content can see where it stands.
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistEdit, auth.CapLayoutEdit, auth.CapCampaignEdit, auth.CapContentReview), s.requireScope("read")).Get("/content-reviews", s.listContentReviews)
				dashboard.With(s.requireCapability(auth.CapContentReview), s.requireCSRF, s.requireScope("write")).
					Post("/content-reviews/{type}/{id}", s.decideContentReview)
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistEdit, auth.CapLayoutEdit, auth.CapCampaignEdit, auth.CapContentReview), s.requireScope("read")).Get("/content-submissions", s.listContentSubmissions)
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistEdit, auth.CapLayoutEdit, auth.CapCampaignEdit, auth.CapContentReview), s.requireScope("read")).Get("/content-submissions/{id}", s.getContentSubmission)
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistEdit, auth.CapLayoutEdit, auth.CapCampaignEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Post("/content-submissions/{type}/{id}", s.submitContent)
				dashboard.With(s.requireCapability(auth.CapContentReview), s.requireCSRF, s.requireScope("write")).Post("/content-submissions/{id}/approve", s.approveContentSubmission)
				dashboard.With(s.requireCapability(auth.CapContentReview), s.requireCSRF, s.requireScope("write")).Post("/content-submissions/{id}/request-changes", s.requestContentChanges)
				dashboard.With(s.requireCapability(auth.CapContentReview), s.requireCSRF, s.requireScope("write")).Post("/content-submissions/{id}/publish", s.publishContentSubmission)
				dashboard.With(s.requireCapability(auth.CapContentReview), s.requireCSRF, s.requireScope("write")).Post("/content-submissions/{id}/schedule", s.scheduleContentSubmission)
				dashboard.With(s.requireCapability(auth.CapContentReview), s.requireCSRF, s.requireScope("write")).Post("/content-submissions/{id}/cancel-schedule", s.cancelContentSchedule)
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistEdit, auth.CapLayoutEdit, auth.CapCampaignEdit, auth.CapContentReview), s.requireScope("read")).Get("/content-history/{type}/{id}/publications", s.contentPublicationHistory)
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistEdit, auth.CapLayoutEdit, auth.CapCampaignEdit, auth.CapContentReview), s.requireScope("read")).Get("/content-history/{type}/{id}/compare", s.comparePublications)
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistEdit, auth.CapLayoutEdit, auth.CapCampaignEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Post("/content-history/{type}/{id}/publications/{publicationId}/restore-draft", s.restorePublicationToDraft)
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistPublish, auth.CapLayoutPublish, auth.CapCampaignPublish), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Post("/content-history/{type}/{id}/publications/{publicationId}/rollback", s.rollbackPublication)
			}
			if s.integrations != nil {
				// Only an Owner mints or revokes a token: it is a standing
				// outbound-and-inbound capability, not a content change.
				dashboard.With(s.requireCapability(auth.CapIntegrationsManage), s.requireScope("admin")).Get("/integration-tokens", s.listIntegrationTokens)
				dashboard.With(s.requireCapability(auth.CapIntegrationsManage), s.requireCSRF, s.requireScope("admin")).Post("/integration-tokens", s.createIntegrationToken)
				dashboard.With(s.requireCapability(auth.CapIntegrationsManage), s.requireCSRF, s.requireScope("admin")).Delete("/integration-tokens/{id}", s.revokeIntegrationToken)
			}
			if s.fleet != nil {
				// Preview is a read of what would change, so it needs no CSRF
				// token and no elevated role beyond seeing screens.
				dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireScope("write")).Post("/screens/bulk/preview", s.previewBulkOperation)
				dashboard.With(s.requireCapability(auth.CapScreenManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/screens/bulk/apply", s.applyBulkOperation)
				dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireScope("read")).Get("/screens/bulk/operations", s.listBulkOperations)
				dashboard.With(s.requireCapability(auth.CapScreenManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/screens/bulk/operations/{id}/undo", s.undoBulkOperation)
			}
			if s.contentHealthService != nil {
				dashboard.With(s.requireAnyCapability(auth.CapPlaylistRead, auth.CapMediaRead, auth.CapDataSourceRead, auth.CapScreenRead), s.requireScope("read")).Get("/content-health", s.contentHealth)
			}
			if s.notifications != nil {
				// Any signed-in account can see whether email works and can
				// test its own address; only administrators configure where
				// notifications go, because a webhook is an outbound data path.
				dashboard.With(s.requireScope("read")).Get("/notifications/status", s.notificationStatus)
				dashboard.With(s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/notifications/test", s.sendTestNotification)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireScope("admin")).Get("/notifications/deliveries", s.listNotificationDeliveries)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireScope("admin")).Get("/notifications/webhooks", s.listNotificationWebhooks)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.requireScope("admin")).Post("/notifications/webhooks", s.createNotificationWebhook)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.requireScope("admin")).Put("/notifications/webhooks/{id}", s.updateNotificationWebhook)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.requireCSRF, s.requireScope("admin")).Delete("/notifications/webhooks/{id}", s.deleteNotificationWebhook)
				dashboard.With(s.requireCapability(auth.CapSettingsManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("admin")).Post("/notifications/webhooks/{id}/test", s.testNotificationWebhook)
			}
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/player-releases", s.listPlayerReleases)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/player-releases/check", s.checkPlayerReleases)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.operationsRateLimit, s.requireCSRF, s.requireScope("admin")).Post("/player-releases/github/configuration", s.configureGitHubOAuth)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/player-releases/github/device", s.startGitHubDeviceAuthorization)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.requireCSRF, s.requireScope("write")).Post("/player-releases/github/device/poll", s.pollGitHubDeviceAuthorization)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.requireCSRF, s.requireScope("admin")).Delete("/player-releases/github", s.disconnectGitHub)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.operationsRateLimit, s.requireCSRF, s.blockDuringBackup, s.requireScope("admin")).Post("/player-releases/{id}/cache", s.cachePlayerRelease)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.operationsRateLimit, s.requireCSRF, s.blockDuringBackup, s.requireScope("admin")).Delete("/player-releases/{id}", s.deletePlayerRelease)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/update-deployments", s.listUpdateDeployments)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/update-deployments/recommendations", s.listUpdateRecommendations)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/update-deployments/{id}", s.getUpdateDeployment)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/update-deployments", s.createUpdateDeployment)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/update-deployments/preview", s.previewUpdateDeployment)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/update-deployments/{id}/cancel", s.cancelUpdateDeployment)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/update-deployments/{id}/screens/{screenId}/retry", s.retryUpdateScreen)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/takeovers/{id}", s.getTakeover)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/takeovers", s.activateTakeover)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Post("/takeovers/{id}/cancel", s.cancelTakeover)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/screen-groups", s.createScreenGroup)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Patch("/screen-groups/{id}", s.updateScreenGroup)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Put("/screen-groups/{id}/span", s.updateSpanGeometry)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/screen-groups/{id}/display-control", s.applyGroupDisplayControl)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Delete("/screen-groups/{id}", s.deleteScreenGroup)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/screen-groups/{id}/screens", s.addScreenGroupMember)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Delete("/screen-groups/{id}/screens/{screenId}", s.removeScreenGroupMember)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Put("/screen-groups/{id}/playlist-assignment", s.assignSyncGroupPlaylist)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Delete("/screen-groups/{id}/playlist-assignment", s.unassignSyncGroupPlaylist)
			dashboard.With(s.requireCapability(auth.CapScheduleEdit), s.requireCSRF, s.requireScope("write")).Post("/schedules", s.createSchedule)
			dashboard.With(s.requireCapability(auth.CapScheduleEdit), s.requireCSRF, s.requireScope("write")).Patch("/schedules/{id}", s.updateSchedule)
			dashboard.With(s.requireCapability(auth.CapScheduleEdit), s.requireCSRF, s.requireScope("write")).Delete("/schedules/{id}", s.deleteSchedule)
			dashboard.With(s.requireCapability(auth.CapScheduleEdit), s.requireCSRF, s.requireScope("write")).Post("/schedules/{id}/enable", s.enableSchedule)
			dashboard.With(s.requireCapability(auth.CapScheduleEdit), s.requireCSRF, s.requireScope("write")).Post("/schedules/{id}/disable", s.disableSchedule)
			dashboard.With(s.requireCapability(auth.CapScheduleEdit), s.requireScope("write")).Post("/schedules/preview", s.previewSchedule)
			// Read-only: a viewer inspects a schedule's outcome too.
			dashboard.With(s.requireCapability(auth.CapScheduleRead), s.requireScope("read")).Post("/schedules/preflight", s.preflightSchedule)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/assets", s.listAssets)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/assets/{id}", s.getAsset)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/assets/{id}/website/diagnostics", s.websiteDiagnostics)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/assets/{id}/thumbnail", s.assetThumbnail)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/assets/{id}/preview", s.assetPlaybackPreview)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Head("/assets/{id}/preview", s.assetPlaybackPreview)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/content-folders", s.listContentFolders)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/content-collections", s.listContentCollections)
			dashboard.With(s.requireAnyCapability(auth.CapMediaRead, auth.CapWidgetRead), s.requireScope("read")).Get("/content-tags", s.listContentTags)
			dashboard.With(s.requireCapability(auth.CapMediaFoldersManage), s.requireCSRF, s.requireScope("write")).Post("/content-folders", s.createContentFolder)
			dashboard.With(s.requireCapability(auth.CapMediaFoldersManage), s.requireCSRF, s.requireScope("write")).Patch("/content-folders/{id}", s.updateContentFolder)
			dashboard.With(s.requireCapability(auth.CapMediaFoldersManage), s.requireCSRF, s.requireScope("write")).Delete("/content-folders/{id}", s.deleteContentFolder)
			dashboard.With(s.requireCapability(auth.CapMediaCollectionsManage), s.requireCSRF, s.requireScope("write")).Post("/content-collections", s.createContentCollection)
			dashboard.With(s.requireCapability(auth.CapMediaCollectionsManage), s.requireCSRF, s.requireScope("write")).Patch("/content-collections/{id}", s.updateContentCollection)
			dashboard.With(s.requireCapability(auth.CapMediaCollectionsManage), s.requireCSRF, s.requireScope("write")).Delete("/content-collections/{id}", s.deleteContentCollection)
			dashboard.With(s.requireCapability(auth.CapMediaTagsManage), s.requireCSRF, s.requireScope("write")).Post("/content-tags", s.createContentTag)
			dashboard.With(s.requireCapability(auth.CapMediaTagsManage), s.requireCSRF, s.requireScope("write")).Patch("/content-tags/{id}", s.updateContentTag)
			dashboard.With(s.requireCapability(auth.CapMediaTagsManage), s.requireCSRF, s.requireScope("write")).Delete("/content-tags/{id}", s.deleteContentTag)
			dashboard.With(s.requireAnyCapability(auth.CapMediaOrganize, auth.CapMediaTagsAssign, auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Post("/assets/bulk-organize", s.bulkOrganizeContent)
			dashboard.With(s.requireAnyCapability(auth.CapMediaArchive, auth.CapWidgetDelete), s.requireCSRF, s.requireScope("write")).Post("/assets/archive", s.archiveAssets)
			dashboard.With(s.requireAnyCapability(auth.CapMediaArchive, auth.CapWidgetDelete), s.requireCSRF, s.requireScope("write")).Post("/assets/restore", s.restoreAssets)
			dashboard.With(s.requireCapability(auth.CapPlaylistRead), s.requireScope("read")).Get("/playlists", s.listPlaylists)
			dashboard.With(s.requireCapability(auth.CapPlaylistRead), s.requireScope("read")).Get("/package-playlists", s.listPackagePlaylists)
			dashboard.With(s.requireCapability(auth.CapLayoutRead), s.requireScope("read")).Get("/layouts", s.listLayouts)
			dashboard.With(s.requireCapability(auth.CapLayoutRead), s.requireScope("read")).Get("/layouts/{id}", s.getLayout)
			dashboard.With(s.requireCapability(auth.CapLayoutRead), s.requireScope("read")).Get("/layouts/{id}/preview-image", s.getLayoutPreviewImage)
			dashboard.With(s.requireCapability(auth.CapPlaylistRead), s.requireScope("read")).Get("/playlists/{id}/revisions", s.listPlaylistRevisions)
			dashboard.With(s.requireCapability(auth.CapPlaylistPublish), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).
				Post("/playlists/{id}/revisions/{revision}/restore", s.restorePlaylistRevision)
			dashboard.With(s.requireCapability(auth.CapLayoutRead), s.requireScope("read")).Get("/layouts/{id}/revisions", s.listLayoutRevisions)
			dashboard.With(s.requireCapability(auth.CapLayoutEdit), s.requireCSRF, s.requireScope("write")).Post("/layouts", s.createLayout)
			dashboard.With(s.requireCapability(auth.CapLayoutEdit), s.requireCSRF, s.requireScope("write")).Patch("/layouts/{id}", s.updateLayout)
			dashboard.With(s.requireCapability(auth.CapLayoutEdit), s.requireCSRF, s.requireScope("write")).Put("/layouts/{id}/preview-image", s.updateLayoutPreviewImage)
			dashboard.With(s.requireCapability(auth.CapLayoutEdit), s.requireCSRF, s.requireScope("write")).Put("/layouts/{id}/draft", s.saveLayoutDraft)
			dashboard.With(s.requireCapability(auth.CapLayoutPublish), s.requireCSRF, s.requireScope("write")).Post("/layouts/{id}/publish", s.publishLayout)
			dashboard.With(s.requireCapability(auth.CapLayoutEdit), s.requireCSRF, s.requireScope("write")).Post("/layouts/{id}/duplicate", s.duplicateLayout)
			dashboard.With(s.requireCapability(auth.CapLayoutPublish), s.requireCSRF, s.requireScope("write")).Post("/layouts/{id}/revisions/{revisionId}/restore", s.restoreLayoutRevision)
			dashboard.With(s.requireCapability(auth.CapLayoutDelete), s.requireCSRF, s.requireScope("write")).Delete("/layouts/{id}", s.deleteLayout)
			dashboard.With(s.requireCapability(auth.CapPlaylistRead), s.requireScope("read")).Get("/playlists/{id}", s.getPlaylist)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write")).Post("/playlists", s.createPlaylist)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Patch("/playlists/{id}", s.updatePlaylist)
			dashboard.With(s.requireCapability(auth.CapPlaylistDelete), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Delete("/playlists/{id}", s.deletePlaylist)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Post("/playlists/{id}/duplicate", s.duplicatePlaylist)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Post("/playlists/{id}/items", s.addPlaylistItem)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Put("/playlists/{id}/items/bulk", s.bulkUpdatePlaylistItems)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Patch("/playlists/{id}/items/{itemId}", s.updatePlaylistItem)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Delete("/playlists/{id}/items/{itemId}", s.deletePlaylistItem)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Put("/playlists/{id}/items/order", s.reorderPlaylistItems)
			dashboard.With(s.requireCapability(auth.CapPlaylistEdit), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Put("/playlists/{id}/tag-rule", s.setPlaylistTagRule)
			dashboard.With(s.requireCapability(auth.CapPlaylistPublish), s.requireCSRF, s.requireScope("write"), s.refuseManagedPlaylist).Post("/playlists/{id}/publish", s.publishPlaylist)
			if s.campaigns != nil {
				dashboard.With(s.requireCapability(auth.CapCampaignRead), s.requireScope("read")).Get("/campaigns", s.listCampaigns)
				dashboard.With(s.requireCapability(auth.CapCampaignRead), s.requireScope("read")).Get("/campaigns/{id}", s.getCampaign)
				dashboard.With(s.requireCapability(auth.CapCampaignRead), s.requireScope("read")).Get("/campaigns/{id}/preflight", s.preflightCampaign)
				dashboard.With(s.requireCapability(auth.CapCampaignRead), s.requireScope("read")).Get("/campaigns/{id}/releases", s.listCampaignReleases)
				dashboard.With(s.requireCapability(auth.CapCampaignEdit), s.requireCSRF, s.requireScope("write")).Post("/campaigns", s.createCampaign)
				dashboard.With(s.requireCapability(auth.CapCampaignEdit), s.requireCSRF, s.requireScope("write")).Patch("/campaigns/{id}/draft", s.updateCampaignDraft)
				dashboard.With(s.requireCapability(auth.CapCampaignEdit), s.requireCSRF, s.requireScope("write")).Post("/campaigns/{id}/releases/{releaseId}/restore", s.restoreCampaignRelease)
				dashboard.With(s.requireCapability(auth.CapCampaignPublish), s.requireCSRF, s.requireScope("write")).Post("/campaigns/{id}/publish", s.publishCampaign)
				dashboard.With(s.requireCapability(auth.CapCampaignEdit), s.requireCSRF, s.requireScope("write")).Delete("/campaigns/{id}", s.archiveCampaign)
			}
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/playlist-assignment", s.getPlaylistAssignment)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/playback-plan", s.getPlaybackPlan)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/playback-agenda", s.getPlaybackAgenda)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Put("/screens/{id}/playlist-assignment", s.assignPlaylist)
			dashboard.With(s.requireCapability(auth.CapScreenAssign), s.requireCSRF, s.requireScope("write")).Delete("/screens/{id}/playlist-assignment", s.unassignPlaylist)
			dashboard.With(s.requireAnyCapability(auth.CapMediaEdit, auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Patch("/assets/{id}", s.updateAsset)
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Post("/assets/websites", s.createWebsite)
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Patch("/assets/{id}/website", s.updateWebsite)
			// Widgets — renderable visual content.
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Post("/widgets", s.createWidget)
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Post("/widgets/compile-preview", s.compileWidgetPreview)
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Put("/widgets/{id}/preview-image", s.updateWidgetPreviewImage)
			dashboard.With(s.requireAnyCapability(auth.CapWidgetRead, auth.CapDataSourceRead, auth.CapPlaylistRead, auth.CapLayoutRead, auth.CapMediaRead), s.requireScope("read")).Get("/provider-catalog", s.providerCatalog)
			dashboard.With(s.requireAnyCapability(auth.CapWidgetRead, auth.CapDataSourceRead, auth.CapPlaylistRead, auth.CapLayoutRead, auth.CapMediaRead), s.requireScope("read")).Get("/content-definitions", s.contentDefinitions)
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Patch("/widgets/{id}", s.updateWidget)
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Post("/widgets/{id}/duplicate", s.duplicateWidget)
			dashboard.With(s.requireCapability(auth.CapWidgetEdit), s.requireCSRF, s.requireScope("write")).Post("/widgets/{id}/editable-copy", s.editableCopyOfWidget)
			// Data Sources — reusable non-visual data connections.
			dashboard.With(s.requireCapability(auth.CapDataSourceRead), s.requireScope("read")).Get("/data-sources", s.listDataSources)
			dashboard.With(s.requireCapability(auth.CapDataSourceRead), s.requireScope("read")).Get("/data-sources/{id}", s.getDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceRead), s.requireScope("read")).Get("/data-sources/{id}/preview", s.previewSavedDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceRead), s.requireScope("read")).Get("/data-sources/{id}/diagnostics", s.dataSourceDiagnostics)
			dashboard.With(s.requireCapability(auth.CapDataSourceEdit), s.operationsRateLimit, s.requireScope("read")).Get("/data-sources/{id}/inspect", s.inspectSavedDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceEdit), s.requireCSRF, s.requireScope("write")).Post("/data-sources", s.createDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceEdit), s.requireCSRF, s.requireScope("write")).Patch("/data-sources/{id}", s.updateDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceEdit), s.requireCSRF, s.requireScope("write")).Post("/data-sources/{id}/duplicate", s.duplicateDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceManage), s.requireCSRF, s.requireScope("write")).Delete("/data-sources/{id}", s.deleteDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceEdit), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/data-sources/{provider}/preview", s.previewDataSource)
			dashboard.With(s.requireCapability(auth.CapDataSourceEdit), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/data-sources/{provider}/inspect", s.inspectDataSource)
			dashboard.With(s.requireAnyCapability(auth.CapMediaDelete, auth.CapWidgetDelete), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Delete("/assets/{id}", s.deleteAsset)
			dashboard.With(s.requireCapability(auth.CapMediaEdit), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Post("/assets/{id}/retry", s.retryAsset)
			dashboard.With(s.requireCapability(auth.CapMediaUpload), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Post("/uploads", s.createUpload)
			dashboard.With(s.requireScope("read")).Head("/uploads/{id}", s.headUpload)
			dashboard.With(s.requireCapability(auth.CapMediaUpload), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Patch("/uploads/{id}", s.patchUpload)
			dashboard.With(s.requireCapability(auth.CapMediaUpload), s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Post("/uploads/{id}/complete", s.completeUpload)
			dashboard.With(s.requireCSRF, s.blockDuringBackup, s.requireScope("write")).Delete("/uploads/{id}", s.cancelUpload)
			dashboard.With(s.requireCapability(auth.CapSystemManage), s.requireScope("read")).Get("/system/media-diagnostics", s.mediaDiagnostics)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.installRateLimit, s.requireScope("read")).Get("/install/options", s.playerSetupOptions)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.installRateLimit, s.requireScope("read")).Get("/install/native/{id}", s.playerSetupArtifact)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireScope("read")).Get("/install/prepare", s.setupPlayerPreparation)
			dashboard.With(s.requireCapability(auth.CapPlayerReleases), s.operationsRateLimit, s.requireCSRF, s.blockDuringBackup, s.requireScope("admin")).Post("/install/prepare", s.prepareSetupPlayer)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireScope("read")).Get("/screens/pairing/pending", s.listPendingPairings)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireCSRF, s.requireScope("write"), s.browserBoundary).Post("/screens/browser", s.createBrowserSlot)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireScope("read")).Get("/screens/{id}/browser", s.getBrowserSlot)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireCSRF, s.requireScope("admin"), s.browserBoundary).Put("/screens/{id}/browser/recovery", s.setBrowserRecovery)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.codeRateLimit, s.requireScope("write")).Post("/screens/pairing/resolve", s.resolvePairing)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireCSRF, s.requireScope("admin")).Post("/screens/pairing/{id}/approve", s.approvePairing)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireCSRF, s.requireScope("admin")).Post("/screens/pairing/{id}/reject", s.rejectPairing)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Patch("/screens/{id}", s.updateScreen)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/screens/{id}/disable", s.disableScreen)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/screens/{id}/enable", s.enableScreen)
			dashboard.With(s.requireCapability(auth.CapScreenPair), s.requireCSRF, s.requireScope("admin")).Post("/screens/{id}/revoke", s.revokeScreen)
			dashboard.With(s.requireCapability(auth.CapScreenRead), s.requireScope("read")).Get("/screens/{id}/commands", s.listScreenCommands)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.operationsRateLimit, s.requireCSRF, s.requireScope("write")).Post("/screens/{id}/commands", s.createPlayerCommand)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Post("/screens/{id}/commands/{commandId}/cancel", s.cancelPlayerCommand)
			dashboard.With(s.requireCapability(auth.CapScreenManage), s.requireCSRF, s.requireScope("write")).Put("/screens/{id}/power-assist", s.confirmPowerAssist)
		})
		// Plugin routes come last so every one of them can be checked against
		// the core routes already registered above.
		s.mountPluginRoutes(api)
	})
	r.Handle("/player", web.PlayerHandler())
	r.Handle("/player/*", web.PlayerHandler())
	r.Handle("/*", web.Handler())
	return r
}
