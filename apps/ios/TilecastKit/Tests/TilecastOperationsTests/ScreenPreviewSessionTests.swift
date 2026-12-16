import Foundation
import Testing
@testable import TilecastOperations

func previewJSON(capturedAt: String?, available: Bool = true, protected: Bool = false, failure: String? = nil) -> String {
    let captured = capturedAt.map { #","capturedAt":"\#($0)""# } ?? ""
    let failureField = failure.map { #","failureStatus":"\#($0)""# } ?? ""
    return #"{"status":"ready","imageAvailable":\#(available),"protected":\#(protected),"width":1920,"height":1080\#(captured)\#(failureField)}"#
}

func detail(preview: String?) throws -> Result<ScreenDetail, OperationsError> {
    .success(try decode(ScreenDetail.self, screenDetailJSON(preview: preview)))
}

private func metadata(_ json: String) throws -> Result<ScreenPreview, OperationsError> {
    .success(try decode(ScreenPreview.self, json))
}

@MainActor
@Suite struct ScreenPreviewSessionTests {
    @Test func loadsTheImageOnceForEachCapture() async throws {
        let service = FakeOperationsService()
        service.details = [
            try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z")),
        ]
        service.previewStates = [
            try metadata(previewJSON(capturedAt: "2026-12-15T20:00:00Z")),
            try metadata(previewJSON(capturedAt: "2026-12-15T20:00:30Z")),
        ]
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        await session.reload()
        #expect(session.name == "Gym Board")
        #expect(session.imageData != nil)
        let first = session.imageRevision
        await session.reload()
        #expect(session.imageRevision == first, "the same capture is not downloaded again")
        await session.reload()
        #expect(session.imageRevision == first + 1)
        #expect(service.calls.filter { $0.hasPrefix("image:") } == ["image:s-gym:960", "image:s-gym:960"])
    }

    @Test func showsNoImageOfProtectedContent() async throws {
        let service = FakeOperationsService()
        service.details = [
            try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z")),
        ]
        service.previewStates = [
            try metadata(previewJSON(capturedAt: "2026-12-15T20:00:10Z", protected: true)),
        ]
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        await session.reload()
        #expect(session.imageData != nil)
        await session.reload()
        #expect(session.isProtected)
        #expect(session.imageData == nil, "a protected capture replaces the old image with none")
        #expect(service.calls.filter { $0.hasPrefix("image:") }.count == 1)
    }

    @Test func aLateDownloadCannotRestoreProtectedContent() async throws {
        let service = FakeOperationsService()
        service.details = [
            try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z")),
        ]
        service.previewStates = [
            try metadata(previewJSON(capturedAt: "2026-12-15T20:00:10Z", protected: true)),
        ]
        let gate = PreviewReadGate()
        service.beforeImageRead = { await gate.wait() }
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        let pending = Task { await session.reload() }
        await gate.waitUntilStarted()
        await session.refresh()
        #expect(session.isProtected)
        #expect(session.imageData == nil)
        let revision = session.imageRevision
        await gate.open()
        await pending.value
        #expect(session.imageData == nil)
        #expect(session.imageRevision == revision)
        #expect(session.capturedAt == nil)
    }

    @Test func closingInvalidatesAnInFlightDownload() async throws {
        let service = FakeOperationsService()
        service.details = [try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z"))]
        let gate = PreviewReadGate()
        service.beforeImageRead = { await gate.wait() }
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        let pending = Task { await session.reload() }
        await gate.waitUntilStarted()
        session.close()
        let revision = session.imageRevision
        await gate.open()
        await pending.value
        #expect(session.imageData == nil)
        #expect(session.metadata == nil)
        #expect(session.imageRevision == revision)
    }

    @Test func aRevokedReadClearsTheOldImage() async throws {
        let service = FakeOperationsService()
        service.details = [
            try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z")),
        ]
        service.previewStates = [
            .failure(.unauthenticated),
        ]
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        await session.reload()
        #expect(session.imageData != nil)
        await session.reload()
        #expect(session.imageData == nil)
        #expect(session.loadError == .unauthenticated)
    }

    @Test func renewsAnExpiredSessionOnceBeforeGivingUp() async throws {
        let service = FakeOperationsService()
        service.details = [try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z"))]
        service.images = [.failure(.conflict), .failure(.conflict)]
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        await session.reload()
        #expect(service.calls == ["screen:s-gym", "image:s-gym:960", "renew:s-gym:false", "image:s-gym:960"])
        #expect(session.loadError == .conflict)
        #expect(session.imageData == nil)
    }

    @Test func holdsTheLeaseLikeStudio() async throws {
        let service = FakeOperationsService()
        service.details = [try detail(preview: previewJSON(capturedAt: nil, available: false))]
        service.previewStates = [try metadata(previewJSON(capturedAt: nil, available: false))]
        let ticks = Counter()
        let leaseTicks = Counter()
        let session = ScreenPreviewSession(screenID: "s-gym", service: service, leaseSleep: { _ in
            if await leaseTicks.next() > 1 { try await Task.sleep(for: .seconds(60)) }
            while await ticks.current() < 6 { try Task.checkCancellation(); await Task.yield() }
        }) { _ in
            if await ticks.next() >= 7 {
                // Give the independent renewal a chance to run before closing.
                while !service.hasCall("renew:s-gym:false") { await Task.yield() }
                throw CancellationError()
            }
        }
        await session.run()
        let renewals = service.calls.filter { $0.hasPrefix("renew:") }
        // The first renewal asks for a capture; after 30 seconds of polling
        // the lease is only renewed.
        #expect(renewals == ["renew:s-gym:true", "renew:s-gym:false"])
        #expect(service.calls.filter { $0.hasPrefix("screen:") }.count == 1)
        #expect(service.calls.filter { $0.hasPrefix("preview:") }.count == 6)
        #expect(!service.calls.contains { $0.hasPrefix("image:") }, "no image while none is available")
    }

    @Test func sixMetadataPollsThenDetailAndWithheldImage() async throws {
        let service = FakeOperationsService()
        service.details = [
            try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z")),
            try detail(preview: previewJSON(capturedAt: "2026-12-15T20:01:00Z")),
        ]
        service.previewStates = [
            try metadata(previewJSON(capturedAt: "2026-12-15T20:00:00Z")),
            try metadata(previewJSON(capturedAt: nil, available: false)),
        ]
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        await session.reload()
        #expect(session.imageData != nil)
        await session.reload()
        #expect(session.imageData != nil)
        await session.reload()
        #expect(session.imageData == nil)
        for _ in 0..<4 { await session.reload() }
        #expect(service.calls.filter { $0.hasPrefix("screen:") }.count == 1)
        #expect(service.calls.filter { $0.hasPrefix("preview:") }.count == 6)
        await session.reload()
        #expect(service.calls.filter { $0.hasPrefix("screen:") }.count == 2)
        #expect(session.imageData != nil)
    }

    @Test func reportsARefusedRefresh() async throws {
        let service = FakeOperationsService()
        service.details = [try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z"))]
        service.renewResult = .failure(.forbidden)
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        await session.refresh()
        #expect(session.refreshError == .forbidden)
        #expect(!session.isRefreshing)
        #expect(!service.calls.contains("screen:s-gym"))
    }

    @Test func callsAnOldCaptureOutOfDate() async throws {
        let service = FakeOperationsService()
        service.details = [try detail(preview: previewJSON(capturedAt: "2026-12-15T20:00:00Z"))]
        let session = ScreenPreviewSession(screenID: "s-gym", service: service)
        await session.reload()
        let captured = try #require(session.capturedAt)
        #expect(!session.isStale(at: captured.addingTimeInterval(30)))
        #expect(session.isStale(at: captured.addingTimeInterval(60)))
    }
}

actor Counter {
    private var value = 0
    func next() -> Int { value += 1; return value }
    func current() -> Int { value }
}

actor PreviewReadGate {
    private var started = false
    private var opened = false
    private var startWaiter: CheckedContinuation<Void, Never>?
    private var readWaiter: CheckedContinuation<Void, Never>?

    func waitUntilStarted() async {
        guard !started else { return }
        await withCheckedContinuation { startWaiter = $0 }
    }

    func wait() async {
        started = true
        startWaiter?.resume()
        startWaiter = nil
        guard !opened else { return }
        await withCheckedContinuation { readWaiter = $0 }
    }

    func open() {
        opened = true
        readWaiter?.resume()
        readWaiter = nil
    }
}
