import CoreGraphics
import Foundation
import Testing
import WebKit
@testable import TilecastClient
@testable import TilecastCore

/// A PDF with one page per height, each `width` points wide.
func pdfData(width: CGFloat, pageHeights: [CGFloat]) -> Data {
    let data = NSMutableData()
    var box = CGRect(x: 0, y: 0, width: width, height: pageHeights.first ?? 0)
    let consumer = CGDataConsumer(data: data as CFMutableData)!
    let context = CGContext(consumer: consumer, mediaBox: &box, nil)!
    for height in pageHeights {
        var page = CGRect(x: 0, y: 0, width: width, height: height)
        let info = [kCGPDFContextMediaBox as String: Data(bytes: &page, count: MemoryLayout<CGRect>.size)] as CFDictionary
        context.beginPDFPage(info)
        context.endPDFPage()
    }
    context.closePDF()
    return data as Data
}

@Suite struct FullPagePDFTests {
    @Test func placesTheVisibleRectOnOnePage() throws {
        let layout = CaptureLayout(width: 393, height: 4210, visibleRect: CGRect(x: 0, y: 1180, width: 393, height: 852))
        let document = try #require(FullPagePDF.document(pdfData(width: 393, pageHeights: [4210]), layout: layout))
        #expect(document.pageIndex == 0)
        // PDF coordinates start at the bottom left.
        #expect(document.visibleRect == CGRect(x: 0, y: 4210 - 1180 - 852, width: 393, height: 852))
    }

    @Test func findsThePageTheScreenWasOn() throws {
        let layout = CaptureLayout(width: 393, height: 4000, visibleRect: CGRect(x: 0, y: 2500, width: 393, height: 852))
        let document = try #require(FullPagePDF.document(pdfData(width: 393, pageHeights: [2000, 2000]), layout: layout))
        #expect(document.pageIndex == 1)
        #expect(document.visibleRect == CGRect(x: 0, y: 2000 - 500 - 852, width: 393, height: 852))
    }

    @Test func scalesWhenThePDFIsNotOnePointPerPixel() throws {
        let layout = CaptureLayout(width: 400, height: 1000, visibleRect: CGRect(x: 0, y: 100, width: 400, height: 500))
        let document = try #require(FullPagePDF.document(pdfData(width: 200, pageHeights: [500]), layout: layout))
        #expect(document.visibleRect == CGRect(x: 0, y: 500 - 50 - 250, width: 200, height: 250))
    }

    @Test func refusesAPDFThatDoesNotCoverTheDocument() {
        let layout = CaptureLayout(width: 393, height: 4210, visibleRect: CGRect(x: 0, y: 0, width: 393, height: 852))
        #expect(FullPagePDF.document(pdfData(width: 393, pageHeights: [2000]), layout: layout) == nil)
        #expect(FullPagePDF.document(Data("not a pdf".utf8), layout: layout) == nil)
    }
}

@MainActor
@Suite struct FullPageCaptureBridgeTests {
    let ready: [String: Any] = [
        "captureId": "cap-1", "outcome": "ready", "width": 393, "height": 2000,
        "visibleRect": ["x": 0, "y": 0, "width": 393, "height": 852],
    ]

    @Test func refusesAnAnswerNoCaptureIsWaitingFor() {
        let bridge = StudioBridge(origin: serverOrigin)
        let capture = FullPageCapture(bridge: bridge) { Data() }
        _ = bridge.replyValue(to: envelope("frontend/ready", ["capabilities": ["fullPageCapture": true]]), from: .studio)
        #expect(bridge.replyValue(to: envelope("capture/prepared", ready), from: .studio)
            == NativeBridgeProtocol.reply(id: nil, error: .unavailable))
        #expect(!capture.isCapturing)
    }

    @Test func offersNothingToAStudioWithoutTheCapability() {
        let bridge = StudioBridge(origin: serverOrigin)
        let capture = FullPageCapture(bridge: bridge) { Data() }
        _ = bridge.replyValue(to: envelope("frontend/ready"), from: .studio)
        _ = bridge.replyValue(to: envelope("navigation/catalog", catalogPayload(["screens"])), from: .studio)
        #expect(!capture.isAvailable)
        #expect(bridge.replyValue(to: envelope("capture/prepared", ready), from: .studio)
            == NativeBridgeProtocol.reply(id: nil, error: .unavailable))
    }

    @Test func onlyTheMainPageAnswersACapture() {
        let bridge = StudioBridge(origin: serverOrigin, context: .presentation)
        #expect(bridge.replyValue(to: envelope("capture/prepared", ready), from: .studio)
            == NativeBridgeProtocol.reply(id: nil, error: .forbidden))
    }
}

/// The whole round trip in a real WebKit page: Studio's side is a small
/// script that answers as the React hook does.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1))) struct FullPageCaptureWebKitTests {
    func makePage() throws -> StudioPage {
        let directory = ServerDirectory(storage: InMemoryServerDirectoryStorage())
        let profile = try directory.add(address: address("signage.example.org"), identity: identity("A"))
        return StudioPage(profile: profile, dataStore: .nonPersistent(), applicationName: "TilecastTests")
    }

    /// `answer` is ready, refused, or silent.
    func studio(answer: String) -> String {
        """
        <!doctype html><body style="margin:0"><div style="height:3000px">Fleet</div><script>
        window.received = [];
        window.tilecastNativeReceiver = (message) => {
          window.received.push(message.type);
          if (message.type !== "capture/prepare") return message.type === "capture/end";
          const root = document.documentElement;
          const captureId = message.payload.captureId;
          const width = root.clientWidth, height = root.scrollHeight;
          const payload = "\(answer)" === "ready"
            ? { captureId, outcome: "ready", width, height,
                visibleRect: { x: 0, y: 0, width, height: Math.min(window.innerHeight, height) } }
            : { captureId, outcome: "refused", reason: "unsupported" };
          if ("\(answer)" !== "silent") {
            setTimeout(() => window.webkit.messageHandlers.tilecastNative.postMessage(
              { version: 1, type: "capture/prepared", payload }), 10);
          }
          return true;
        };
        </script></body>
        """
    }

    func open(_ html: String) async throws -> StudioPage {
        let page = try makePage()
        for try await _ in page.webPage.load(html: html, baseURL: URL(string: "https://signage.example.org/")!) {}
        _ = try await page.webPage.callJavaScript("""
            const handler = window.webkit.messageHandlers.tilecastNative;
            await handler.postMessage({ version: 1, type: "config/get", payload: {} });
            await handler.postMessage({ version: 1, type: "frontend/ready", payload: { capabilities: { fullPageCapture: true } } });
            await handler.postMessage({ version: 1, type: "navigation/catalog", payload: {
              groups: [{ id: "main", items: [{ id: "screens", title: "Fleet", icon: "screens", mobilePlacement: "primary" }] }]
            } });
            """)
        return page
    }

    func received(_ page: StudioPage) async throws -> [String] {
        try await page.webPage.callJavaScript("return window.received") as? [String] ?? []
    }

    @Test func capturesTheWholeDocumentAndEndsTheCapture() async throws {
        let page = try await open(studio(answer: "ready"))
        defer { page.close() }
        #expect(page.fullPageCapture.isAvailable)

        let document = try #require(await page.fullPageCapture.capture())
        let pdf = try #require(CGPDFDocument(CGDataProvider(data: document.pdf as CFData)!))
        #expect(pdf.numberOfPages >= 1)
        #expect(document.pageIndex == 0)
        #expect(document.visibleRect.height > 0)
        #expect(try await received(page) == ["capture/prepare", "capture/end"])
        #expect(!page.fullPageCapture.isCapturing)
    }

    @Test func aRefusedCaptureReturnsNothingAndStillEnds() async throws {
        let page = try await open(studio(answer: "refused"))
        defer { page.close() }
        #expect(await page.fullPageCapture.capture() == nil)
        #expect(try await received(page) == ["capture/prepare", "capture/end"])
    }

    @Test func aStudioThatNeverAnswersTimesOut() async throws {
        let page = try await open(studio(answer: "silent"))
        defer { page.close() }
        let capture = FullPageCapture(bridge: page.bridge, prepareTimeout: .milliseconds(200)) { Data() }
        #expect(await capture.capture() == nil)
        #expect(try await received(page) == ["capture/prepare", "capture/end"])
    }

    @Test func cancellingEndsTheCaptureAndAllowsTheNext() async throws {
        let page = try await open(studio(answer: "silent"))
        defer { page.close() }
        let capture = FullPageCapture(bridge: page.bridge, prepareTimeout: .seconds(30)) { Data() }
        let task = Task { await capture.capture() }
        try await Task.sleep(for: .milliseconds(100))
        // One capture at a time.
        #expect(capture.isCapturing)
        #expect(await capture.capture() == nil)
        task.cancel()
        #expect(await task.value == nil)
        #expect(!capture.isCapturing)
        #expect(try await received(page) == ["capture/prepare", "capture/end"])
    }

    @Test func navigationDuringPDFExportInvalidatesCapture() async throws {
        let page = try await open(studio(answer: "ready"))
        defer { page.close() }
        let capture = FullPageCapture(bridge: page.bridge) {
            _ = page.bridge.replyValue(to: envelope("navigation/state", [
                "activeDestinationId": "screens", "path": "/screens/new",
            ]), from: .studio)
            return pdfData(width: 393, pageHeights: [3000])
        }
        #expect(await capture.capture() == nil)
        #expect(try await received(page) == ["capture/prepare", "capture/end"])
    }

    @Test func aPDFThatDoesNotCoverTheDocumentIsNotOffered() async throws {
        let page = try await open(studio(answer: "ready"))
        defer { page.close() }
        let capture = FullPageCapture(bridge: page.bridge) { pdfData(width: 100, pageHeights: [10]) }
        #expect(await capture.capture() == nil)
        #expect(try await received(page) == ["capture/prepare", "capture/end"])
    }
}
