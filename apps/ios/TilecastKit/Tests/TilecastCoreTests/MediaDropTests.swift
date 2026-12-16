import CoreGraphics
import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

extension StubbedHTTPTests {
    @MainActor
    @Suite struct MediaDropTests {
        let sessionServer = FakeSessionServer()
        let store = InMemoryCredentialStore()
        let upload = FakeUploadServer()
        let staging = MediaStaging(root: FileManager.default.temporaryDirectory.appending(path: "TilecastDropTests-\(UUID().uuidString)", directoryHint: .isDirectory))
        let bridge = StudioBridge(origin: serverOrigin)
        let coordinator: MediaIntakeCoordinator
        let reports = Locked<[Report]>([])
        let folder = "0f8fad5b-d9cb-469f-a165-70867728950e"
        let rect: [String: Any] = ["x": 16, "y": 240, "width": 361, "height": 180]

        init() async throws {
            StubProtocol.reset()
            let upload = upload
            StubProtocol.handler = { upload.handle($0) }
            let auth = NativeAuthSession(
                key: NativeCredentialKey(serverID: UUID(), installationID: UUID()),
                address: address("signage.example.org"), exchanger: sessionServer, store: store
            )
            _ = try await auth.completeSignIn(code: "c", verifier: "v")
            coordinator = MediaIntakeCoordinator(staging: staging, pollInterval: .milliseconds(5), maximumPolls: 5, dropArmTimeout: .milliseconds(150)) { session in
                MediaUploader(client: session.makeClient(transport: stubTransport()), chunkSize: 4, retry: .immediate)
            }
            coordinator.attach(bridge: bridge, auth: auth)
            let reports = reports
            coordinator.report = { id, outcome, count in reports.mutate { $0.append(Report(requestID: id, outcome: outcome, count: count)) } }
            _ = bridge.replyValue(to: envelope("config/get"), from: .studio)
            _ = bridge.replyValue(to: envelope("frontend/ready", ["capabilities": ["nativeMediaIntake": true]]), from: .studio)
        }

        func arm(_ payload: [String: Any]? = nil) -> JSONValue? {
            bridge.replyValue(to: envelope("system/media-drop-target", payload ?? ["requestId": "md-1", "folderId": folder, "rect": rect], id: "d1"), from: .studio)
        }

        @Test func studioArmsATargetOverItsDropZone() {
            #expect(arm() == NativeBridgeProtocol.reply(id: "d1", payload: [:]))
            #expect(coordinator.dropTarget?.rect == CGRect(x: 16, y: 240, width: 361, height: 180))
            #expect(coordinator.dropTarget?.request.folderID == UUID(uuidString: folder))
            #expect(coordinator.dropContext == .main)
            #expect(coordinator.canAcceptDrop)
        }

        @Test func aDropUploadsEveryItemIntoStudiosFolder() async throws {
            _ = arm()
            coordinator.dropEntered()
            #expect(coordinator.acceptDrop([FixtureSource(name: "one.jpg"), FixtureSource(name: "two.mov")]))
            #expect(coordinator.dropTarget == nil, "one drop per arming")
            #expect(await waitUntil { coordinator.phase == .finished })
            #expect(coordinator.items.allSatisfy { $0.isUploaded })
            #expect(upload.sessionCount == 2)
            #expect(upload.folderID == folder, "the destination Studio chose, never the root")
            #expect(await waitUntil { reports.value.count == 1 })
            #expect(reports.value == [Report(requestID: "md-1", outcome: .completed, count: 2)])
        }

        @Test func theLibraryRootOnlyWhenStudioSentNoFolder() async throws {
            _ = arm(["requestId": "md-2", "rect": rect])
            #expect(coordinator.acceptDrop([FixtureSource(name: "one.jpg")]))
            #expect(await waitUntil { coordinator.phase == .finished })
            #expect(upload.folderID == nil)
        }

        @Test func leavingTheTargetOrWaitingDisarmsIt() async throws {
            _ = arm()
            coordinator.dropExited()
            #expect(coordinator.dropTarget == nil)
            #expect(!coordinator.acceptDrop([FixtureSource(name: "one.jpg")]))
            #expect(coordinator.phase == .idle)

            _ = arm()
            #expect(await waitUntil { coordinator.dropTarget == nil }, "no drag reached it in time")

            _ = arm()
            coordinator.dropEntered()
            try await Task.sleep(for: .milliseconds(300))
            #expect(coordinator.dropTarget != nil, "a drag over the target keeps it")
        }

        @Test func nothingIsArmedWhileAnIntakeRunsOrWithoutACredential() async throws {
            #expect(coordinator.begin(MediaIntakeRequest(requestID: "mi-1")))
            #expect(arm() == NativeBridgeProtocol.reply(id: "d1", error: .unavailable))
            #expect(coordinator.dropTarget == nil)

            let other = StudioBridge(origin: serverOrigin)
            let signedOut = MediaIntakeCoordinator(staging: staging)
            signedOut.attach(bridge: other, auth: NativeAuthSession(
                key: NativeCredentialKey(serverID: UUID(), installationID: UUID()),
                address: address("signage.example.org"), exchanger: sessionServer, store: InMemoryCredentialStore()
            ))
            _ = other.replyValue(to: envelope("config/get"), from: .studio)
            _ = other.replyValue(to: envelope("frontend/ready", ["capabilities": ["nativeMediaIntake": true]]), from: .studio)
            #expect(other.replyValue(to: envelope("system/media-drop-target", ["requestId": "md-1", "rect": rect], id: "d1"), from: .studio)
                == NativeBridgeProtocol.reply(id: "d1", error: .unavailable), "Studio keeps its own drop handling")
        }

        @Test func aServerSwitchDisarms() {
            _ = arm()
            coordinator.detach()
            #expect(coordinator.dropTarget == nil)
        }
    }
}
