import Foundation
import Observation

/// Native presentations for one main Studio page.
///
/// Studio owns the content; the app owns the presentation. The main page
/// asks for a presentation with `presentation/open`. The coordinator shows
/// it in the one cached `PresentationPage` and publishes `presentation`,
/// which the app target presents as a native sheet whose chrome comes only
/// from Studio's descriptor. Nothing here knows what a presentation shows.
///
/// Booting a second Studio frontend is the expensive part, so:
/// - the page is prewarmed as soon as signed-in Studio that supports
///   presentations is running in the main page;
/// - it is reused: each presentation changes its route through the bridge,
///   and the presentation id gives each one fresh content and chrome;
/// - it is the first thing given up under memory pressure, and only while
///   no sheet shows it.
///
/// It lives and dies with its main page, so a presentation page from one
/// server can never serve another. Sign-out discards it too.
@MainActor
@Observable
public final class PresentationCoordinator {
    public enum ContentState: Equatable, Sendable {
        /// The page is booting, or has not shown this presentation yet.
        case loading
        case ready
        case failed(PresentationFailure)
    }

    /// The presentation on screen, or nil. Its chrome starts from the
    /// request alone, so nothing from an earlier presentation carries over.
    public private(set) var presentation: NativePresentation? {
        didSet {
            if oldValue?.id != presentation?.id { onPresentationChange?(presentation?.id) }
        }
    }
    /// The presentation on screen changed or ended.
    @ObservationIgnored var onPresentationChange: (@MainActor (String?) -> Void)?
    public private(set) var contentState: ContentState = .loading
    /// The one cached presentation page, when one exists.
    public private(set) var page: PresentationPage?
    /// Events for the sheet, delivered in order.
    public private(set) var pendingEvents: [StudioPageEvent] = []

    @ObservationIgnored var makePage: @MainActor () -> PresentationPage
    /// How many pages this coordinator built.
    @ObservationIgnored private(set) var pagesBuilt = 0
    @ObservationIgnored private weak var mainBridge: StudioBridge?
    @ObservationIgnored private var isClosed = false
    @ObservationIgnored var onPageCreated: (@MainActor (StudioBridge) -> Void)?
    @ObservationIgnored var onPresentationEnded: (@MainActor (_ reportPartial: Bool) -> Void)?
    /// The presentation whose sheet is on screen, from its appearance until
    /// its dismissal animation ends. The sheet and a newer one must never
    /// show the one page together.
    @ObservationIgnored private var visibleSheetID: String?
    /// A presentation that waits for the previous sheet to go away.
    @ObservationIgnored private var queued: NativePresentation?
    /// A presentation a native surface opened while the main page was not
    /// ready yet. Its sheet shows the loader until Studio negotiates.
    @ObservationIgnored private var awaitingMainPage: NativePresentation?
    /// Presentations a native surface opened. No Studio page waits for
    /// their end, so it is reported to the app instead.
    @ObservationIgnored private var nativeOrigin: Set<String> = []
    /// A presentation a native surface opened ended. Native views read
    /// again, because the presentation may have changed something.
    @ObservationIgnored public var onNativePresentationEnded: (@MainActor (String) -> Void)?
    @ObservationIgnored private var leavingFallback: Task<Void, Never>?
    /// The main document that opened the presentation. A result never
    /// reaches another document.
    @ObservationIgnored private var openingDocument: Int?
    @ObservationIgnored private var readinessTimeout: Task<Void, Never>?
    /// How long a presentation may load before it shows an error.
    @ObservationIgnored var readinessLimit: Duration = .seconds(20)
    /// How long a dismissed sheet may take to report that it went away.
    @ObservationIgnored var leavingLimit: Duration = .seconds(2)

    /// Where a presentation page's alerts show.
    @ObservationIgnored public let alerts: NativeAlertCenter
    /// Where a presentation page's QR scan runs.
    @ObservationIgnored public let scanners: QRScanCenter

    init(mainBridge: StudioBridge, alerts: NativeAlertCenter, scanners: QRScanCenter, makePage: @escaping @MainActor () -> PresentationPage) {
        self.mainBridge = mainBridge
        self.alerts = alerts
        self.scanners = scanners
        self.makePage = makePage
        mainBridge.onPresentationOpen = { [weak self] request in self?.open(request) ?? .refused }
        mainBridge.onStateChange = { [weak self] in self?.mainStudioChanged() }
    }

    /// The main page's Studio negotiated presentations.
    private var mainStudioSupportsPresentations: Bool {
        guard !isClosed, let mainBridge else { return false }
        return mainBridge.isFrontendReady && mainBridge.frontendCapabilities.nativePresentations
    }

    /// Studio publishes navigation only from its signed-in chrome, so a
    /// catalog means the session is healthy.
    private var canPrewarm: Bool {
        mainStudioSupportsPresentations && mainBridge?.navigation.isAvailable == true
    }

    private func mainStudioChanged() {
        if let waiting = awaitingMainPage, presentation?.id == waiting.id, mainStudioSupportsPresentations {
            awaitingMainPage = nil
            begin(waiting)
            return
        }
        if canPrewarm {
            prewarm()
        } else if presentation == nil {
            // Signed out, a new document, or an older Studio.
            discardPage()
        }
    }

    /// Boots the presentation page before anything asks for it.
    public func prewarm() {
        guard canPrewarm, page == nil else { return }
        buildPage()
    }

    @discardableResult
    private func buildPage() -> PresentationPage {
        let page = makePage()
        page.bridge.alerts = alerts
        page.bridge.scanners = scanners
        pagesBuilt += 1
        page.onEvent = { [weak self, weak page] event in
            guard let self, let page else { return }
            self.handle(event, from: page)
        }
        page.bridge.onPresentationComplete = { [weak self, weak page] id, value in
            guard let self, let page, page === self.page else { return false }
            return self.complete(presentationID: id, value: value)
        }
        self.page = page
        onPageCreated?(page.bridge)
        page.start()
        return page
    }

    /// Accepts a presentation when Studio in the main page supports them and
    /// none is showing. Studio shows its own dialog when this refuses, but
    /// not when it is busy: a sheet is already in front of Studio.
    func open(_ request: NativePresentation) -> PresentationOpenDecision {
        guard mainStudioSupportsPresentations, PresentationPaths.isPresentationPath(request.path) else { return .refused }
        guard presentation == nil, queued == nil else { return .busy }
        if visibleSheetID != nil {
            // The last sheet is still animating away and still shows the
            // page. The new one waits for it.
            queued = request
            return .accepted
        }
        begin(request)
        return .accepted
    }

    /// Opens a presentation that a native surface asked for, at a path the
    /// Server reported, for example Watch Live from a native screen. The
    /// sheet shows at once with its loader. When the main page has not
    /// negotiated presentations yet, the request waits for it: the host
    /// starts the page, and the readiness limit still applies. Returns false
    /// when another presentation shows or the path is not a presentation.
    @discardableResult
    public func openFromNative(path: String, title: String) -> Bool {
        guard !isClosed, PresentationPaths.isPresentationPath(path),
              presentation == nil, queued == nil, visibleSheetID == nil else { return false }
        let request = NativePresentation(id: "native-\(UUID().uuidString)", path: path,
                                         header: PresentationHeader(title: title, navigation: .close))
        nativeOrigin.insert(request.id)
        if mainStudioSupportsPresentations {
            begin(request)
        } else {
            awaitingMainPage = request
            presentation = request
            contentState = .loading
            startReadinessTimeout(for: request.id)
        }
        return true
    }

    private func begin(_ request: NativePresentation) {
        presentation = request
        contentState = .loading
        pendingEvents.removeAll()
        openingDocument = mainBridge?.documentGeneration
        startReadinessTimeout(for: request.id)
        let page: PresentationPage
        if let existing = self.page, !existing.isFailed {
            page = existing
        } else {
            discardPage()
            page = buildPage()
        }
        // A booting page shows the request when it reports ready.
        if page.phase == .ready { show(request, in: page) }
    }

    private func show(_ request: NativePresentation, in page: PresentationPage) {
        Task { [weak self] in
            let accepted = await page.bridge.send(
                NativeBridgeProtocol.presentationShow(
                    presentationID: request.id,
                    path: request.path,
                    input: request.input,
                    resultType: request.resultType
                )
            )
            guard let self, self.presentation?.id == request.id, page === self.page else { return }
            self.readinessTimeout?.cancel()
            self.contentState = accepted ? .ready : .failed(.refused)
        }
    }

    /// A page that never reports ready, or a Studio that never answers,
    /// must not leave a loader on screen forever.
    private func startReadinessTimeout(for id: String) {
        readinessTimeout?.cancel()
        let limit = readinessLimit
        readinessTimeout = Task { [weak self] in
            try? await Task.sleep(for: limit)
            guard !Task.isCancelled, let self, self.presentation?.id == id, self.contentState == .loading else { return }
            self.contentState = .failed(.unavailable)
        }
    }

    /// The sheet for this presentation is on screen.
    public func sheetDidAppear(presentationID: String) {
        visibleSheetID = presentationID
    }

    /// The sheet finished going away. A presentation that waited for it
    /// shows now.
    public func sheetDidDisappear(presentationID: String) {
        guard visibleSheetID == presentationID else { return }
        sheetLeft()
    }

    private func sheetLeft() {
        visibleSheetID = nil
        leavingFallback?.cancel()
        leavingFallback = nil
        guard presentation == nil, let next = queued else { return }
        queued = nil
        guard mainStudioSupportsPresentations else { return }
        begin(next)
    }

    private func handle(_ event: PresentationPageEvent, from page: PresentationPage) {
        guard page === self.page else { return }
        switch event {
        case .message(.ready):
            // The first ready of a booting page, or a new document after
            // Studio reloaded itself: either way it shows nothing yet.
            if let presentation { show(presentation, in: page) }
        case .message(.update(let update)):
            // A late update from an earlier presentation changes nothing.
            guard var current = presentation, current.id == update.presentationID else { return }
            if let header = update.header { current.header = header }
            if let size = update.size { current.size = size }
            if let isDismissible = update.isDismissible { current.isDismissible = isDismissible }
            presentation = current
        case .message(.close(let id)):
            guard presentation?.id == id else { return }
            end()
        case .message(.navigate(let id, let path)):
            guard presentation?.id == id, PresentationPaths.isStudioPath(path) else { return }
            end()
            relayNavigation(to: path)
        case .pageEvent(let pageEvent):
            if presentation != nil { pendingEvents.append(pageEvent) }
        case .failed:
            guard case .failed(let failure) = page.phase else { return }
            if presentation == nil { discardPage() } else { contentState = .failed(failure) }
        case .contentProcessTerminated:
            // A hidden page is simply rebuilt next time. A visible one
            // shows an error; the main Studio page is not affected.
            if presentation == nil { discardPage() } else { contentState = .failed(.contentProcessEnded) }
        }
    }

    /// Studio returned the result of the active presentation. Accepted once,
    /// only for a presentation opened for a result that shows its content.
    /// The app never reads the value.
    func complete(presentationID: String, value: JSONValue) -> Bool {
        guard let current = presentation, current.id == presentationID,
              let resultType = current.resultType, contentState == .ready else { return false }
        end(outcome: .completed(resultType: resultType, value: value))
        return true
    }

    /// The main page's router performs the navigation, so unsaved-change
    /// blockers apply. The app never loads a URL in the main page for it.
    private func relayNavigation(to path: String) {
        guard let mainBridge, mainStudioSupportsPresentations else { return }
        // The person asked to go to a Studio page: Studio comes to the front.
        mainBridge.navigation.revealStudio()
        Task { await mainBridge.send(NativeBridgeProtocol.openPath(path)) }
    }

    private func relayEnded(_ presentationID: String, outcome: PresentationOutcome) {
        guard let mainBridge, mainStudioSupportsPresentations,
              openingDocument == nil || openingDocument == mainBridge.documentGeneration else { return }
        // Only a Studio that asked for results reads one.
        let relayed: PresentationOutcome = if case .completed = outcome, !mainBridge.frontendCapabilities.presentationWorkflows {
            .completed(resultType: nil, value: nil)
        } else {
            outcome
        }
        Task { await mainBridge.send(NativeBridgeProtocol.presentationEnded(presentationID: presentationID, outcome: relayed)) }
    }

    /// The user chose a header action. The id is Studio's own.
    public func perform(actionID: String) {
        guard let presentation, let page, page.phase == .ready, contentState == .ready,
              presentation.header.permitsAction(actionID) else { return }
        Task {
            guard self.presentation?.id == presentation.id,
                  self.presentation?.header.permitsAction(actionID) == true else { return }
            await page.bridge.send(NativeBridgeProtocol.presentationAction(presentationID: presentation.id, actionID: actionID))
        }
    }

    /// The sheet went away, however it was dismissed. Pass the id the sheet
    /// showed, so a late dismissal cannot end a newer presentation.
    public func dismiss(presentationID: String? = nil) {
        guard presentationID == nil || presentationID == presentation?.id else { return }
        end()
    }

    /// The leading cancel control. A dismissible presentation goes away; a
    /// presentation with changes to confirm hears the cancel action.
    public func cancel(presentationID: String) {
        guard let current = presentation, current.id == presentationID else { return }
        if current.isDismissible || contentState != .ready {
            end()
        } else {
            perform(actionID: PresentationHeader.cancelActionID)
        }
    }

    private func end(outcome explicit: PresentationOutcome? = nil) {
        guard let ended = presentation else { return }
        let outcome = explicit ?? (contentState == .ready || contentState == .loading ? .cancelled : .failed)
        // contentState stays until the next open resets it, so the sheet
        // does not change its content while it animates away.
        presentation = nil
        readinessTimeout?.cancel()
        onPresentationEnded?(true)
        pendingEvents.removeAll()
        if visibleSheetID == ended.id {
            // Normally the sheet reports when it finished going away. If it
            // never does, a later presentation must not wait forever.
            leavingFallback?.cancel()
            let limit = leavingLimit
            leavingFallback = Task { [weak self] in
                try? await Task.sleep(for: limit)
                guard !Task.isCancelled, let self, self.visibleSheetID == ended.id else { return }
                self.sheetLeft()
            }
        }
        if awaitingMainPage?.id == ended.id { awaitingMainPage = nil }
        if nativeOrigin.remove(ended.id) != nil {
            // No Studio page opened it, so no Studio page waits for its end.
            onNativePresentationEnded?(ended.id)
        } else {
            // The presentation had its own query cache, so whatever it saved
            // is stale in the main page until Studio refetches. This is
            // generic: the app never knows what a presentation changed.
            relayEnded(ended.id, outcome: outcome)
        }
        // An alert the presentation asked for goes with it.
        alerts.withdraw(context: .presentation)
        // So does its scan: a result must never reach a newer presentation.
        scanners.withdraw(context: .presentation)
        page?.bridge.onFileExportInvalidated?()
        guard let page else { return }
        if page.phase == .ready {
            // Transient work in the page, such as a stream lease, ends now.
            Task { await page.bridge.send(NativeBridgeProtocol.presentationDismissed(presentationID: ended.id)) }
        } else if page.isFailed {
            discardPage()
        }
    }

    /// Rebuilds the page after a failure. The main page is untouched.
    public func retry() {
        guard let presentation else { return }
        if awaitingMainPage?.id == presentation.id {
            // Still waiting for the main page: wait again.
            contentState = .loading
            startReadinessTimeout(for: presentation.id)
            return
        }
        discardPage()
        contentState = .loading
        startReadinessTimeout(for: presentation.id)
        let page = buildPage()
        if page.phase == .ready { show(presentation, in: page) }
    }

    /// Gives up the cached page to free memory, unless a sheet shows it.
    public func handleMemoryWarning() {
        guard presentation == nil else { return }
        discardPage()
    }

    /// Ends any presentation and discards the page: sign-out, a new
    /// sign-in, or a closing main page.
    public func discard() {
        presentation = nil
        queued = nil
        awaitingMainPage = nil
        nativeOrigin.removeAll()
        openingDocument = nil
        readinessTimeout?.cancel()
        contentState = .loading
        pendingEvents.removeAll()
        discardPage()
    }

    func close() {
        isClosed = true
        discard()
    }

    public func takeEvents() -> [StudioPageEvent] {
        defer { pendingEvents.removeAll() }
        return pendingEvents
    }

    private func discardPage() {
        onPresentationEnded?(false)
        page?.close()
        page = nil
    }
}

extension PresentationPage {
    var isFailed: Bool {
        if case .failed = phase { true } else { false }
    }
}
