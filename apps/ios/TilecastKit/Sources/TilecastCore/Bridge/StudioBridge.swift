import Foundation
import WebKit

/// Where a script message came from, as WebKit reports it.
public struct BridgeSender: Equatable, Sendable {
    public var isMainFrame: Bool
    public var isPageWorld: Bool
    /// Nil when the frame's origin is not HTTP(S), for example an opaque
    /// `about:srcdoc` or `data:` frame.
    public var origin: WebOrigin?

    public init(isMainFrame: Bool, isPageWorld: Bool, origin: WebOrigin?) {
        self.isMainFrame = isMainFrame
        self.isPageWorld = isPageWorld
        self.origin = origin
    }
}

/// A message from the presentation page to the app.
public enum PresentationPageMessage: Equatable, Sendable {
    case ready
    case update(PresentationUpdate)
    case close(presentationID: String)
    case navigate(presentationID: String, path: String)
}

/// The app's answer to `presentation/open`.
enum PresentationOpenDecision: Equatable, Sendable {
    case accepted
    /// Another presentation shows or is still going away.
    case busy
    case refused
}

/// The versioned native bridge for one privileged Studio page.
///
/// This is the only code in the app that touches page scripting. Studio
/// calls the one message handler, `tilecastNative`; the app answers every
/// message and delivers its own messages through one Studio receiver
/// function, passing the message as an argument, never as script source.
///
/// The bridge is privileged, so it is narrow. It carries presentation,
/// navigation, and credential-free sign-out coordination only: never a
/// password, token, cookie, Keychain value, CSRF token, or file access. It
/// answers only the main frame of the configured server's origin, in the
/// page's own content world.
///
/// Each bridge belongs to one page and has that page's context. The main
/// Studio page's bridge publishes navigation, follows the auth lifecycle,
/// and opens presentations. The presentation page's bridge has its own
/// instance, handles only the presentation lifecycle, and is refused
/// everything else. The auxiliary page has no bridge.
@MainActor
public final class StudioBridge {
    public static let handlerName = "tilecastNative"

    public let context: NativeBridgeProtocol.Context
    /// The navigation Studio publishes, and the selection the app shows.
    /// A presentation bridge's model stays empty.
    public let navigation: NativeNavigationModel
    /// Studio finished its host integration in the current document.
    public private(set) var isFrontendReady = false
    /// What the current document's Studio reported it supports.
    public private(set) var frontendCapabilities = NativeBridgeProtocol.FrontendCapabilities()
    /// Called when Studio reports that it signed out. The message carries
    /// nothing; the owner decides what signing out means for the app.
    public var onSignedOut: (@MainActor () -> Void)?
    /// Main page: Studio reported a navigation state, after the model
    /// applied it. System integrations such as search read it here.
    public var onNavigationState: (@MainActor (NavigationState) -> Void)?
    /// Main page: Studio asks for a presentation. Studio shows its own
    /// dialog when the app refuses, unless the app is busy with another.
    var onPresentationOpen: (@MainActor (NativePresentation) -> PresentationOpenDecision)?
    /// Presentation page: Studio returns the result of its presentation.
    /// Returns whether the app accepted it.
    var onPresentationComplete: (@MainActor (_ presentationID: String, _ value: JSONValue) -> Bool)?
    /// Presentation page: its lifecycle and chrome messages.
    var onPresentationMessage: (@MainActor (PresentationPageMessage) -> Void)?
    /// Readiness, capabilities, or navigation availability changed.
    var onStateChange: (@MainActor () -> Void)?
    /// The same change, for the owner of the page: something that waits for
    /// Studio to be ready, such as a queued deep link, tries again.
    public var onReadinessChange: (@MainActor () -> Void)?
    /// Studio asks for standard system feedback. Both contexts.
    public var onHaptic: (@MainActor (HapticFeedback) -> Void)?
    /// Studio asks for the system share sheet. Returns whether the app
    /// presented it. Both contexts.
    public var onShare: (@MainActor (SystemShare) -> Bool)?
    /// Whether native media intake can start now: it needs a native
    /// credential for this server. Either attached Studio page.
    public var isMediaIntakeAvailable: (@MainActor () -> Bool)?
    /// The page asks to choose media natively. Returns whether the app
    /// began. Studio uses its own uploader when it did not.
    public var onMediaIntake: (@MainActor (MediaIntakeRequest) -> Bool)?
    /// Arms the native drop target over a Studio drop zone.
    public var onMediaDropTarget: (@MainActor (MediaDropTarget) -> Bool)?
    var onFileExport: (@MainActor (FileExportCommand) -> Bool)?
    var isFileExportSupported: (@MainActor () -> Bool)?
    var onFileExportInvalidated: (@MainActor () -> Void)?
    /// Where this page's alerts show. Both kinds of page may ask for one.
    weak var alerts: NativeAlertCenter?
    /// Whether the system camera can scan a QR code now. Both contexts.
    public var isQRScannerAvailable: (@MainActor () -> Bool)?
    /// The one scan for this server. Both kinds of page may ask for one.
    weak var scanners: QRScanCenter?
    /// The one native map the main page may present.
    weak var maps: SystemMapCenter?
    /// Main page: Studio answered `capture/prepare`. Returns whether a
    /// capture was waiting for this answer.
    var onCapturePrepared: (@MainActor (CapturePreparation) -> Bool)?

    let origin: WebOrigin
    private weak var page: WebPage?
    private var controller: WKUserContentController?
    /// Whether the current document negotiated since the last main-frame
    /// navigation started. A document that did not (an older Studio, or a
    /// page with no bridge support) must not inherit the previous
    /// document's navigation.
    private var negotiatedSinceNavigationStarted = true
    /// A result belongs to the document that initiated the operation.
    private(set) var documentGeneration = 0
    private(set) var routeGeneration = 0
    private var signOutWaiters: [UUID: CheckedContinuation<Bool, Never>] = [:]
    private var signOutTimeouts: [UUID: Task<Void, Never>] = [:]

    /// Studio's receiver. Static source; the message is an argument.
    static let receiverScript = """
        const receive = window.tilecastNativeReceiver;
        return typeof receive === "function" && receive(message) === true;
        """

    public init(origin: WebOrigin, context: NativeBridgeProtocol.Context = .main) {
        self.origin = origin
        self.context = context
        navigation = NativeNavigationModel()
        navigation.requestNavigation = { [weak self] id in
            Task { [weak self] in
                guard let self else { return }
                if await !self.send(NativeBridgeProtocol.navigationRequest(destinationID: id)) {
                    self.navigation.navigationRequestFailed(id)
                }
            }
        }
        navigation.requestBack = { [weak self] in
            Task { await self?.send(NativeBridgeProtocol.navigationBack()) }
        }
    }

    /// Registers the message handler on a configuration for the main Studio
    /// page. The controller holds the handler strongly; the handler holds
    /// the bridge weakly, so neither keeps the page alive.
    func install(into configuration: inout WebPage.Configuration) {
        let controller = WKUserContentController()
        controller.addScriptMessageHandler(StudioBridgeMessageHandler(bridge: self), contentWorld: .page, name: Self.handlerName)
        configuration.userContentController = controller
        self.controller = controller
    }

    func attach(to page: WebPage) {
        self.page = page
    }

    /// Removes the handler and forgets Studio's navigation. Call when the
    /// page closes or the server changes.
    func uninstall() {
        documentGeneration += 1
        onFileExportInvalidated?()
        controller?.removeScriptMessageHandler(forName: Self.handlerName, contentWorld: .page)
        controller = nil
        page = nil
        onSignedOut = nil
        onPresentationOpen = nil
        onPresentationMessage = nil
        onHaptic = nil
        onShare = nil
        isMediaIntakeAvailable = nil
        onMediaIntake = nil
        onMediaDropTarget = nil
        onFileExport = nil
        isFileExportSupported = nil
        onFileExportInvalidated = nil
        isQRScannerAvailable = nil
        maps?.withdraw(from: self)
        reset()
        onStateChange = nil
        onReadinessChange = nil
    }

    private func notifyStateChange() {
        onStateChange?()
        onReadinessChange?()
    }

    func invalidateDocumentOperations() {
        documentGeneration += 1
        onFileExportInvalidated?()
    }

    func mainFrameNavigationStarted() {
        invalidateDocumentOperations()
        negotiatedSinceNavigationStarted = false
        navigation.clearResourceContext()
        notifyStateChange()
        // An alert belongs to the document that asked for it.
        alerts?.withdraw(from: self)
        // So does a scan: a result must never reach a new document.
        scanners?.withdraw(from: self)
        // A map's opaque actions also belong to the document that supplied them.
        maps?.withdraw(from: self)
    }

    /// A new document replaced the old one.
    func mainFrameCommitted() {
        if !negotiatedSinceNavigationStarted {
            reset()
        } else {
            // An early config/get does not identify the sending document.
            // Preserve negotiated capabilities and catalog, but never publish
            // a path or resource that may belong to the replaced document.
            navigation.clearResourceContext()
            notifyStateChange()
        }
    }

    private func reset() {
        alerts?.withdraw(from: self)
        scanners?.withdraw(from: self)
        maps?.withdraw(from: self)
        isFrontendReady = false
        frontendCapabilities = .init()
        navigation.reset()
        finishSignOut(false)
        notifyStateChange()
    }

    /// Asks Studio to sign out with its own logout and waits until Studio
    /// reports that it did. Returns false at once when the current Studio
    /// does not support the request, and false after `timeout`, for
    /// example when the server cannot be reached.
    public func requestSignOut(timeout: Duration = .seconds(5)) async -> Bool {
        guard context == .main, isFrontendReady, frontendCapabilities.authLifecycle else { return false }
        let id = UUID()
        return await withCheckedContinuation { continuation in
            signOutWaiters[id] = continuation
            // Holds the bridge until this waiter resolves, so a send
            // failure or timeout here never resolves another caller.
            signOutTimeouts[id] = Task { @MainActor in
                if await !self.send(NativeBridgeProtocol.signOutRequest()) {
                    self.resolveSignOut(id, false)
                    return
                }
                try? await Task.sleep(for: timeout)
                self.resolveSignOut(id, false)
            }
        }
    }

    /// Resolves one waiter and stops its timeout. Resolving twice, or
    /// after finishSignOut, does nothing.
    private func resolveSignOut(_ id: UUID, _ signedOut: Bool) {
        guard let waiter = signOutWaiters.removeValue(forKey: id) else { return }
        signOutTimeouts.removeValue(forKey: id)?.cancel()
        waiter.resume(returning: signedOut)
    }

    private func finishSignOut(_ signedOut: Bool) {
        let waiters = signOutWaiters
        signOutWaiters.removeAll()
        let timeouts = signOutTimeouts
        signOutTimeouts.removeAll()
        for task in timeouts.values { task.cancel() }
        for waiter in waiters.values { waiter.resume(returning: signedOut) }
    }

    /// Answers one message from the page. Public for tests; WebKit calls it
    /// through the registered handler.
    public func reply(to body: Any?, from sender: BridgeSender) -> Any {
        replyValue(to: body, from: sender).foundation
    }

    func replyValue(to body: Any?, from sender: BridgeSender) -> JSONValue {
        guard sender.isMainFrame, sender.isPageWorld, sender.origin == origin else {
            return NativeBridgeProtocol.reply(id: nil, error: .forbidden)
        }
        switch NativeBridgeProtocol.decode(body) {
        case .unsupportedVersion:
            return NativeBridgeProtocol.reply(id: nil, error: .unsupportedVersion)
        case .unknownType(_, let id):
            return NativeBridgeProtocol.reply(id: id, error: .unknownType)
        case .malformed(let type, let id):
            // Studio falls back to its own sidebar when its catalog is
            // refused, so the app must stop showing the old one too.
            if type == "navigation/catalog", context == .main {
                navigation.apply(NavigationCatalog(groups: []))
                notifyStateChange()
            }
            return NativeBridgeProtocol.reply(id: id, error: .malformed)
        case .accept(let message, let id):
            // Each page may send only its own context's messages: the
            // presentation page never publishes navigation or owns the auth
            // lifecycle, and the main page never drives a presentation.
            if let required = message.context, required != context {
                return NativeBridgeProtocol.reply(id: id, error: .forbidden)
            }
            switch message {
            case .configGet:
                negotiatedSinceNavigationStarted = true
                return NativeBridgeProtocol.reply(id: id, payload: NativeBridgeProtocol.configPayload(
                    context: context,
                    scannerAvailable: isQRScannerAvailable?() == true,
                    presentationMediaIntake: context == .presentation && isMediaIntakeAvailable != nil,
                    fileExport: isFileExportSupported?() == true
                ))
            case .frontendReady(let capabilities):
                isFrontendReady = true
                frontendCapabilities = capabilities
                notifyStateChange()
            case .authSignedOut:
                finishSignOut(true)
                onSignedOut?()
            case .navigationCatalog(let catalog):
                navigation.apply(catalog)
                notifyStateChange()
            case .navigationState(let state):
                if navigation.path != state.path { routeGeneration += 1 }
                navigation.apply(state)
                onNavigationState?(state)
            case .navigationChrome(let chrome):
                navigation.apply(chrome)
            case .presentationOpen(let presentation):
                guard isFrontendReady, frontendCapabilities.nativePresentations,
                      // Input and a result need a Studio that reads them.
                      frontendCapabilities.presentationWorkflows
                        || (presentation.input == nil && presentation.resultType == nil) else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
                switch onPresentationOpen?(presentation) ?? .refused {
                case .accepted: break
                case .busy: return NativeBridgeProtocol.reply(id: id, error: .unavailable, reason: .busy)
                case .refused: return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .systemHaptic(let feedback):
                // Studio may name a value a newer Studio invented. The app
                // accepts it and performs nothing.
                guard let onHaptic else { return NativeBridgeProtocol.reply(id: id, error: .unavailable) }
                if let feedback { onHaptic(feedback) }
            case .systemShare(let share):
                guard share.isPermitted(serverOrigin: origin), onShare?(share) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .mediaIntakeStatus:
                guard isFrontendReady, frontendCapabilities.nativeMediaIntake else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
                return NativeBridgeProtocol.reply(id: id, payload: ["available": .bool(isMediaIntakeAvailable?() == true)])
            case .mediaIntake(let request):
                guard isFrontendReady, frontendCapabilities.nativeMediaIntake, isMediaIntakeAvailable?() == true,
                      onMediaIntake?(request) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .mediaDropTarget(let target):
                guard isFrontendReady, frontendCapabilities.nativeMediaIntake, isMediaIntakeAvailable?() == true,
                      onMediaDropTarget?(target) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .fileExport(let command):
                guard isFrontendReady, isFileExportSupported?() == true, onFileExport?(command) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .alertPresent(let alert):
                guard isFrontendReady, frontendCapabilities.nativeAlerts,
                      alerts?.present(alert, from: self) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .alertCancel(let alertID):
                alerts?.withdraw(alertID: alertID, from: self)
            case .systemScanQR(let request):
                // Studio always handles the result, so only readiness gates
                // the request: a second scan, or no scanner, is unavailable,
                // and Studio keeps manual entry.
                guard isFrontendReady, scanners?.begin(request, from: self) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .systemMapPresent(let presentation):
                guard isFrontendReady, frontendCapabilities.systemMap,
                      maps?.present(presentation, from: self) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .systemMapDismiss(let mapID):
                maps?.dismiss(mapID: mapID, from: self)
            case .capturePrepared(let preparation):
                guard isFrontendReady, frontendCapabilities.fullPageCapture,
                      onCapturePrepared?(preparation) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            case .presentationReady:
                onPresentationMessage?(.ready)
            case .presentationUpdate(let update):
                onPresentationMessage?(.update(update))
            case .presentationClose(let presentationID):
                onPresentationMessage?(.close(presentationID: presentationID))
            case .presentationNavigate(let presentationID, let path):
                onPresentationMessage?(.navigate(presentationID: presentationID, path: path))
            case .presentationComplete(let presentationID, let value):
                guard onPresentationComplete?(presentationID, value.json) == true else {
                    return NativeBridgeProtocol.reply(id: id, error: .unavailable)
                }
            }
            return NativeBridgeProtocol.reply(id: id, payload: [:])
        }
    }

    /// Tells an attached page how native media intake ended, when its Studio
    /// negotiated the capability. Returns false when the page that asked no
    /// longer exists or never handled it: the result is simply dropped, and
    /// nothing is reloaded for it.
    @discardableResult
    public func sendMediaIntakeCompleted(requestID: String, outcome: MediaIntakeOutcome, uploadedCount: Int) async -> Bool {
        guard isFrontendReady, frontendCapabilities.nativeMediaIntake else { return false }
        return await send(NativeBridgeProtocol.mediaIntakeCompleted(requestID: requestID, outcome: outcome, uploadedCount: uploadedCount))
    }

    /// Tells the page that asked how its QR scan ended. Either page may
    /// have asked; Studio always handles the result, so only readiness
    /// gates the send. Returns false when the page is gone: a withdrawn
    /// scan's result is simply dropped.
    @discardableResult
    public func sendQRScanResult(requestID: String, outcome: QRScanOutcome) async -> Bool {
        guard isFrontendReady else { return false }
        return await send(NativeBridgeProtocol.qrScanResult(requestID: requestID, outcome: outcome))
    }

    @discardableResult
    public func sendSystemMapAction(mapID: String, actionID: String) async -> Bool {
        guard context == .main, isFrontendReady, frontendCapabilities.systemMap else { return false }
        return await send(NativeBridgeProtocol.systemMapAction(mapID: mapID, actionID: actionID))
    }

    @discardableResult
    public func sendSystemMapDismissed(mapID: String) async -> Bool {
        guard context == .main, isFrontendReady, frontendCapabilities.systemMap else { return false }
        return await send(NativeBridgeProtocol.systemMapDismissed(mapID: mapID))
    }

    /// Whether Studio in this page can lay itself out for a full-page
    /// capture: it reported the capability and shows its signed-in chrome.
    public var canCaptureFullPage: Bool {
        context == .main && isFrontendReady && frontendCapabilities.fullPageCapture && navigation.isAvailable
    }

    @discardableResult
    func sendCapturePrepare(captureID: String) async -> Bool {
        guard canCaptureFullPage else { return false }
        return await send(NativeBridgeProtocol.capturePrepare(captureID: captureID))
    }

    /// Sent even when Studio refused or the page changed: Studio ignores
    /// an end for a capture it is not in.
    @discardableResult
    func sendCaptureEnd(captureID: String) async -> Bool {
        guard context == .main, isFrontendReady, frontendCapabilities.fullPageCapture else { return false }
        return await send(NativeBridgeProtocol.captureEnd(captureID: captureID))
    }

    /// Whether Studio in this page can receive a deep link's path now: it
    /// finished its host integration, reported the capability, and shows its
    /// signed-in chrome (it published navigation).
    public var canReceiveDeepLink: Bool {
        context == .main && isFrontendReady && frontendCapabilities.deepLinks && navigation.isAvailable
    }

    /// Delivers a deep link's path to Studio's router. The path was validated
    /// by the resolver; it is validated again here, so nothing but an
    /// ordinary Studio path can leave the app. The router, not this call,
    /// decides whether the navigation happens: an unsaved-changes blocker can
    /// refuse it. Returns whether Studio accepted the message.
    @discardableResult
    public func openDeepLinkPath(_ path: String) async -> Bool {
        guard canReceiveDeepLink, DeepLinkPaths.isValid(path) else { return false }
        return await send(NativeBridgeProtocol.openPath(path))
    }

    /// Delivers a message to Studio's receiver. Returns whether Studio
    /// accepted it.
    @discardableResult
    func send(_ message: JSONValue) async -> Bool {
        guard isFrontendReady, let page else { return false }
        do {
            let result = try await page.callJavaScript(Self.receiverScript, arguments: ["message": message.foundation])
            return (result as? Bool) ?? false
        } catch {
            return false
        }
    }
}

/// The one script message handler. It resolves the sender and hands the
/// message to the bridge, which it references weakly.
final class StudioBridgeMessageHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var bridge: StudioBridge?

    @MainActor init(bridge: StudioBridge) {
        self.bridge = bridge
    }

    @MainActor
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        guard let bridge else {
            replyHandler(NativeBridgeProtocol.reply(id: nil, error: .unavailable).foundation, nil)
            return
        }
        let frame = message.frameInfo
        let origin = frame.securityOrigin
        let sender = BridgeSender(
            isMainFrame: frame.isMainFrame,
            isPageWorld: message.world == .page,
            origin: WebOrigin(scheme: origin.protocol, host: origin.host, port: origin.port)
        )
        replyHandler(bridge.reply(to: message.body, from: sender), nil)
    }
}
