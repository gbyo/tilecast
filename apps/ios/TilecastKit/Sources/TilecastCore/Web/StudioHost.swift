import Foundation
import TilecastAPI
import Observation
import WebKit

/// What the app does when Studio needs a signed-in session.
public enum SignInStep: Equatable, Sendable {
    /// Show the Sign In control and wait: the user signed out explicitly.
    case waitForUser
    /// Open the system sign-in sheet.
    case presentBrowser
    /// The native credential started a new Studio session; Studio reloads.
    case signedIn
}

/// Owns the single main Studio page for the active server.
///
/// Only one main `StudioPage` exists at a time. Switching servers closes the
/// old page before the new one is built. Before any page loads, the host
/// re-reads the server's public installation identity: if the address now
/// serves a different installation, Studio is not loaded, so the old
/// installation's session cookie is never sent to it.
///
/// The host also owns the connected server's `NativeAuthSession`. It exists
/// only after the identity check passed, and it is bound to that profile,
/// installation, and address, so a native credential is never presented to
/// another installation.
@MainActor
@Observable
public final class StudioHost {
    public enum Connection: Equatable {
        case noServer
        case starting
        case verifying(ServerProfile)
        case unavailable(ServerProfile, InstallationIdentityError)
        case identityChanged(ServerProfile, found: InstallationIdentity)
        case connected(StudioPage)

        public static func == (lhs: Connection, rhs: Connection) -> Bool {
            switch (lhs, rhs) {
            case (.noServer, .noServer), (.starting, .starting): true
            case let (.verifying(a), .verifying(b)): a.id == b.id
            case let (.unavailable(a, x), .unavailable(b, y)): a.id == b.id && x == y
            case let (.identityChanged(a, x), .identityChanged(b, y)): a.id == b.id && x == y
            case let (.connected(a), .connected(b)): a === b
            default: false
            }
        }
    }

    public let directory: ServerDirectory
    public private(set) var connection: Connection
    /// The native API credential lifecycle for the connected server.
    public private(set) var nativeAuth: NativeAuthSession?
    /// What the app does for Studio's haptic and share requests. The app
    /// target fills it in; every Studio page of the host uses it.
    public let system = SystemIntegrationHandlers()
    /// Native media intake for the connected server.
    public let mediaIntake: MediaIntakeCoordinator
    public let fileExports = FileExportCoordinator()
    /// On-device search for the resources Studio shows. The app target
    /// provides it, because it writes with Core Spotlight.
    @ObservationIgnored public var searchIndex: ResourceSearchIndex?
    /// The destinations the app shows natively, given the native contracts
    /// a Server reports. The app target provides it: only the app knows its
    /// native views. Every other destination opens in Studio.
    @ObservationIgnored public var nativeDestinations: @MainActor (Set<String>) -> Set<String> = { _ in [] }
    /// Why the last deep link could not be opened, for the app to tell the
    /// person. Cleared by `dismissDeepLinkNotice()`.
    public private(set) var deepLinkNotice: DeepLinkNotice?

    @ObservationIgnored private let dataStores: any WebsiteDataStoreManaging
    @ObservationIgnored private let identityClient: any InstallationIdentityFetching
    @ObservationIgnored private let credentials: any NativeCredentialStore
    @ObservationIgnored private let sessionService: @Sendable (ServerAddress) -> any IOSSessionExchanging
    @ObservationIgnored private let serverNavigation: @Sendable (NativeAuthSession) async -> ServerNavigationResult
    @ObservationIgnored private let applicationName: String
    /// Incremented on every activation so a slow identity check for a
    /// server the user already left cannot build a page.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var navigationReadGeneration = 0
    @ObservationIgnored private var nativeAuthEvents: Task<Void, Never>?
    /// One auth actor per verified credential identity. Keeping it across
    /// page/server switches preserves refresh-token single-flight rotation.
    @ObservationIgnored private var authSessions: [NativeCredentialKey: NativeAuthSession] = [:]
    /// A deep link waiting for its installation's Studio to be ready.
    @ObservationIgnored private var pendingDeepLink: PendingDeepLink?
    /// Whether launch finished choosing a server, so a link that arrives
    /// during launch does not start a second connection.
    @ObservationIgnored private var hasStarted = false
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private var isDeliveringDeepLink = false
    /// Sends a validated path to a page's Studio. Tests replace it to see
    /// what the host delivers, and when.
    @ObservationIgnored var deepLinkDelivery: @MainActor (StudioPage, String) async -> Bool = { page, path in
        await page.bridge.openDeepLinkPath(path)
    }

    public init(
        directory: ServerDirectory,
        dataStores: any WebsiteDataStoreManaging,
        identityClient: any InstallationIdentityFetching,
        credentials: any NativeCredentialStore,
        sessionService: @escaping @Sendable (ServerAddress) -> any IOSSessionExchanging = { IOSSessionClient(address: $0) },
        serverNavigation: @escaping @Sendable (NativeAuthSession) async -> ServerNavigationResult = { await ServerNavigation.fetch(with: $0) },
        applicationName: String,
        mediaIntake: MediaIntakeCoordinator = MediaIntakeCoordinator(),
        now: @escaping @Sendable () -> Date = { .now }
    ) {
        self.mediaIntake = mediaIntake
        self.now = now
        self.directory = directory
        connection = directory.servers.isEmpty ? .noServer : .starting
        self.dataStores = dataStores
        self.identityClient = identityClient
        self.credentials = credentials
        self.sessionService = sessionService
        self.serverNavigation = serverNavigation
        self.applicationName = applicationName
        system.fileExport = { [weak self] command, bridge in
            guard let self, let page = self.page, !page.signInRequired,
                  (page.bridge === bridge || (page.presentations.page?.bridge === bridge && page.presentations.presentation != nil)) else { return false }
            return self.fileExports.handle(command, from: bridge)
        }
        system.fileExportSupported = { [weak fileExports = self.fileExports] in fileExports?.present != nil }
        system.withdrawFileExport = { [weak fileExports = self.fileExports] bridge in
            fileExports?.withdraw(from: bridge)
        }
    }

    public var page: StudioPage? {
        if case .connected(let page) = connection { page } else { nil }
    }

    /// The visible Studio page as the system integrations share it: Handoff,
    /// Quick Notes, and on-device search. Nil unless the page is ready and
    /// signed in, and unless Studio reported a path a deep link may open.
    /// Studio reports the path and the resource; the installation is the
    /// one the app verified for this page.
    public var resourceContext: StudioResourceContext? {
        guard let page, page.phase == .ready, !page.signInRequired, !page.isClosed,
              let profile = directory.server(withID: page.serverID),
              let path = page.bridge.navigation.path else { return nil }
        let navigation = page.bridge.navigation
        let title = navigation.activeDestinationID.flatMap { navigation.catalog?.destination(withID: $0)?.title } ?? profile.displayName
        return StudioResourceContext(installationID: profile.installationID, path: path, title: title, resource: navigation.resource)
    }

    /// Opens the directory's active server, if any.
    public func start() async {
        sweepOrphanedCredentials()
        mediaIntake.sweepStaging { [directory] owner in
            // An interrupted upload waits only for the same installation
            // and the same signed-in account.
            guard let profile = directory.server(withID: owner.serverID) else { return false }
            return profile.installationID == owner.installationID && profile.signedOutAt == nil && profile.searchPartition == owner.partition
        }
        fileExports.sweep()
        await sweepOrphanedDataStores()
        // A link that opened the app names the server to open.
        if let id = pendingDeepLink?.serverID ?? directory.activeServerID { await activate(id) } else { connection = .noServer }
        hasStarted = true
        deliverPendingDeepLink()
    }

    /// Makes `id` the active server and loads its Studio page.
    public func activate(_ id: UUID) async {
        guard let profile = directory.server(withID: id) else { return }
        if let page, page.serverID == id { return }
        // A link waits for its own server only. Opening another one ends it.
        if pendingDeepLink?.serverID != id { pendingDeepLink = nil }
        closePage()
        directory.activate(id)
        await connect(profile)
    }

    /// Retries verification and loading for the active server.
    public func retry() async {
        guard let profile = directory.activeServer else { return }
        closePage()
        await connect(profile)
    }

    /// Removes a server and deletes its website data. If it was active, the
    /// next server opens.
    public func remove(_ id: UUID) async {
        let wasActive = directory.activeServerID == id
        if pendingDeepLink?.serverID == id { pendingDeepLink = nil }
        // The grant is revoked only through a session whose installation was
        // verified in this connection; other credentials are deleted locally.
        if let nativeAuth, nativeAuth.key.serverID == id { await nativeAuth.signOut() }
        if wasActive { closePage() }
        discardAuthSessions(forServer: id)
        mediaIntake.removeIntakes(forServer: id)
        guard let removed = directory.remove(id) else { return }
        credentials.deleteRefreshTokens(forServer: removed.id)
        await removeDataStore(removed.websiteDataStoreID)
        guard wasActive else { return }
        if let next = directory.activeServer {
            directory.activate(next.id)
            await connect(next)
        } else {
            generation += 1
            connection = .noServer
        }
    }

    /// WebKit refuses to delete a store while a page still uses it, and a
    /// closed page can outlive its last SwiftUI view briefly. One delayed
    /// retry covers that; the launch sweep covers anything left after it.
    private func removeDataStore(_ identifier: UUID) async {
        do {
            try await dataStores.removeDataStore(for: identifier)
        } catch {
            try? await Task.sleep(for: .seconds(1))
            try? await dataStores.removeDataStore(for: identifier)
        }
    }

    /// Accepts the installation that now answers at a server's address. Its
    /// old website data is deleted first.
    public func trustNewInstallation(_ id: UUID, identity: InstallationIdentity) async throws(ServerDirectoryError) {
        closePage()
        discardAuthSessions(forServer: id)
        // Never sent anywhere: the address now belongs to another installation.
        credentials.deleteRefreshTokens(forServer: id)
        if let oldStore = try directory.rebind(id, to: identity) {
            await removeDataStore(oldStore)
        }
        if let profile = directory.server(withID: id) { await connect(profile) }
    }

    /// Saves the current Studio path so the next launch reopens it.
    public func recordState() {
        guard let page, page.hasStarted else { return }
        directory.recordStudioPath(page.currentStudioPath, for: page.serverID)
    }

    /// Deletes native credentials no profile owns: a removed profile, an
    /// installation a profile was rebound away from, or a Keychain item
    /// that outlived an earlier installation of the app.
    public func sweepOrphanedCredentials() {
        guard !directory.loadFailed else { return }
        credentials.deleteRefreshTokens(except: directory.knownCredentialKeys)
    }

    /// Deletes data stores no profile references, for example after the app
    /// ended between removing a profile and deleting its store.
    public func sweepOrphanedDataStores() async {
        guard !directory.loadFailed else { return }
        let known = directory.knownDataStoreIDs
        for identifier in await dataStores.existingDataStoreIdentifiers() where !known.contains(identifier) {
            try? await dataStores.removeDataStore(for: identifier)
        }
    }

    private func connect(_ profile: ServerProfile) async {
        generation += 1
        let attempt = generation
        connection = .verifying(profile)
        let result: Result<InstallationIdentity, InstallationIdentityError>
        do {
            result = .success(try await identityClient.identity(at: profile.address))
        } catch {
            result = .failure(error)
        }
        guard attempt == generation, let current = directory.server(withID: profile.id) else { return }

        switch result {
        case .failure(let error):
            connection = .unavailable(current, error)
        case .success(let identity) where identity.installationID != current.installationID:
            connection = .identityChanged(current, found: identity)
        case .success:
            let page = StudioPage(
                profile: current,
                dataStore: dataStores.dataStore(for: current.websiteDataStoreID),
                applicationName: applicationName,
                system: system
            )
            let key = NativeCredentialKey(profile: current)
            let auth: NativeAuthSession
            if let existing = authSessions[key], existing.address == current.address {
                auth = existing
            } else {
                auth = NativeAuthSession(
                    key: key,
                    address: current.address,
                    exchanger: sessionService(current.address),
                    store: credentials
                )
                authSessions[key] = auth
            }
            page.bridge.onSignedOut = { [weak self, weak page] in
                if let self, let page { self.studioSignedOut(page) }
            }
            page.bridge.onNavigationState = { [weak self, weak page] state in
                page?.find.mainPageNavigated(to: state.path)
                guard let self, let page, page === self.page, !page.signInRequired else { return }
                self.searchIndex?.pageReported(serverID: page.serverID, state: state)
            }
            nativeAuth = auth
            watch(auth, page: page)
            mediaIntake.attach(bridge: page.bridge, auth: auth) { [weak self] in
                guard let self, let profile = self.directory.server(withID: current.id),
                      profile.installationID == current.installationID,
                      let partition = self.directory.searchPartition(for: profile.id) else { return nil }
                return UploadOwner(serverID: profile.id, installationID: profile.installationID, partition: partition)
            }
            page.presentations.onPageCreated = { [weak page, weak mediaIntake = self.mediaIntake] bridge in
                mediaIntake?.attachPresentation(bridge: bridge) { [weak page, weak bridge] in
                    guard let page, let bridge, page.presentations.page?.bridge === bridge else { return nil }
                    return page.presentations.presentation?.id
                }
            }
            page.presentations.onPresentationEnded = { [weak mediaIntake = self.mediaIntake] reportPartial in
                mediaIntake?.endPresentation(reportPartial: reportPartial)
            }
            let pageReadinessChange = page.bridge.onReadinessChange
            page.bridge.onReadinessChange = { [weak self] in
                pageReadinessChange?()
                self?.deliverPendingDeepLink()
            }
            page.bridge.navigation.requestStudioStart = { [weak self, weak page] id in
                guard let self, let page, page === self.page else { return }
                page.start(at: page.bridge.navigation.path(for: id))
            }
            connection = .connected(page)
            await startNavigation(page, auth: auth, attempt: attempt)
        }
    }

    /// Native navigation first: with a native credential, the Server's
    /// navigation document lets native views show before Studio loads, and
    /// Studio starts only for a Studio destination. Without a credential, an
    /// older Server, or a failed read, Studio starts at once and its own
    /// catalog drives navigation, as it did before the document existed.
    private func startNavigation(_ page: StudioPage, auth: NativeAuthSession, attempt: Int) async {
        if let profile = directory.server(withID: page.serverID), profile.signedOutAt == nil,
           await auth.hasCredential, attempt == generation, page === self.page {
            if await applyServerNavigation(to: page, auth: auth) {
                let navigation = page.bridge.navigation
                // A Studio destination was selected first: start Studio there.
                if navigation.nativeSelection == nil {
                    let selected = navigation.compactSelectedTab
                    if case .destination(let id) = selected {
                        page.start(at: navigation.path(for: id))
                    } else {
                        page.start()
                    }
                }
                deliverPendingDeepLink()
                return
            }
        }
        guard attempt == generation, page === self.page else { return }
        page.start()
    }

    /// Reads and applies the Server's navigation document. False when the
    /// Server has none, or the read failed.
    @discardableResult
    private func applyServerNavigation(to page: StudioPage, auth: NativeAuthSession) async -> Bool {
        navigationReadGeneration += 1
        let attempt = navigationReadGeneration
        let result = await serverNavigation(auth)
        guard attempt == navigationReadGeneration, page === self.page, auth === nativeAuth,
              !page.isClosed, !page.signInRequired,
              directory.server(withID: page.serverID)?.signedOutAt == nil else { return false }
        guard case .available(let navigation) = result else { return false }
        page.bridge.navigation.applyServer(navigation, nativeDestinations: nativeDestinations(navigation.features))
        if navigation.catalog.isEmpty { page.start() }
        return true
    }

    /// Reads the Server's navigation again, for example after sign-in or
    /// when the app returns to the foreground: a role change can add or
    /// remove destinations.
    public func refreshServerNavigation() async {
        guard let page, let auth = nativeAuth, !page.signInRequired,
              directory.server(withID: page.serverID)?.signedOutAt == nil,
              await auth.hasCredential, page === self.page, auth === nativeAuth,
              directory.server(withID: page.serverID)?.signedOutAt == nil else { return }
        await applyServerNavigation(to: page, auth: auth)
    }

    /// Check only after Studio is ready and the verified installation has a
    /// native credential. Permission and transport failures are advisory:
    /// ordinary users, offline servers and older APIs continue normally.
    public func serverUpdateRecommendation(appVersion: String) async -> ServerUpdateRecommendation? {
        guard let page, page.phase == .ready || page.bridge.navigation.serverNavigation != nil,
              !page.signInRequired,
              let auth = nativeAuth, let profile = directory.server(withID: page.serverID),
              await auth.hasCredential, !Task.isCancelled,
              page === self.page, auth === nativeAuth else { return nil }
        do {
            let output = try await auth.makeClient().systemStatus()
            guard case .ok(let ok) = output, case .json(let body) = ok.body,
                  !Task.isCancelled, page === self.page, auth === nativeAuth,
                  !page.signInRequired, !page.isClosed else { return nil }
            guard var recommendation = ServerUpdateRecommendation(serverID: profile.id,
                                                                  installationID: profile.installationID,
                                                                  serverVersion: body.data.tilecastVersion,
                                                                  appVersion: appVersion) else { return nil }
            if recommendation.hasSystemUpdates {
                recommendation.updatesPath = await updatesPath(auth)
                guard !Task.isCancelled, page === self.page, auth === nativeAuth else { return nil }
            }
            return recommendation
        } catch {
            return nil
        }
    }

    /// The Studio updates page that the Server names in its fleet
    /// projection. The app never builds a Studio route itself.
    private func updatesPath(_ auth: NativeAuthSession) async -> String? {
        guard case .ok(let ok) = try? await auth.makeClient().getOperationsFleet(),
              case .json(let body) = ok.body else { return nil }
        return body.data.updatesStudioPath
    }

    // MARK: Authentication

    /// Decides what happens when Studio reaches its sign-in page. After an
    /// explicit sign-out the app waits for the user. Otherwise a stored
    /// native credential starts a new Studio session without the browser,
    /// and anything else opens the system sign-in sheet.
    public func resumeSession(for page: StudioPage) async -> SignInStep {
        guard page === self.page, let profile = directory.server(withID: page.serverID) else { return .waitForUser }
        if profile.signedOutAt != nil { return .waitForUser }
        guard let auth = nativeAuth, await auth.hasCredential else { return .presentBrowser }
        let cookie: HTTPCookie
        do {
            cookie = try await auth.renewStudioSession()
        } catch {
            return .presentBrowser
        }
        guard page === self.page, !page.isClosed else { return .waitForUser }
        await page.websiteDataStore.httpCookieStore.setCookie(cookie)
        guard page === self.page, !page.isClosed else { return .waitForUser }
        page.resumeAfterSignIn()
        return .signedIn
    }

    /// Completes a system-browser sign-in whose callback already passed its
    /// state and issuer checks: redeems the code, keeps the native
    /// credential, imports the Studio cookie into only this server's data
    /// store, and reloads Studio.
    public func completeSignIn(code: String, verifier: String, for page: StudioPage) async throws(IOSSignInError) {
        guard page === self.page, !page.isClosed, let auth = nativeAuth else { throw .invalidCallback }
        let result: NativeSignInResult
        do {
            result = try await auth.completeSignIn(code: code, verifier: verifier)
        } catch .missingCookie {
            throw .missingCookie
        } catch .cancelled {
            throw .invalidCallback
        } catch {
            throw .serverRejected
        }
        guard page === self.page, !page.isClosed else { throw .invalidCallback }
        await page.websiteDataStore.httpCookieStore.setCookie(result.cookie)
        guard page === self.page, !page.isClosed else { throw .invalidCallback }
        directory.recordSignIn(page.serverID)
        page.resumeAfterSignIn()
        mediaIntake.offerInterrupted()
        Task { await refreshServerNavigation() }
    }

    /// Signs the app out of the active server: the native credential
    /// first, then Studio's own logout when Studio supports the request,
    /// then this server's session cookies. The local credential is deleted
    /// before waiting on Studio, so ending the app during the bridge wait
    /// still leaves the user signed out. Studio logout and remote
    /// revocation are best effort. Other website data stays.
    public func signOut() async {
        guard let page else { return }
        page.presentations.discard()
        endSessionScopedWork()
        directory.recordSignOut(page.serverID)
        // Withdraw the catalog before the first suspension during sign-out.
        page.bridge.navigation.applyServer(nil)
        if let nativeAuth, nativeAuth.key.serverID == page.serverID { await nativeAuth.signOut() }
        _ = await page.bridge.requestSignOut()
        guard page === self.page, !page.isClosed else { return }
        let cookies = page.websiteDataStore.httpCookieStore
        for cookie in await cookies.allCookies() where Self.cookie(cookie, belongsTo: page.address) {
            await cookies.deleteCookie(cookie)
        }
        guard page === self.page, !page.isClosed else { return }
        page.reload()
    }

    static func cookie(_ cookie: HTTPCookie, belongsTo address: ServerAddress) -> Bool {
        let domain = cookie.domain.hasPrefix(".") ? String(cookie.domain.dropFirst()) : cookie.domain
        return domain.lowercased() == address.host.lowercased()
    }

    /// Studio signed out by itself, from its account menu.
    func studioSignedOut(_ page: StudioPage) {
        guard page === self.page else { return }
        page.presentations.discard()
        endSessionScopedWork()
        directory.recordSignOut(page.serverID)
        page.bridge.navigation.applyServer(nil)
        if let nativeAuth { Task { await nativeAuth.signOut() } }
    }

    /// The server refused the native credential while Studio still looked
    /// signed in, for example after the grant was revoked from account
    /// security. The app authorization is over, so Studio signs out too.
    private func watch(_ auth: NativeAuthSession, page: StudioPage) {
        nativeAuthEvents?.cancel()
        nativeAuthEvents = Task { [weak self] in
            for await event in auth.events {
                guard let self, auth === self.nativeAuth, page === self.page else { return }
                switch event {
                case .authenticationLost:
                    self.navigationReadGeneration += 1
                    page.bridge.navigation.applyServer(nil)
                    guard !page.signInRequired else { continue }
                    page.presentations.discard()
                    endSessionScopedWork()
                    directory.recordSignOut(page.serverID)
                    // Studio shows its own sign-in; a page that never
                    // loaded starts now so it can.
                    if !page.hasStarted {
                        page.start()
                        continue
                    }
                    if await !page.bridge.requestSignOut(), page === self.page { page.reload() }
                }
            }
        }
    }

    /// What signing out ends: an upload that the credential authorized, a
    /// scan that the session owned, and a link that waited for the session
    /// it just lost. Temporary media is removed.
    private func endSessionScopedWork() {
        navigationReadGeneration += 1
        mediaIntake.cancelActive()
        fileExports.cancelReceiving()
        page?.scanners.withdrawAll()
        page?.maps.withdrawAll()
        pendingDeepLink = nil
    }

    // MARK: Deep links

    private struct PendingDeepLink {
        let id = UUID()
        let link: DeepLink
        let serverID: UUID
        let expiresAt: Date
    }

    /// How long a link waits for its Studio, for example while the person signs in.
    static let deepLinkLifetime: TimeInterval = 300

    public func dismissDeepLinkNotice() {
        deepLinkNotice = nil
    }

    /// Opens a URL the system gave the app. The OAuth callback and any
    /// other URL that does not ask to open something are ignored here.
    public func open(_ url: URL) async {
        switch DeepLink.parse(url) {
        case .notForOpening: return
        case .invalid: deepLinkNotice = .unopenable
        case .link(let link): await open(link)
        }
    }

    /// Opens a link in the installation it names: the one entry point for a
    /// URL, a notification, and an App Intent alike. It never contacts a
    /// server the app has no profile for, and it never adds one.
    ///
    /// The link waits until the installation's identity is verified and its
    /// main Studio page is signed in and ready. The path then reaches
    /// React Router through the bridge, so unsaved-change blockers apply.
    /// The page's URL is never loaded for it.
    public func open(_ link: DeepLink) async {
        guard let profile = directory.servers.first(where: { $0.installationID == link.installationID }) else {
            deepLinkNotice = .notConfigured
            return
        }
        deepLinkNotice = nil
        pendingDeepLink = PendingDeepLink(link: link, serverID: profile.id, expiresAt: now().addingTimeInterval(Self.deepLinkLifetime))
        // Launch chooses the server first, then delivers what waits.
        guard hasStarted else { return }
        if page?.serverID == profile.id {
            deliverPendingDeepLink()
        } else if case .verifying(let verifying) = connection, verifying.id == profile.id {
            // The connection in progress delivers it when Studio is ready.
        } else {
            await activate(profile.id)
            // The installation did not verify, or the server is unreachable.
            // The link does not wait on a page that will not come.
            if page == nil { pendingDeepLink = nil }
        }
    }

    /// Hands a waiting link to Studio when its page can take it.
    private func deliverPendingDeepLink() {
        guard let pending = pendingDeepLink, let page, page.serverID == pending.serverID else { return }
        guard pending.expiresAt > now() else {
            pendingDeepLink = nil
            return
        }
        if !page.hasStarted {
            // Studio never loaded: start it at the link's path. The page
            // keeps the path through sign-in.
            pendingDeepLink = nil
            page.bridge.navigation.revealStudio()
            page.start(at: pending.link.path)
            return
        }
        guard page.bridge.canReceiveDeepLink, !isDeliveringDeepLink else { return }
        page.bridge.navigation.revealStudio()
        isDeliveringDeepLink = true
        Task { [weak self, weak page] in
            // Studio may report ready a moment before its router listens.
            var accepted = false
            for attempt in 0..<10 {
                guard let page, !page.isClosed else { break }
                accepted = await self?.deepLinkDelivery(page, pending.link.path) ?? false
                if accepted { break }
                try? await Task.sleep(for: .milliseconds(200 * (attempt + 1)))
                guard self?.pendingDeepLink?.id == pending.id else { break }
            }
            guard let self else { return }
            isDeliveringDeepLink = false
            if pendingDeepLink?.id == pending.id {
                if accepted { pendingDeepLink = nil }
            } else {
                // A newer link arrived while this one was retrying; the guard
                // above kept it from starting its own delivery.
                deliverPendingDeepLink()
            }
        }
    }

    /// The native session of a configured server, for native work that
    /// does not open Studio, such as answering Apple Watch. It is the same
    /// session that Studio uses, so the refresh token keeps one
    /// single-flight rotation. A server without a stored credential, or
    /// whose address now answers as another installation, has none: the
    /// credential is sent only after the installation identity matches.
    /// Opens a Studio presentation that a native surface asked for, at a
    /// path the Server reported in an operations projection. Starts the
    /// main Studio page when it has not started, because the presentation
    /// page needs the Studio session it negotiates. Returns false when the
    /// path is not a presentation path, no server is connected, or another
    /// presentation shows.
    @discardableResult
    public func openPresentation(path: String, title: String, serverID: UUID, installationID: UUID) async -> Bool {
        guard case .connected(let page) = connection, page === self.page,
              page.serverID == serverID, let profile = directory.activeServer,
              profile.id == serverID, profile.installationID == installationID, profile.signedOutAt == nil,
              PresentationPaths.isPresentationPath(path), !page.isClosed else { return false }
        // Native navigation can be active for hours without a Studio cookie.
        // Establish the cookie before a cold WebKit boot, otherwise the main
        // page can redirect to sign-in and discard the pending presentation.
        if !page.hasStarted {
            guard let auth = nativeAuth, await auth.hasCredential else { return false }
            do {
                let cookie = try await auth.renewStudioSession()
                guard !Task.isCancelled, page === self.page, auth === nativeAuth, !page.isClosed else { return false }
                await page.websiteDataStore.httpCookieStore.setCookie(cookie)
                guard !Task.isCancelled, page === self.page, auth === nativeAuth, !page.isClosed else { return false }
            } catch {
                return false
            }
        }
        guard !Task.isCancelled, page === self.page,
              page.presentations.openFromNative(path: path, title: title) else { return false }
        if !page.hasStarted { page.start() }
        return true
    }

    public func nativeSession(forServer id: UUID, installationID: UUID) async -> NativeAuthSession? {
        guard let profile = directory.server(withID: id), profile.installationID == installationID,
              profile.signedOutAt == nil else { return nil }
        let key = NativeCredentialKey(profile: profile)
        if let existing = authSessions[key], existing.address == profile.address { return existing }
        guard (try? credentials.refreshToken(for: key)) != nil,
              let identity = try? await identityClient.identity(at: profile.address),
              identity.installationID == installationID,
              let current = directory.server(withID: id), current.address == profile.address,
              current.installationID == installationID else { return nil }
        if let existing = authSessions[key], existing.address == profile.address { return existing }
        let auth = NativeAuthSession(key: key, address: profile.address, exchanger: sessionService(profile.address), store: credentials)
        authSessions[key] = auth
        return auth
    }

    /// Whether a server has a stored native credential, without contacting it.
    public func hasNativeCredential(forServer id: UUID) -> Bool {
        guard let profile = directory.server(withID: id), profile.signedOutAt == nil else { return false }
        return (try? credentials.refreshToken(for: NativeCredentialKey(profile: profile))) != nil
    }

    private func discardAuthSessions(forServer id: UUID) {
        authSessions = authSessions.filter { $0.key.serverID != id }
    }

    private func closePage() {
        generation += 1
        nativeAuthEvents?.cancel()
        nativeAuthEvents = nil
        // A sign-in still redeeming its code can no longer complete: its
        // page is gone, so it must not store a credential.
        nativeAuth?.cancelPendingSignIn()
        nativeAuth = nil
        mediaIntake.detach()
        fileExports.cancelReceiving()
        guard let page else { return }
        if page.hasStarted { directory.recordStudioPath(page.currentStudioPath, for: page.serverID) }
        page.close()
        connection = .noServer
    }
}
