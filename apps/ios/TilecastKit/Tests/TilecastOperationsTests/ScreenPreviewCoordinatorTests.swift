import Foundation
import Observation
import Testing
@testable import TilecastOperations

/// A screen row as the list sends it, with a preview block.
func previewRow(_ id: String, capturedAt: String? = "2026-12-15T20:00:00Z", available: Bool = true,
                protected: Bool = false, captureAvailable: Bool = true) throws -> ScreenRow {
    let captured = capturedAt.map { #","capturedAt":"\#($0)""# } ?? ""
    return try decode(ScreenRow.self, #"""
    {"id":"\#(id)","name":"\#(id)","location":"","status":"online","playback":{"state":"healthy"},"attention":[],
     "preview":{"status":"available","imageAvailable":\#(available),"protected":\#(protected),"captureAvailable":\#(captureAvailable)\#(captured)}}
    """#)
}

@MainActor
final class PreviewClock {
    var now = Date(timeIntervalSince1970: 1_800_000_000)
    func advance(_ seconds: TimeInterval) { now = now.addingTimeInterval(seconds) }
}

@MainActor
@Suite struct ScreenPreviewCoordinatorTests {
    let service = FakeOperationsService()
    let clock = PreviewClock()
    let listReads = Counter()

    final class Counter: @unchecked Sendable {
        var value = 0
    }

    func coordinator() -> ScreenPreviewCoordinator {
        ScreenPreviewCoordinator(
            service: { [service] in service },
            refreshList: { [listReads] in listReads.value += 1 },
            now: { [clock] in clock.now }
        )
    }

    private func calls(_ prefix: String) -> [String] { service.calls.filter { $0.hasPrefix(prefix) } }

    @Test func nothingRunsWhileNoPreviewIsVisible() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a")])
        await previews.step()
        #expect(service.calls.isEmpty)
    }

    /// A visibility report that changes nothing must not invalidate the
    /// views that read thumbnails. A List row on Screen Detail reported
    /// visibility on every layout pass, and each write re-rendered it, so
    /// the view never settled.
    @Test func visibilityWithoutAnImageNotifiesNoObserver() throws {
        let previews = coordinator()
        previews.update([try previewRow("a", available: false)])
        let changed = Counter()
        withObservationTracking { _ = previews.thumbnails } onChange: { changed.value += 1 }
        previews.setVisible("a", true)
        previews.setVisible("a", false)
        previews.update([try previewRow("a", available: false)])
        previews.update(screenID: "a", preview: nil)
        previews.forget("a")
        #expect(changed.value == 0)
    }

    @Test func aVisibleCardLeasesWithACaptureThenRenewsWithout() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        await previews.step()
        #expect(calls("renew") == ["renew:a:true"])
        #expect(calls("image") == ["image:a:480"])
        #expect(previews.thumbnails["a"] != nil)

        clock.advance(10)
        await previews.step()
        #expect(calls("renew").count == 1, "not due yet")
        #expect(calls("image").count == 1, "the same capture is not read again")

        clock.advance(25)
        await previews.step()
        #expect(calls("renew") == ["renew:a:true", "renew:a:false"], "an ordinary renewal does not force a capture")

        previews.setVisible("a", false)
        clock.advance(120)
        await previews.step()
        #expect(calls("renew").count == 2, "a hidden card renews nothing")
        previews.setVisible("a", true)
        await previews.step()
        #expect(calls("renew").last == "renew:a:true", "an expired lease asks for a capture again")
    }

    @Test func lastVisibleSurfaceEvictsImageAndLateReadCannotRestoreIt() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        previews.setVisible("a", true)
        await previews.step()
        #expect(previews.thumbnails["a"] != nil)
        previews.setVisible("a", false)
        #expect(previews.thumbnails["a"] != nil)
        previews.setVisible("a", false)
        #expect(previews.thumbnails["a"] != nil, "the image stays for the grace period")
        clock.advance(ScreenPreviewCoordinator.hiddenGrace)
        await previews.step()
        #expect(previews.thumbnails["a"] == nil)
        let gate = PreviewReadGate()
        service.beforeImageRead = { await gate.wait() }
        previews.setVisible("a", true)
        let pass = Task { await previews.step() }
        await gate.waitUntilStarted()
        previews.setVisible("a", false)
        await gate.open()
        await pass.value
        #expect(previews.thumbnails.isEmpty)
    }

    /// A List row that UIKit reconfigures leaves and comes back at once.
    /// It keeps its image, reads nothing, and notifies no view.
    @Test func aSurfaceThatReturnsWithinTheGraceKeepsItsImage() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        await previews.step()
        let reads = calls("image").count
        let changed = Counter()
        withObservationTracking { _ = previews.thumbnails } onChange: { changed.value += 1 }
        for _ in 0..<5 {
            previews.setVisible("a", false)
            previews.setVisible("a", true)
        }
        await previews.step()
        #expect(previews.thumbnails["a"] != nil)
        #expect(calls("image").count == reads)
        #expect(changed.value == 0)
    }

    @Test func aNewCaptureIsReadOnce() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a", capturedAt: "2026-12-15T20:00:00Z")])
        previews.setVisible("a", true)
        await previews.step()
        let first = try #require(previews.thumbnails["a"])
        previews.update([try previewRow("a", capturedAt: "2026-12-15T20:00:20Z")])
        await previews.step()
        let second = try #require(previews.thumbnails["a"])
        #expect(second.revision > first.revision)
        await previews.step()
        #expect(calls("image").count == 2)
    }

    @Test func theListIsReadSoonAfterACaptureRequest() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a", capturedAt: nil, available: false)])
        previews.setVisible("a", true)
        await previews.step()
        #expect(listReads.value == 0)
        clock.advance(ScreenPreviewCoordinator.captureSettle)
        await previews.step()
        #expect(listReads.value == 1)
    }

    @Test func protectedOrWithheldImagesAreDroppedAndNeverRead() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        await previews.step()
        #expect(previews.thumbnails["a"] != nil)
        previews.update([try previewRow("a", capturedAt: "2026-12-15T20:01:00Z", protected: true)])
        #expect(previews.thumbnails["a"] == nil, "fails closed at once")
        await previews.step()
        #expect(calls("image").count == 1)
        previews.update([try previewRow("a", capturedAt: "2026-12-15T20:02:00Z", available: false)])
        await previews.step()
        #expect(previews.thumbnails["a"] == nil)
    }

    @Test func aScreenThatLeavesTheListLosesItsImage() async throws {
        let previews = coordinator()
        previews.update([try previewRow("a"), try previewRow("b")])
        previews.setVisible("a", true)
        await previews.step()
        #expect(previews.thumbnails["a"] != nil)
        previews.update([try previewRow("b")])
        #expect(previews.thumbnails["a"] == nil)
        await previews.step()
        #expect(calls("renew").filter { $0.hasPrefix("renew:a") }.count == 1, "no lease for a screen out of reach")
    }

    @Test func noCaptureIsRequestedWhenTheServerSaysItCannotReachThePlayer() async throws {
        let previews = coordinator()
        // An offline screen keeps its last authorized image, marked stale.
        previews.update([try previewRow("a", captureAvailable: false)])
        previews.setVisible("a", true)
        await previews.step()
        #expect(calls("renew").isEmpty)
        #expect(calls("image") == ["image:a:480"])
    }

    @Test func requestsAreBoundedPerPass() async throws {
        let previews = coordinator()
        let ids = (0..<10).map { "s\($0)" }
        previews.update(try ids.map { try previewRow($0) })
        for id in ids { previews.setVisible(id, true) }
        await previews.step()
        #expect(calls("renew").count == ScreenPreviewCoordinator.concurrency)
        #expect(calls("image").count == ScreenPreviewCoordinator.concurrency)
    }

    @Test func accessDeniedForgetsTheScreen() async throws {
        service.images = [.failure(.forbidden)]
        let previews = coordinator()
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        await previews.step()
        #expect(previews.thumbnails["a"] == nil)
        await previews.step()
        #expect(calls("image").count == 1, "a forgotten screen waits for the next list")
    }

    @Test func aFailedReadWaitsBeforeItTriesAgain() async throws {
        service.images = [.failure(.unavailable), .success(PreviewImage(data: Data([1]), contentType: "image/jpeg", capturedAt: nil))]
        let previews = coordinator()
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        await previews.step()
        await previews.step()
        #expect(calls("image").count == 1)
        clock.advance(ScreenPreviewCoordinator.retryInterval)
        await previews.step()
        #expect(previews.thumbnails["a"]?.data == Data([1]))
    }

    @Test func aPurgeDropsAReadThatFinishesLater() async throws {
        let gate = PreviewReadGate()
        service.beforeImageRead = { await gate.wait() }
        let previews = coordinator()
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        let pass = Task { await previews.step() }
        await gate.waitUntilStarted()
        previews.purge()
        await gate.open()
        await pass.value
        #expect(previews.thumbnails.isEmpty)
        #expect(previews.visibleScreenIDs.isEmpty)
    }

    @Test func twoSurfacesShowingOneScreenKeepItVisible() async throws {
        let previews = coordinator()
        previews.setVisible("a", true)
        previews.setVisible("a", true)
        previews.setVisible("a", false)
        #expect(previews.visibleScreenIDs == ["a"])
        previews.setVisible("a", false)
        #expect(previews.visibleScreenIDs.isEmpty)
    }

    @Test func twoRunningSurfacesShareOneLoop() async throws {
        let ticks = Counter()
        let previews = ScreenPreviewCoordinator(
            service: { [service] in service }, refreshList: {}, now: { [clock] in clock.now },
            sleep: { [ticks] _ in ticks.value += 1; await Task.yield() }
        )
        previews.update([try previewRow("a")])
        previews.setVisible("a", true)
        let first = Task { await previews.run() }
        let second = Task { await previews.run() }
        while ticks.value < 20 { await Task.yield() }
        first.cancel()
        second.cancel()
        _ = await (first.value, second.value)
        #expect(calls("renew").count == 1, "one loop renewed the lease once")
        #expect(calls("image").count == 1)
    }
}
