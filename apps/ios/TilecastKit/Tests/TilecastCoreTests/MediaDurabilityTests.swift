import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

/// Stands in for `BGContinuedProcessingTask`: the test decides whether the
/// system accepts the work and when its time ends.
@MainActor
final class FakeContinuedProcessing: ContinuedProcessing {
    final class Task: ContinuedProcessingTask {
        var reports: [(bytes: Int64, total: Int64)] = []
        var ended: Bool?
        var endCount = 0

        func report(completedBytes: Int64, totalBytes: Int64, completedFiles: Int, totalFiles: Int) {
            reports.append((completedBytes, totalBytes))
        }

        func end(success: Bool) {
            ended = success
            endCount += 1
        }
    }

    var accepts = true
    var tasks: [Task] = []
    private var onExpire: (@MainActor () -> Void)?

    func begin(fileCount: Int, onExpire: @escaping @MainActor () -> Void) -> (any ContinuedProcessingTask)? {
        guard accepts else { return nil }
        self.onExpire = onExpire
        let task = Task()
        tasks.append(task)
        return task
    }

    func expire() { onExpire?() }
}

extension StubbedHTTPTests {
    @Suite struct ResumableUploadTests {
        let sessionServer = FakeSessionServer()
        let store = InMemoryCredentialStore()
        let upload = FakeUploadServer()
        let media = TemporaryMedia()
        let bytes = Data((0..<10).map { UInt8($0 + 65) })

        init() {
            StubProtocol.reset()
            let upload = upload
            StubProtocol.handler = { upload.handle($0) }
        }

        func uploader() async throws -> MediaUploader {
            let session = NativeAuthSession(
                key: NativeCredentialKey(serverID: UUID(), installationID: UUID()),
                address: address("signage.example.org"), exchanger: sessionServer, store: store
            )
            _ = try await session.completeSignIn(code: "c", verifier: "v")
            return MediaUploader(client: session.makeClient(transport: stubTransport()), chunkSize: 4, retry: .immediate)
        }

        func patchOffsets() -> [Int] {
            StubProtocol.requests.filter { $0.method == "PATCH" }.compactMap { Int($0.headers["Upload-Offset"] ?? "") }
        }

        @Test func anInterruptionKeepsTheSessionAndResumingContinuesAtTheServersOffset() async throws {
            let uploader = try await uploader()
            let file = try media.file(bytes: bytes)
            let steps = Locked<[UploadStep]>([])
            upload.failPatches(.pass, .status(400))

            await #expect(throws: MediaUploadError.interrupted) {
                try await uploader.upload(file, isInterrupted: { true }, step: { step in steps.mutate { $0.append(step) } })
            }
            #expect(steps.value == [.session(upload.sessionID.uuidString.lowercased())])
            #expect(!upload.cancelled, "the server keeps the session for the resume")

            steps.mutate { $0 = [] }
            let result = try await uploader.upload(file, resuming: upload.sessionID.uuidString, step: { step in steps.mutate { $0.append(step) } })

            #expect(result.assetID == upload.assetID)
            #expect(upload.sessionCount == 1, "no second session")
            #expect(patchOffsets() == [0, 4, 4, 8], "the resume starts where the server stopped")
            #expect(upload.uploaded == bytes)
            #expect(steps.value == [.finalizing])
            #expect(upload.completedCount == 1)
        }

        @Test func refusesToSendBytesWhenTheSessionCannotBeCheckpointed() async throws {
            let uploader = try await uploader()
            let file = try media.file(bytes: bytes)
            await #expect(throws: MediaUploadError.insufficientStorage) {
                try await uploader.upload(file, step: { _ throws(MediaUploadError) in throw .insufficientStorage })
            }
            #expect(upload.cancelled)
            #expect(patchOffsets().isEmpty)
            #expect(upload.completedCount == 0)
        }

        @Test func aFinalizedSessionIsAFinishedUploadAndIsNotCompletedAgain() async throws {
            let uploader = try await uploader()
            let file = try media.file(bytes: bytes)
            _ = try await uploader.upload(file)
            let requestsBefore = StubProtocol.requests.count

            let result = try await uploader.upload(file, resuming: upload.sessionID.uuidString)

            #expect(result == UploadedMedia(assetID: nil))
            #expect(upload.completedCount == 1)
            #expect(upload.sessionCount == 1)
            let after = StubProtocol.requests.dropFirst(requestsBefore).map(\.method)
            #expect(after == ["HEAD"], "only the session's status is read")
        }

        @Test func aSessionTheServerNoLongerHasStartsAgain() async throws {
            let uploader = try await uploader()
            let file = try media.file(bytes: bytes)
            let steps = Locked<[UploadStep]>([])

            let result = try await uploader.upload(file, resuming: UUID().uuidString, step: { step in steps.mutate { $0.append(step) } })

            #expect(result.assetID == upload.assetID)
            #expect(upload.sessionCount == 1)
            #expect(steps.value == [.session(upload.sessionID.uuidString.lowercased()), .finalizing])
            #expect(upload.uploaded == bytes)
        }

        @Test func aCancellationThatIsNotAnInterruptionStillEndsTheSession() async throws {
            let uploader = try await uploader()
            let file = try media.file(bytes: bytes)
            upload.failPatches(.status(400))
            await #expect(throws: MediaUploadError.rejected(status: 400)) {
                try await uploader.upload(file, isInterrupted: { false })
            }
            #expect(upload.cancelled)
        }
    }

    @MainActor
    @Suite struct DurableIntakeTests {
        let sessionServer = FakeSessionServer()
        let store = InMemoryCredentialStore()
        let upload = FakeUploadServer()
        let staging = MediaStaging(root: FileManager.default.temporaryDirectory.appending(path: "TilecastDurableTests-\(UUID().uuidString)", directoryHint: .isDirectory))
        let bridge = StudioBridge(origin: serverOrigin)
        let auth: NativeAuthSession
        let owner = UploadOwner(serverID: UUID(), installationID: UUID(), partition: UUID())
        let reports = Locked<[Report]>([])
        let processing = FakeContinuedProcessing()

        init() async throws {
            StubProtocol.reset()
            let upload = upload
            StubProtocol.handler = { upload.handle($0) }
            auth = NativeAuthSession(
                key: NativeCredentialKey(serverID: owner.serverID, installationID: owner.installationID),
                address: address("signage.example.org"), exchanger: sessionServer, store: store
            )
            _ = try await auth.completeSignIn(code: "c", verifier: "v")
        }

        func coordinator(owner: UploadOwner? = nil) -> MediaIntakeCoordinator {
            let coordinator = MediaIntakeCoordinator(staging: staging, pollInterval: .milliseconds(5), maximumPolls: 5) { session in
                MediaUploader(client: session.makeClient(transport: stubTransport()), chunkSize: 4, retry: .immediate)
            }
            coordinator.continuedProcessing = processing
            let resolved = owner ?? self.owner
            coordinator.attach(bridge: bridge, auth: auth, owner: { resolved })
            let reports = reports
            coordinator.report = { id, outcome, count in reports.mutate { $0.append(Report(requestID: id, outcome: outcome, count: count)) } }
            return coordinator
        }

        /// Starts two files and lets the system end the time while the
        /// first is mid-upload.
        func interruptedIntake() async throws -> MediaIntakeCoordinator {
            let coordinator = coordinator()
            upload.hold(session: 1)
            #expect(coordinator.begin(MediaIntakeRequest(requestID: "mi-1")))
            coordinator.startTransfer([FixtureSource(name: "one.jpg"), FixtureSource(name: "two.jpg")])
            #expect(await waitUntil { upload.sessionCount == 1 && coordinator.items[0].state == .uploading })
            processing.expire()
            upload.release()
            #expect(await waitUntil { coordinator.phase == .finished })
            return coordinator
        }

        @Test func theSystemAcceptingTheWorkIsShownAndFollowsTheBytes() async throws {
            let coordinator = coordinator()
            #expect(coordinator.begin(MediaIntakeRequest(requestID: "mi-1")))
            coordinator.startTransfer([FixtureSource(name: "one.jpg")])
            #expect(coordinator.continuesInBackground)
            #expect(await waitUntil { coordinator.phase == .finished })
            #expect(!coordinator.continuesInBackground)
            let task = try #require(processing.tasks.first)
            #expect(task.ended == true)
            #expect(task.endCount == 1)
            #expect(task.reports.last.map { $0.bytes == 10 && $0.total == 10 } == true)
        }

        @Test func stagedFilesAreCheckpointedBeforeTheNextSourceFinishes() async throws {
            let coordinator = coordinator()
            let gate = Gate()
            #expect(coordinator.begin(MediaIntakeRequest(requestID: "mi-1")))
            coordinator.startTransfer([
                FixtureSource(name: "one.jpg"),
                FixtureSource(name: "two.jpg", gate: gate)
            ])
            #expect(await waitUntil { coordinator.items.first?.name == "one.jpg" })

            // A process exit at this point must leave the first copy recoverable,
            // even though the second provider has not finished materializing.
            let saved = staging.resumableIntakes().first?.checkpoint
            #expect(saved?.owner == owner)
            #expect(saved?.items.map(\.state) == [.pending, .failed])
            #expect(saved?.items.first?.displayName == "one.jpg")
            #expect(saved?.items.first?.size == 10)
            #expect(saved?.items.last?.storedName == nil)
            #expect(upload.sessionCount == 0)

            gate.open()
            #expect(await waitUntil { coordinator.phase == .finished })
            // Outside the macro, where Xcode 26.6 treats the key path as throwing.
            let allUploaded = coordinator.items.allSatisfy(\.isUploaded)
            #expect(allUploaded)
            #expect(stagedEntries(staging).isEmpty)
        }

        @Test func rejectedUploadDoesNotReportBackgroundSuccess() async throws {
            let coordinator = coordinator()
            upload.failPatches(.status(400))
            #expect(coordinator.begin(MediaIntakeRequest(requestID: "mi-1")))
            coordinator.startTransfer([FixtureSource(name: "one.jpg")])
            #expect(await waitUntil { coordinator.phase == .finished })
            #expect(processing.tasks.first?.ended == false)
        }

        @Test func whenTheSystemDeclinesTheUploadRunsOnlyWhileOpen() async throws {
            processing.accepts = false
            let coordinator = coordinator()
            #expect(coordinator.begin(MediaIntakeRequest(requestID: "mi-1")))
            coordinator.startTransfer([FixtureSource(name: "one.jpg")])
            #expect(!coordinator.continuesInBackground)
            #expect(await waitUntil { coordinator.items.first?.isUploaded == true })
        }

        @Test func theSystemEndingTheTimePausesAndResumeFinishesWithoutResending() async throws {
            let coordinator = try await interruptedIntake()

            #expect(coordinator.items.map(\.state) == [.interrupted, .interrupted])
            #expect(coordinator.canResume)
            #expect(!upload.cancelled, "the server keeps the session")
            #expect(processing.tasks.first?.ended == false)
            #expect(await waitUntil { reports.value.count == 1 })
            #expect(reports.value == [Report(requestID: "mi-1", outcome: .cancelled, count: 0)])
            let checkpoint = try #require(staging.resumableIntakes().first?.checkpoint)
            #expect(checkpoint.owner == owner)
            #expect(checkpoint.items.map(\.state) == [.sending, .pending])
            #expect(checkpoint.items[0].sessionID == upload.sessionID.uuidString.lowercased())

            coordinator.resume()
            #expect(await waitUntil { coordinator.phase == .finished && coordinator.items.allSatisfy(\.isUploaded) })
            #expect(upload.sessionCount == 2, "the first file's session was resumed, not opened again")
            #expect(upload.completedCount == 2)
            #expect(await waitUntil { reports.value.count == 2 })
            #expect(reports.value.last == Report(requestID: "mi-1", outcome: .completed, count: 2), "Studio refreshes its media")
            #expect(stagedEntries(staging).isEmpty)
            #expect(processing.tasks.last?.ended == true)
        }

        @Test func aRelaunchOffersTheInterruptedIntakeToTheSameOwnerOnly() async throws {
            let first = try await interruptedIntake()
            first.detach()
            #expect(!staging.resumableIntakes().isEmpty, "a server switch keeps an interrupted intake")

            // The next launch: the sweep keeps it for a server the app still has.
            staging.sweep(keeping: { $0 == owner })
            let relaunched = coordinator()
            #expect(relaunched.phase == .finished)
            #expect(relaunched.requestContext == .main)
            #expect(relaunched.items.map(\.state) == [.interrupted, .interrupted])
            #expect(relaunched.items.map(\.name) == ["one.jpg", "two.jpg"])
            #expect(relaunched.canResume)

            relaunched.resume()
            #expect(await waitUntil { relaunched.phase == .finished && relaunched.items.allSatisfy(\.isUploaded) })
            #expect(upload.uploaded.count == 10)
            #expect(stagedEntries(staging).isEmpty)
        }

        @Test func anotherAccountOnTheSameServerNeverInheritsIt() async throws {
            let first = try await interruptedIntake()
            first.detach()
            var other = owner
            other.partition = UUID()
            let next = coordinator(owner: other)
            #expect(next.phase == .idle)
            #expect(stagedEntries(staging).isEmpty, "the other account's intake was removed")
        }

        @Test func discardingEndsTheServersSessionsAndRemovesTheFiles() async throws {
            let coordinator = try await interruptedIntake()
            coordinator.dismiss()
            #expect(coordinator.phase == .idle)
            #expect(stagedEntries(staging).isEmpty)
            #expect(await waitUntil { upload.cancelled })
        }

        @Test func signingOutRemovesInterruptedIntakes() async throws {
            let coordinator = try await interruptedIntake()
            coordinator.cancelActive()
            #expect(stagedEntries(staging).isEmpty)
            #expect(!coordinator.canResume)
        }

        @Test func removingTheServerRemovesItsIntakes() async throws {
            let coordinator = try await interruptedIntake()
            coordinator.detach()
            coordinator.removeIntakes(forServer: owner.serverID)
            #expect(stagedEntries(staging).isEmpty)
        }
    }

    @Suite struct StagingSweepTests {
        let staging = MediaStaging(root: FileManager.default.temporaryDirectory.appending(path: "TilecastSweepTests-\(UUID().uuidString)", directoryHint: .isDirectory))
        let owner = UploadOwner(serverID: UUID(), installationID: UUID(), partition: UUID())

        func intake(createdAt: Date = .now, storedName: String = "a.jpg", owner: UploadOwner? = nil, state: UploadCheckpoint.ItemState = .sending, bytes: Int = 4) throws -> URL {
            let directory = try staging.makeDirectory()
            try Data(repeating: 1, count: bytes).write(to: directory.appending(path: "a.jpg"))
            try staging.write(UploadCheckpoint(
                owner: owner ?? self.owner, requestID: "mi-1", folderID: nil, createdAt: createdAt,
                items: [.init(displayName: "a.jpg", storedName: storedName, size: 4, mimeType: "image/jpeg", sessionID: UUID().uuidString, state: state)]
            ), in: directory)
            return directory
        }

        @Test func keepsOnlyIntakesThatCanStillResume() throws {
            let kept = try intake()
            let expired = try intake(createdAt: .now.addingTimeInterval(-UploadCheckpoint.maximumAge - 60))
            let otherServer = try intake(owner: UploadOwner(serverID: UUID(), installationID: UUID(), partition: UUID()))
            let finished = try intake(state: .uploaded)
            let escaping = try intake(storedName: "../a.jpg")
            let truncated = try intake(bytes: 3)
            let bare = try staging.makeDirectory()
            let inbox = try staging.makeInbox()

            staging.sweep(keeping: { $0 == owner })

            let left = Set((try? FileManager.default.contentsOfDirectory(atPath: staging.root.path)) ?? [])
            #expect(left == [kept.lastPathComponent])
            for removed in [expired, otherServer, finished, escaping, truncated, bare, inbox] {
                #expect(!left.contains(removed.lastPathComponent))
            }
        }

        @Test func theCheckpointNamesNoCredentialOrPath() throws {
            let directory = try intake()
            let text = try String(contentsOf: directory.appending(path: "checkpoint.json"), encoding: .utf8)
            #expect(!text.contains("tca_"))
            #expect(!text.contains(staging.root.path))
            #expect(!text.lowercased().contains("token"))
        }

        @Test func stagingIsExcludedFromBackups() throws {
            _ = try staging.makeDirectory()
            let values = try staging.root.resourceValues(forKeys: [.isExcludedFromBackupKey])
            #expect(values.isExcludedFromBackup == true)
        }
    }
}
