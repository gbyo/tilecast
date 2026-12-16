import Foundation
import Observation

/// Native media intake for the connected server.
///
/// Studio asks with `system/media-intake`; the app shows Apple's own
/// pickers, uploads what the person chose with the native API credential,
/// and tells Studio only how it ended. Studio stays the product interface
/// for browsing, organizing, and publishing the media.
///
/// The coordinator holds no product data: an item is a file name, a byte
/// count, and a state. It never sends file bytes, a path, or a credential
/// to Studio, and it removes every temporary copy when an intake ends, the
/// server changes, or the person signs out.
@MainActor
@Observable
public final class MediaIntakeCoordinator {
    public enum Phase: Equatable, Sendable {
        case idle
        /// The system picker is up.
        case choosing
        /// Files are being copied and uploaded.
        case transferring
        /// Every upload ended. The progress sheet waits for Done.
        case finished
    }

    public enum ItemState: Equatable, Sendable {
        case preparing
        case uploading
        /// The server accepted the file and is inspecting or encoding it.
        case processing(fraction: Double?)
        case completed
        case failed(MediaUploadError)
        case cancelled
        /// The system ended the app's time before this file finished. The
        /// staged copy and the server's session are kept for `resume()`.
        case interrupted

        var isSettled: Bool {
            switch self {
            case .completed, .failed, .cancelled, .interrupted: true
            default: false
            }
        }
    }

    public struct Item: Identifiable, Equatable, Sendable {
        public var id = UUID()
        /// Nil until the file is copied. A picked file's name is display text only.
        public var name: String?
        public var state: ItemState = .preparing
        public var sentBytes: Int64 = 0
        public var totalBytes: Int64 = 0
        /// The server accepted every byte and finalized the upload.
        public var isUploaded = false

        public var fraction: Double {
            totalBytes > 0 ? min(1, Double(sentBytes) / Double(totalBytes)) : 0
        }
    }

    public private(set) var phase: Phase = .idle
    /// The request Studio made, while an intake is active. It says which
    /// media kinds the picker offers.
    public private(set) var request: MediaIntakeRequest?
    /// The sheet that owns the picker and progress UI.
    public private(set) var requestContext: NativeBridgeProtocol.Context?
    public private(set) var items: [Item] = []
    /// The system accepted the transfer as continued processing, so it
    /// keeps running for a while after the person leaves the app.
    public private(set) var continuesInBackground = false
    /// Lets a transfer continue in the background. The app sets it.
    @ObservationIgnored public var continuedProcessing: (any ContinuedProcessing)?
    /// The Studio drop zone a drag from another app is over, while Studio
    /// has armed it. The app places its drop target over it.
    public private(set) var dropTarget: MediaDropTarget?
    /// The page whose drop zone is armed.
    public private(set) var dropContext: NativeBridgeProtocol.Context?
    @ObservationIgnored private var dropStart: (@MainActor (MediaIntakeRequest) -> Bool)?
    @ObservationIgnored private var dropReport: (@MainActor (String) async -> Void)?
    @ObservationIgnored private var dropExpiry: Task<Void, Never>?
    @ObservationIgnored private let dropArmTimeout: Duration

    @ObservationIgnored private let staging: MediaStaging
    @ObservationIgnored private let makeUploader: @Sendable (NativeAuthSession) -> MediaUploader
    @ObservationIgnored private let pollInterval: Duration
    @ObservationIgnored private let maximumPolls: Int
    @ObservationIgnored private weak var bridge: StudioBridge?
    @ObservationIgnored private var auth: NativeAuthSession?
    /// The owner of new intakes, read when one starts: a sign-in after
    /// attaching changes the account partition.
    @ObservationIgnored private var owner: @MainActor () -> UploadOwner? = { nil }
    @ObservationIgnored private var journal: CheckpointJournal?
    @ObservationIgnored private var interruption = InterruptionFlag()
    @ObservationIgnored private var backgroundTask: (any ContinuedProcessingTask)?
    @ObservationIgnored private var transfer: Task<Void, Never>?
    @ObservationIgnored private var directory: URL?
    @ObservationIgnored private var userCancelled = false
    @ObservationIgnored private var activeReport: (@MainActor (String, MediaIntakeOutcome, Int) async -> Void)?
    /// Incremented whenever an intake ends, so a transfer that is still
    /// unwinding cannot change what a newer intake shows.
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var sessionGeneration = 0
    /// Tells Studio how an intake ended. Tests replace it to see the result.
    @ObservationIgnored var report: @MainActor (_ requestID: String, MediaIntakeOutcome, _ uploadedCount: Int) async -> Void = { _, _, _ in }

    public init(
        staging: MediaStaging = MediaStaging(),
        pollInterval: Duration = .milliseconds(1500),
        maximumPolls: Int = 120,
        dropArmTimeout: Duration = .seconds(8),
        makeUploader: @escaping @Sendable (NativeAuthSession) -> MediaUploader = { MediaUploader(client: $0.makeClient()) }
    ) {
        self.staging = staging
        self.pollInterval = pollInterval
        self.maximumPolls = maximumPolls
        self.dropArmTimeout = dropArmTimeout
        self.makeUploader = makeUploader
    }

    /// Removes media an earlier run of the app left behind, except
    /// interrupted intakes that can still resume for an owner `keeps`
    /// accepts. Call once at launch, before any intake can start.
    public func sweepStaging(keeping keeps: (UploadOwner) -> Bool = { _ in false }) {
        staging.sweep(keeping: keeps)
    }

    /// Removes every interrupted intake of a server the app no longer has.
    public func removeIntakes(forServer serverID: UUID) {
        if auth?.key.serverID == serverID { reset() }
        staging.remove(serverID: serverID)
    }

    // MARK: Connection

    /// Connects the coordinator to the main Studio page of the connected
    /// server, and to that server's native credential.
    ///
    /// `owner` names the server, installation, and account the credential
    /// belongs to. Intakes are checkpointed for it, and an intake of the
    /// same owner that the system interrupted is offered again here.
    func attach(bridge: StudioBridge, auth: NativeAuthSession, owner: @escaping @MainActor () -> UploadOwner? = { nil }) {
        sessionGeneration += 1
        reset(keepingInterrupted: true)
        self.bridge = bridge
        self.auth = auth
        self.owner = owner
        report = { [weak bridge] requestID, outcome, count in
            await bridge?.sendMediaIntakeCompleted(requestID: requestID, outcome: outcome, uploadedCount: count)
        }
        bridge.isMediaIntakeAvailable = { [weak self] in self?.canBegin ?? false }
        bridge.onMediaIntake = { [weak self] request in self?.begin(request) ?? false }
        bridge.onMediaDropTarget = { [weak self, weak bridge] target in
            guard let self, let bridge else { return false }
            let session = self.sessionGeneration
            let document = bridge.documentGeneration
            return self.armDrop(target, context: .main, onDisarmed: { [weak self, weak bridge] id in
                guard let self, self.sessionGeneration == session, bridge?.documentGeneration == document else { return }
                await self.report(id, .cancelled, 0)
            }) { [weak self] request in self?.begin(request) ?? false }
        }
        offerInterrupted()
    }

    /// The secondary page shares the same coordinator and credential. A
    /// prewarmed page without a visible presentation cannot start a picker.
    func attachPresentation(bridge: StudioBridge, currentPresentation: @escaping @MainActor () -> String?) {
        bridge.isMediaIntakeAvailable = { [weak self] in
            currentPresentation() != nil && self?.canBegin == true
        }
        let start: @MainActor (MediaIntakeRequest) -> Bool = { [weak self, weak bridge] request in
            guard let self, let bridge, let id = currentPresentation(),
                  self.begin(request, context: .presentation) else { return false }
            let document = bridge.documentGeneration
            let notifyMain = self.activeReport
            let session = self.sessionGeneration
            self.activeReport = { [weak self, weak bridge] requestID, outcome, count in
                guard self?.sessionGeneration == session else { return }
                // The reusable page may already show a different route.
                if currentPresentation() == id, let bridge, bridge.documentGeneration == document {
                    await bridge.sendMediaIntakeCompleted(requestID: requestID, outcome: outcome, uploadedCount: count)
                }
                // Main Studio owns a separate query cache.
                if count > 0 { await notifyMain?(requestID, outcome, count) }
            }
            return true
        }
        bridge.onMediaIntake = start
        bridge.onMediaDropTarget = { [weak self, weak bridge] target in
            guard let self, let bridge, let presentation = currentPresentation() else { return false }
            let session = self.sessionGeneration
            let document = bridge.documentGeneration
            return self.armDrop(target, context: .presentation, onDisarmed: { [weak self, weak bridge] id in
                guard self?.sessionGeneration == session, currentPresentation() == presentation,
                      let bridge, bridge.documentGeneration == document else { return }
                await bridge.sendMediaIntakeCompleted(requestID: id, outcome: .cancelled, uploadedCount: 0)
            }, start: start)
        }
    }

    func endPresentation(reportPartial: Bool) {
        if dropContext == .presentation { disarmDrop() }
        guard requestContext == .presentation else { return }
        reset(concludingFirst: reportPartial && phase == .transferring)
    }

    /// Ends any intake without a word to Studio, and removes its temporary
    /// files: the server changed.
    /// An intake the system already interrupted stays on disk, and is
    /// offered again when this server is back.
    public func detach() {
        sessionGeneration += 1
        reset(keepingInterrupted: true)
        bridge = nil
        auth = nil
        owner = { nil }
    }

    /// Ends any intake and removes its temporary files, interrupted ones
    /// included, but stays connected: the person signed out, and may sign
    /// in again to the same server, possibly as someone else.
    public func cancelActive() {
        sessionGeneration += 1
        reset()
        if let serverID = auth?.key.serverID { staging.remove(serverID: serverID) }
    }

    /// Whether an intake can start now: it needs the native credential, so
    /// a server released before native API access keeps Studio's uploader.
    public var canBegin: Bool {
        phase == .idle && auth?.storesCredential == true
    }

    // MARK: Choosing

    func begin(_ request: MediaIntakeRequest, context: NativeBridgeProtocol.Context = .main) -> Bool {
        guard canBegin else { return false }
        let generation = bridge?.documentGeneration
        let session = sessionGeneration
        let report = report
        activeReport = { [weak self, weak bridge = self.bridge] id, outcome, count in
            guard self?.sessionGeneration == session, bridge?.documentGeneration == generation else { return }
            await report(id, outcome, count)
        }
        self.request = request
        requestContext = context
        userCancelled = false
        items = []
        phase = .choosing
        return true
    }

    /// Starts an intake from a native view, with the same pickers, upload
    /// and progress sheet as an intake Studio asks for. When Studio has
    /// loaded, it refreshes its media lists as it does for its own intake.
    /// `finished` gets the number of uploaded files.
    public func beginNative(folderID: UUID? = nil, finished: @escaping @MainActor (Int) -> Void) -> Bool {
        let request = MediaIntakeRequest(requestID: "native-" + UUID().uuidString.lowercased(), folderID: folderID)
        guard begin(request) else { return false }
        let studio = activeReport
        activeReport = { id, outcome, count in
            await studio?(id, outcome, count)
            finished(count)
        }
        return true
    }

    /// The person closed the picker without choosing anything.
    public func pickerCancelled() {
        guard phase == .choosing else { return }
        conclude(outcomeIfNothingUploaded: .cancelled)
    }

    /// The picker could not produce a selection.
    public func pickerFailed() {
        guard phase == .choosing else { return }
        conclude(outcomeIfNothingUploaded: .failed)
    }

    /// The person chose these items. Nothing is copied or uploaded until now.
    public func startTransfer(_ sources: [any MediaIntakeSource]) {
        guard phase == .choosing, let auth else { return }
        guard !sources.isEmpty else { return pickerCancelled() }
        items = sources.map { _ in Item() }
        phase = .transferring
        interruption = InterruptionFlag()
        beginContinuedProcessing()
        let uploader = makeUploader(auth)
        let generation = generation
        transfer = Task { [weak self] in
            await withTaskCancellationHandler {
                defer { sources.forEach { $0.discard() } }
                await self?.run(sources, uploader: uploader, generation: generation)
            } onCancel: {
                sources.forEach { $0.discard() }
            }
        }
    }

    // MARK: Drops

    /// Studio armed a drop zone: a drag from another app is over it. The
    /// target goes away when the drag leaves it, when it ends, or after a
    /// few seconds without the drag reaching it.
    func armDrop(_ target: MediaDropTarget, context: NativeBridgeProtocol.Context, onDisarmed: @escaping @MainActor (String) async -> Void = { _ in }, start: @escaping @MainActor (MediaIntakeRequest) -> Bool) -> Bool {
        guard canBegin else { return false }
        disarmDrop()
        dropTarget = target
        dropContext = context
        dropStart = start
        dropReport = onDisarmed
        let timeout = dropArmTimeout
        dropExpiry = Task { [weak self] in
            try? await Task.sleep(for: timeout)
            guard !Task.isCancelled else { return }
            self?.disarmDrop()
        }
        return true
    }

    /// The drag reached the drop target.
    public func dropEntered() {
        dropExpiry?.cancel()
        dropExpiry = nil
    }

    /// The drag left the drop target or ended without a drop.
    public func dropExited() {
        disarmDrop()
    }

    /// Whether a drop now would start an intake. Check before loading the
    /// dropped items.
    public var canAcceptDrop: Bool { dropTarget != nil && canBegin }

    /// Takes a drop on the armed target: one intake for Studio's request,
    /// into the folder Studio chose. Returns false when nothing is armed.
    public func acceptDrop(_ sources: [any MediaIntakeSource]) -> Bool {
        guard canAcceptDrop, let target = dropTarget, let start = dropStart else { return false }
        guard !sources.isEmpty, start(target.request) else {
            disarmDrop()
            return false
        }
        disarmDrop(reportCancellation: false)
        startTransfer(sources)
        return true
    }

    public func disarmDrop(reportCancellation: Bool = true) {
        let id = dropTarget?.request.requestID
        let report = dropReport
        dropExpiry?.cancel()
        dropExpiry = nil
        dropTarget = nil
        dropContext = nil
        dropStart = nil
        dropReport = nil
        if reportCancellation, let id, let report {
            Task { await report(id) }
        }
    }

    // MARK: Transfer

    /// Stages every file first, then uploads them in order. Staging first
    /// means a provider's file is copied while it is still readable, and an
    /// interrupted upload can resume from the staged copies.
    private func run(_ sources: [any MediaIntakeSource], uploader: MediaUploader, generation: Int) async {
        let directory: URL
        do {
            directory = try staging.makeDirectory()
        } catch {
            guard generation == self.generation else { return }
            for index in items.indices { items[index].state = .failed(.unreadable) }
            return finishTransfer()
        }
        self.directory = directory
        // Reserve checkpoint positions before copying. Unstaged items are
        // not resumable, and each successful copy becomes durable immediately.
        if let owner = owner(), let request {
            let journal = CheckpointJournal(UploadCheckpoint(
                owner: owner, requestID: request.requestID, folderID: request.folderID,
                createdAt: .now,
                items: items.map { _ in
                    .init(displayName: "Media", storedName: nil, size: 0, mimeType: "", state: .failed)
                }
            ), directory: directory, staging: staging)
            self.journal = journal
            do { try journal.persist() } catch {
                for index in items.indices { items[index].state = .failed(error) }
                return finishTransfer()
            }
        }
        var files: [Int: MediaIntakeFile] = [:]
        for (index, source) in sources.enumerated() {
            guard generation == self.generation else { return }
            if Task.isCancelled || journal?.hasWriteFailure == true {
                items[index].state = Task.isCancelled ? .cancelled : .failed(.insufficientStorage)
                continue
            }
            do {
                let file = try await source.materialize(into: directory, staging: staging)
                guard generation == self.generation else {
                    try? FileManager.default.removeItem(at: file.url)
                    return
                }
                items[index].name = file.displayName
                items[index].totalBytes = file.size
                do {
                    try journal?.update(index) {
                        $0 = .init(displayName: file.displayName, storedName: file.url.lastPathComponent,
                                   size: file.size, mimeType: file.mimeType, state: .pending)
                    }
                    files[index] = file
                } catch {
                    items[index].state = .failed(error)
                    try? FileManager.default.removeItem(at: file.url)
                }
            } catch {
                guard generation == self.generation else { return }
                items[index].state = Task.isCancelled ? .cancelled : .failed(.unreadable)
            }
            reportBackgroundProgress()
        }
        guard generation == self.generation else { return }
        await upload(files, uploader: uploader, generation: generation)
    }

    /// Uploads staged files and records each step in the checkpoint.
    private func upload(_ files: [Int: MediaIntakeFile], uploader: MediaUploader, generation: Int) async {
        let folderID = request?.folderID
        let interruption = interruption
        let journal = journal
        var mediaIDs: [Int: UUID] = [:]
        for index in files.keys.sorted() {
            guard generation == self.generation, let file = files[index] else { return }
            if journal?.hasWriteFailure == true && !userCancelled {
                items[index].state = .interrupted
                continue
            }
            if Task.isCancelled {
                settle(index, file: file, as: interruption.isSet ? .failure(.interrupted) : .failure(.cancelled))
                continue
            }
            items[index].state = .uploading
            let itemID = items[index].id
            let resumeFrom = journal?.checkpoint.items[index].sessionID
            let result: Result<UploadedMedia, MediaUploadError>
            do throws(MediaUploadError) {
                let coordinator = self
                result = .success(try await uploader.upload(
                    file,
                    folderID: folderID,
                    resuming: resumeFrom,
                    progress: { sent in Task { @MainActor in coordinator.progress(itemID, sent) } },
                    isInterrupted: { interruption.isSet },
                    step: { (step) throws(MediaUploadError) in
                        if let journal { try journal.record(step, at: index) }
                    }
                ))
            } catch {
                result = .failure(error)
            }
            guard generation == self.generation else { return }
            // A journal failure stops the entire intake. The last durable
            // session can be inspected on resume; do not discard its file.
            if journal?.hasWriteFailure == true && !userCancelled {
                items[index].state = .interrupted
                continue
            }
            settle(index, file: file, as: result)
            if items[index].isUploaded, case .success(let uploaded) = result, let assetID = uploaded.assetID {
                mediaIDs[index] = assetID
            }
        }
        guard generation == self.generation else { return }
        finishTransfer()
        await followProcessing(mediaIDs, uploader: uploader, generation: generation)
    }

    /// Records how one file ended. Its staged copy goes unless the system
    /// interrupted it, in which case the copy waits for `resume()`.
    private func settle(_ index: Int, file: MediaIntakeFile, as result: Result<UploadedMedia, MediaUploadError>) {
        do {
            switch result {
            case .success(let uploaded):
                try journal?.update(index) {
                    $0.state = .uploaded
                    $0.assetID = uploaded.assetID
                }
                items[index].sentBytes = file.size
                items[index].isUploaded = true
                items[index].state = uploaded.assetID == nil ? .completed : .processing(fraction: nil)
            case .failure(.interrupted):
                items[index].state = .interrupted
                return
            case .failure(let error):
                try journal?.update(index) { $0.state = error == .cancelled ? .cancelled : .failed }
                items[index].state = error == .cancelled ? .cancelled : .failed(error)
            }
        } catch {
            if !userCancelled {
                items[index].state = .interrupted
                return
            }
            items[index].state = .cancelled
        }
        try? FileManager.default.removeItem(at: file.url)
        reportBackgroundProgress()
    }

    /// Every file settled: tells Studio, ends the background time, and keeps
    /// staging only for files the system interrupted.
    private func finishTransfer() {
        let interrupted = items.contains { $0.state == .interrupted }
        if !interrupted { removeStaging() }
        endContinuedProcessing(success: !userCancelled && !items.isEmpty && items.allSatisfy(\.isUploaded))
        conclude(outcomeIfNothingUploaded: userCancelled || interrupted ? .cancelled : .failed)
    }

    // MARK: Interruption and resuming

    /// Whether `resume()` can continue files the system interrupted.
    public var canResume: Bool {
        phase == .finished && journal != nil && items.contains { $0.state == .interrupted } && auth?.storesCredential == true
    }

    /// Continues the files the system interrupted, from where the server
    /// says each one stopped. Call in response to the person.
    public func resume() {
        guard canResume, let auth, let journal, let directory else { return }
        // Do not start network requests while the journal cannot be written.
        do { try journal.persist() } catch { return }
        let checkpoint = journal.checkpoint
        var files: [Int: MediaIntakeFile] = [:]
        for index in items.indices where items[index].state == .interrupted {
            let saved = checkpoint.items[index]
            guard let url = staging.stagedURL(saved.storedName, in: directory) else {
                items[index].state = .failed(.unreadable)
                continue
            }
            files[index] = MediaIntakeFile(displayName: saved.displayName, url: url, size: saved.size, mimeType: saved.mimeType)
            items[index].state = .preparing
        }
        phase = .transferring
        userCancelled = false
        interruption = InterruptionFlag()
        beginContinuedProcessing()
        let uploader = makeUploader(auth)
        let generation = generation
        transfer = Task { [weak self] in
            await self?.upload(files, uploader: uploader, generation: generation)
        }
    }

    /// The system ended the background time: stop sending and keep what
    /// resuming needs.
    func interruptForSystem() {
        guard phase == .transferring else { return }
        interruption.set()
        transfer?.cancel()
    }

    /// Shows an interrupted intake of this owner from an earlier run, so
    /// the person can resume it or discard it. Ones of a different account
    /// on this server are removed. The host calls it again once a sign-in
    /// completes.
    public func offerInterrupted() {
        guard phase == .idle, let owner = owner(), auth?.storesCredential == true else { return }
        var restored = false
        for (directory, checkpoint) in staging.resumableIntakes() where checkpoint.owner.serverID == owner.serverID {
            guard checkpoint.owner == owner, !checkpoint.isExpired(at: .now) else {
                staging.remove(directory)
                continue
            }
            guard !restored else { continue }
            restored = true
            self.directory = directory
            journal = CheckpointJournal(checkpoint, directory: directory, staging: staging)
            let session = sessionGeneration
            let report = report
            activeReport = { [weak self] id, outcome, count in
                guard self?.sessionGeneration == session else { return }
                await report(id, outcome, count)
            }
            request = MediaIntakeRequest(requestID: checkpoint.requestID, folderID: checkpoint.folderID)
            requestContext = .main
            items = checkpoint.items.map { saved in
                var item = Item()
                item.name = saved.displayName
                item.totalBytes = saved.size
                switch saved.state {
                case .pending, .sending, .finalizing: item.state = .interrupted
                case .uploaded:
                    item.state = .completed
                    item.isUploaded = true
                    item.sentBytes = saved.size
                case .failed: item.state = .failed(.unreadable)
                case .cancelled: item.state = .cancelled
                }
                return item
            }
            phase = .finished
        }
    }

    private func beginContinuedProcessing() {
        endContinuedProcessing(success: false)
        let session = sessionGeneration
        backgroundTask = continuedProcessing?.begin(fileCount: items.count) { [weak self] in
            guard let self, self.sessionGeneration == session else { return }
            self.interruptForSystem()
        }
        continuesInBackground = backgroundTask != nil
        reportBackgroundProgress()
    }

    private func reportBackgroundProgress() {
        guard let backgroundTask else { return }
        let total = items.reduce(Int64(0)) { $0 + $1.totalBytes }
        let sent = items.reduce(Int64(0)) { $0 + ($1.isUploaded ? $1.totalBytes : $1.sentBytes) }
        let settled = items.filter { $0.state.isSettled || $0.isUploaded }.count
        backgroundTask.report(completedBytes: sent, totalBytes: total, completedFiles: settled, totalFiles: items.count)
    }

    private func endContinuedProcessing(success: Bool) {
        backgroundTask?.end(success: success)
        backgroundTask = nil
        continuesInBackground = false
    }

    private func progress(_ id: UUID, _ sent: Int64) {
        guard let index = items.firstIndex(where: { $0.id == id }), items[index].state == .uploading else { return }
        items[index].sentBytes = sent
        reportBackgroundProgress()
    }

    /// Shows how the server is processing what it accepted, until it settles.
    /// This is display only: the intake already ended, and Studio owns the
    /// library. Any unreadable status settles the item as uploaded.
    private func followProcessing(_ mediaIDs: [Int: UUID], uploader: MediaUploader, generation: Int) async {
        var pending = mediaIDs
        var polls = 0
        while !pending.isEmpty, polls < maximumPolls, !Task.isCancelled, phase == .finished, generation == self.generation {
            try? await Task.sleep(for: pollInterval)
            for (index, assetID) in pending {
                let state = await uploader.processingState(of: assetID)
                guard generation == self.generation, index < items.count else { return }
                switch state {
                case .processing(let fraction): items[index].state = .processing(fraction: fraction)
                case .ready, .unknown:
                    items[index].state = .completed
                    pending[index] = nil
                case .failed:
                    items[index].state = .failed(.processingFailed)
                    pending[index] = nil
                }
            }
            polls += 1
        }
        guard generation == self.generation else { return }
        for index in pending.keys where index < items.count && !items[index].state.isSettled { items[index].state = .completed }
    }

    /// Tells Studio how the intake ended, once, and moves the sheet to its
    /// finished state.
    private func conclude(outcomeIfNothingUploaded: MediaIntakeOutcome) {
        guard let request else { return }
        let uploaded = items.filter(\.isUploaded).count
        let outcome: MediaIntakeOutcome
        if uploaded == 0 {
            outcome = outcomeIfNothingUploaded
        } else if uploaded == items.count {
            outcome = .completed
        } else {
            outcome = .partial
        }
        let report = activeReport
        Task { await report?(request.requestID, outcome, uploaded) }
        if items.isEmpty {
            // The picker ended with no selection: there is no sheet to keep.
            reset()
        } else {
            phase = .finished
        }
    }

    // MARK: Ending

    /// Cancel while files are transferring. What already reached the server
    /// stays there; the session in flight is cancelled.
    public func cancel() {
        guard phase == .transferring else { return }
        userCancelled = true
        transfer?.cancel()
    }

    /// The person is done with the sheet. Anything still transferring is
    /// cancelled first, and every temporary file is removed.
    public func dismiss() {
        switch phase {
        case .idle: break
        case .choosing: pickerCancelled()
        case .transferring:
            // Concluding happens when the cancelled transfer unwinds; the
            // sheet closes at once, and the state is cleared below.
            userCancelled = true
            transfer?.cancel()
            reset(concludingFirst: true)
        case .finished:
            discardInterrupted()
            reset()
        }
    }

    /// The person chose not to resume: end the sessions the server keeps
    /// for the interrupted files. Best effort.
    private func discardInterrupted() {
        guard let auth, let checkpoint = journal?.checkpoint else { return }
        let sessions = checkpoint.items.filter(\.state.isOpen).compactMap(\.sessionID)
        guard !sessions.isEmpty else { return }
        let uploader = makeUploader(auth)
        Task.detached {
            for id in sessions { await uploader.abandon(sessionID: id) }
        }
    }

    private func reset(concludingFirst: Bool = false, keepingInterrupted: Bool = false) {
        if concludingFirst, let request {
            let uploaded = items.filter(\.isUploaded).count
            let report = activeReport
            let outcome: MediaIntakeOutcome = uploaded == 0 ? .cancelled : (uploaded == items.count ? .completed : .partial)
            Task { await report?(request.requestID, outcome, uploaded) }
        }
        generation += 1
        transfer?.cancel()
        transfer = nil
        disarmDrop(reportCancellation: false)
        endContinuedProcessing(success: false)
        let interrupted = phase == .finished && items.contains { $0.state == .interrupted }
        if keepingInterrupted && interrupted {
            // Its files and checkpoint stay for the next time this owner attaches.
            directory = nil
        } else {
            removeStaging()
        }
        journal = nil
        request = nil
        requestContext = nil
        activeReport = nil
        items = []
        phase = .idle
        userCancelled = false
    }

    private func removeStaging() {
        if let directory { staging.remove(directory) }
        directory = nil
    }
}
