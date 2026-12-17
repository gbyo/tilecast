import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing
import TilecastAPI
@testable import TilecastOperations

/// Answers every request with a canned response, as the Server sends it:
/// status, Content-Type, and body. The generated client decodes it exactly
/// as it decodes a real response.
final class CannedTransport: ClientTransport, @unchecked Sendable {
    struct Answer {
        var status: HTTPResponse.Status = .ok
        var contentType: String
        var body: Data
    }

    private let lock = NSLock()
    private var answers: [String: Answer] = [:]
    private(set) var paths: [String] = []
    /// Each request's path with its query string.
    private(set) var queries: [String] = []
    private var requestBodies: [String: Data] = [:]

    func requestBody(_ path: String) -> Data? { lock.withLock { requestBodies[path] } }

    func answer(_ path: String, _ answer: Answer) {
        lock.withLock { answers[path] = answer }
    }

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        let path = String((request.path ?? "").split(separator: "?").first ?? "")
        let bytes: Data?
        if let body { bytes = try await Data(collecting: body, upTo: 65536) } else { bytes = nil }
        let answer = lock.withLock { () -> Answer? in
            paths.append(path)
            queries.append(request.path ?? "")
            requestBodies[path] = bytes
            return answers[path]
        }
        guard let answer else { return (HTTPResponse(status: .notFound), nil) }
        var response = HTTPResponse(status: answer.status)
        response.headerFields[.contentType] = answer.contentType
        return (response, HTTPBody(answer.body))
    }
}

@Suite struct DirectServiceResponseTests {
    private let transport = CannedTransport()

    private var service: DirectOperationsService {
        DirectOperationsService(client: Client(serverURL: URL(string: "https://signage.example.org")!, transport: transport))
    }

    @Test func identifySendsRequiredDuration() async throws {
        let path = "/api/v1/screens/s-gym/commands"
        transport.answer(path, .init(status: .accepted, contentType: "application/json", body: Data("{}".utf8)))
        let key = UUID().uuidString
        _ = try await service.sendCommand(screenID: "s-gym", commandType: "identify_screen", idempotencyKey: key)
        let bytes = try #require(transport.requestBody(path))
        let object = try #require(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        #expect(object["type"] as? String == "identify_screen")
        #expect(object["idempotencyKey"] as? String == key)
        let payload = try #require(object["payload"] as? [String: Any])
        #expect(payload["durationSeconds"] as? Int == 10)
    }

    @Test(arguments: ["image/jpeg", "image/webp", "application/octet-stream"])
    func previewImageAcceptsEveryDeclaredImageType(contentType: String) async throws {
        transport.answer("/api/v1/screens/s-gym/preview/image",
                         .init(contentType: contentType, body: Data([0xFF, 0xD8, 0xFF])))
        let image = try await service.previewImage(screenID: "s-gym", maxWidth: 480)
        #expect(image.data == Data([0xFF, 0xD8, 0xFF]))
        #expect(image.contentType == contentType)
    }

    @Test func previewStateReadsTheMetadataEndpoint() async throws {
        transport.answer("/api/v1/screens/s-gym/preview", .init(contentType: "application/json", body: Data(#"""
        {"data":{"screenId":"5d0f6d55-1c1a-4b0f-9f39-1d6c3e1f5b21","status":"unavailable","imageAvailable":false,
         "captureFailureStatus":"sensitive_pin","updatedAt":"2026-12-15T20:00:00Z"}}
        """#.utf8)))
        let state = try await service.previewState(screenID: "s-gym")
        #expect(state.status == "unavailable")
        #expect(state.isProtected)
        #expect(transport.paths == ["/api/v1/screens/s-gym/preview"])
    }

    @Test func previewStateFallsBackToTheDetailForAnUnknownStatus() async throws {
        // A newer Server may add a status to the closed metadata schema. The
        // open screen detail still answers.
        transport.answer("/api/v1/screens/s-gym/preview", .init(contentType: "application/json", body: Data(#"""
        {"data":{"screenId":"5d0f6d55-1c1a-4b0f-9f39-1d6c3e1f5b21","status":"warming","imageAvailable":false,"updatedAt":"2026-12-15T20:00:00Z"}}
        """#.utf8)))
        transport.answer("/api/v1/operations/screens/s-gym", .init(contentType: "application/json", body: Data(
            #"{"data":\#(screenDetailJSON(preview: #"{"status":"available","imageAvailable":true,"capturedAt":"2026-12-15T19:59:50Z"}"#))}"#.utf8)))
        let state = try await service.previewState(screenID: "s-gym")
        #expect(state.status == "available")
        #expect(state.imageAvailable)
    }

    @Test func screenDetailCarriesTheServersPresentations() async throws {
        let detail = screenDetailJSON(preview: #"{"status":"available","imageAvailable":true,"protected":false,"captureAvailable":true}"#)
            .replacingOccurrences(of: #""actions":[]"#, with: #""actions":[],"presentations":[{"id":"watch_live","path":"/__native/modal/live-stream/s-gym","available":true},{"id":"future_thing","path":"/__native/modal/x","available":true}]"#)
        transport.answer("/api/v1/operations/screens/s-gym", .init(contentType: "application/json", body: Data(#"{"data":\#(detail)}"#.utf8)))
        let screen = try await service.screen(id: "s-gym")
        #expect(screen.presentations?.map(\.id) == ["watch_live", "future_thing"])
        #expect(screen.preview?.captureAvailable == true)
    }

    @Test func screenRowsCarryTheirPreview() async throws {
        let row = #"{"id":"s-gym","name":"Gym Board","location":"","status":"online","playback":{"state":"healthy"},"attention":[],"preview":{"status":"available","imageAvailable":true,"capturedAt":"2026-12-15T19:59:50Z","width":1080,"height":1920,"protected":false,"captureAvailable":true}}"#
        transport.answer("/api/v1/operations/screens", .init(contentType: "application/json", body: Data(
            #"{"data":{"generatedAt":"2026-12-15T20:00:00Z","items":[\#(row)],"groups":[]}}"#.utf8)))
        let list = try await service.screens()
        let preview = try #require(list.items.first?.preview)
        #expect(preview.width == 1080 && preview.height == 1920)
        #expect(preview.capturedAt != nil)
    }
}
