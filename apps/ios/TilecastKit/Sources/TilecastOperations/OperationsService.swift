import Foundation
import HTTPTypes
import OpenAPIRuntime
import TilecastClient

/// Every operational read and action that a native client takes. One
/// implementation calls the Server with the device's own credential
/// (`DirectOperationsService`); another relays each request through the
/// paired iPhone (`RelayedOperationsService`). Both return the Server's own
/// answer: neither computes status, attention, or playback.
public protocol OperationsService: Sendable {
    func fleet() async throws(OperationsError) -> FleetStatus
    func screens() async throws(OperationsError) -> ScreenList
    func screen(id: String) async throws(OperationsError) -> ScreenDetail
    func group(id: String) async throws(OperationsError) -> GroupDetail
    func content(search: String?) async throws(OperationsError) -> [ContentItem]
    func activity() async throws(OperationsError) -> ActivityFeed
    func deployment(id: String) async throws(OperationsError) -> DeploymentProgress

    /// Starts or renews the screenshot lease of a visible preview.
    func renewPreview(screenID: String, forceCapture: Bool) async throws(OperationsError)
    /// The screenshot state of one screen, without the rest of its detail.
    func previewState(screenID: String) async throws(OperationsError) -> ScreenPreview
    func previewImage(screenID: String, maxWidth: Int) async throws(OperationsError) -> PreviewImage

    /// Queues one Player command. The answer means only that the Server
    /// queued it.
    func sendCommand(screenID: String, commandType: String, idempotencyKey: String) async throws(OperationsError) -> QueuedCommand
    /// Queues one Player command with the payload its catalog parameters
    /// describe. The Server validates the type and payload.
    func sendCommand(screenID: String, commandType: String, payload: [String: CommandValue]?,
                     idempotencyKey: String) async throws(OperationsError) -> QueuedCommand
    /// Queues one command for each eligible member of a Display Group. The
    /// Server decides the members; the client never fans out a group action.
    func sendGroupCommand(_ request: GroupCommandRequest) async throws(OperationsError) -> GroupCommandOutcome
    /// Starts a Quick Present. The Server applies Takeover precedence.
    func showNow(_ request: ShowNowRequest) async throws(OperationsError)
    func endQuickPresent(id: String) async throws(OperationsError)
    /// Ends an operator Takeover. The Server refuses an emergency or
    /// life-safety Takeover without a reason, and clients never offer one.
    func endTakeover(id: String) async throws(OperationsError)
    func setDefaultContent(_ request: DefaultContentRequest) async throws(OperationsError)
    func acknowledgeIncident(id: String) async throws(OperationsError)
}

extension OperationsService {
    /// A relayed service sends no payload: the Watch offers only commands
    /// without parameters.
    public func sendCommand(screenID: String, commandType: String, payload: [String: CommandValue]?,
                            idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        guard payload?.isEmpty != false else { throw .invalid }
        return try await sendCommand(screenID: screenID, commandType: commandType, idempotencyKey: idempotencyKey)
    }

    /// Reads the screen detail and keeps its preview block. A relayed
    /// service and an older Server use this.
    public func previewState(screenID: String) async throws(OperationsError) -> ScreenPreview {
        try await screen(id: screenID).preview ?? ScreenPreview(status: "unavailable", imageAvailable: false)
    }
}

extension ScreenPreview {
    /// Whether the Player withheld the image because the content is
    /// protected. An unknown sensitive status counts as protected.
    public var isProtected: Bool {
        protected == true || failureStatus?.hasPrefix("sensitive_") == true
    }
}

/// Calls the Server directly with a bearer credential.
public struct DirectOperationsService: OperationsService {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public init(session: NativeAuthSession) {
        client = session.makeClient()
    }

    public func fleet() async throws(OperationsError) -> FleetStatus {
        let output = try await call { try await client.getOperationsFleet() }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func screens() async throws(OperationsError) -> ScreenList {
        let output = try await call { try await client.listOperationsScreens() }
        switch output {
        case .ok(let ok):
            let data = try json { try ok.body.json.data }
            return ScreenList(generatedAt: data.generatedAt, items: data.items, groups: data.groups)
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func screen(id: String) async throws(OperationsError) -> ScreenDetail {
        let output = try await call { try await client.getOperationsScreen(path: .init(id: id)) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func group(id: String) async throws(OperationsError) -> GroupDetail {
        let output = try await call { try await client.getOperationsGroup(path: .init(id: id)) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func content(search: String?) async throws(OperationsError) -> [ContentItem] {
        let trimmed = search?.trimmingCharacters(in: .whitespacesAndNewlines)
        let output = try await call {
            try await client.listOperationsContent(query: .init(search: trimmed?.isEmpty == false ? String(trimmed!.prefix(120)) : nil))
        }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data.items }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .unprocessableContent: throw .invalid
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func activity() async throws(OperationsError) -> ActivityFeed {
        let output = try await call { try await client.listOperationsActivity() }
        switch output {
        case .ok(let ok):
            let data = try json { try ok.body.json.data }
            return ActivityFeed(generatedAt: data.generatedAt, items: data.items)
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func deployment(id: String) async throws(OperationsError) -> DeploymentProgress {
        let output = try await call { try await client.getOperationsDeployment(path: .init(id: id)) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data.deployment }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func renewPreview(screenID: String, forceCapture: Bool) async throws(OperationsError) {
        let output = try await call {
            try await client.renewScreenPreview(path: .init(id: screenID), body: .json(.init(forceCapture: forceCapture)))
        }
        switch output {
        case .ok: return
        case .badRequest: throw .invalid
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    /// Reads the small preview metadata endpoint. Its schema is closed, so
    /// an answer from a newer Server that this client cannot decode falls
    /// back to the screen detail, whose schema is open.
    public func previewState(screenID: String) async throws(OperationsError) -> ScreenPreview {
        let output: Operations.GetScreenPreview.Output
        do {
            output = try await call { try await client.getScreenPreview(path: .init(id: screenID)) }
        } catch .unexpectedResponse {
            return try await screen(id: screenID).preview ?? ScreenPreview(status: "unavailable", imageAvailable: false)
        }
        switch output {
        case .ok(let ok):
            let metadata: PreviewMetadata
            do {
                metadata = try ok.body.json.data
            } catch {
                return try await screen(id: screenID).preview ?? ScreenPreview(status: "unavailable", imageAvailable: false)
            }
            let failure = metadata.captureFailureStatus.flatMap { $0.isEmpty ? nil : $0 }
            return ScreenPreview(
                status: metadata.status.rawValue, imageAvailable: metadata.imageAvailable, capturedAt: metadata.capturedAt,
                width: metadata.width, height: metadata.height, failureStatus: failure,
                protected: failure?.hasPrefix("sensitive_") == true
            )
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func previewImage(screenID: String, maxWidth: Int) async throws(OperationsError) -> PreviewImage {
        let output = try await call {
            try await client.getScreenPreviewImage(path: .init(id: screenID), query: .init(maxWidth: maxWidth))
        }
        switch output {
        case .ok(let ok):
            // The Server sends the stored JPEG or WebP, or a scaled JPEG.
            // Each declared type is its own case; every one is image bytes.
            let (body, contentType): (HTTPBody, String) = switch ok.body {
            case .jpeg(let body): (body, "image/jpeg")
            case .imageWebp(let body): (body, "image/webp")
            case .binary(let body): (body, "application/octet-stream")
            }
            let data: Data
            do {
                data = try await Data(collecting: body, upTo: 600 * 1024)
            } catch {
                throw .unexpectedResponse
            }
            // The capture time comes from the preview metadata, which the
            // screen detail already carries.
            return PreviewImage(data: data, contentType: contentType, capturedAt: nil)
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .conflict: throw .conflict
        case .unprocessableContent: throw .invalid
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func sendCommand(screenID: String, commandType: String, idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        try await sendCommand(screenID: screenID, commandType: commandType, payload: nil, idempotencyKey: idempotencyKey)
    }

    public func sendCommand(screenID: String, commandType: String, payload: [String: CommandValue]?,
                            idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        // Identify requires a bounded duration; an omitted payload is
        // rejected by the Server. Ten seconds is the minimum accepted
        // duration, and the one-tap action uses it.
        var payload = payload ?? [:]
        if commandType == "identify_screen", payload.isEmpty {
            payload["durationSeconds"] = .integer(10)
        }
        let request: Components.Schemas.PlayerCommandRequest
        do {
            request = .init(_type: commandType,
                            payload: payload.isEmpty ? nil : .init(additionalProperties: try CommandValue.container(payload)),
                            idempotencyKey: idempotencyKey)
        } catch {
            throw .invalid
        }
        let sentAt = Date()
        let output: Operations.SendScreenCommand.Output
        do {
            output = try await client.sendScreenCommand(
                path: .init(id: screenID),
                body: .json(request)
            )
        } catch {
            let mapped = OperationsError(thrown: error)
            // The Server answered 2xx in a form this client cannot read. The
            // command may be queued; the idempotency key finds it.
            if mapped == .unexpectedResponse {
                return QueuedCommand(id: nil, idempotencyKey: idempotencyKey, commandType: commandType, sentAt: sentAt)
            }
            throw mapped
        }
        switch output {
        case .accepted(let accepted):
            let id = try? accepted.body.json.data.id
            return QueuedCommand(id: id, idempotencyKey: idempotencyKey, commandType: commandType, sentAt: sentAt)
        case .unprocessableContent: throw .invalid
        case .tooManyRequests: throw .rateLimited
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func sendGroupCommand(_ request: GroupCommandRequest) async throws(OperationsError) -> GroupCommandOutcome {
        guard let type = Operations.CreateOperationsGroupCommand.Input.Body.JsonPayload._TypePayload(rawValue: request.commandType) else {
            throw .invalid
        }
        let output = try await call {
            try await client.createOperationsGroupCommand(
                path: .init(id: request.groupID),
                body: .json(.init(_type: type, fingerprint: request.fingerprint, idempotencyKey: request.idempotencyKey))
            )
        }
        switch output {
        case .accepted(let accepted):
            let data = try json { try accepted.body.json.data }
            return GroupCommandOutcome(
                groupID: data.groupId, commandType: data.commandType, idempotencyKey: data.idempotencyKey,
                members: data.results.map {
                    .init(screenID: $0.screenId, name: $0.name, state: .init(rawValue: $0.state) ?? .unknown,
                          reason: $0.reason, commandID: $0.commandId)
                }
            )
        case .badRequest, .unprocessableContent: throw .invalid
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .conflict: throw .conflict
        case .tooManyRequests: throw .rateLimited
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func showNow(_ request: ShowNowRequest) async throws(OperationsError) {
        guard let duration = Components.Schemas.PresentationOverrideInput.DurationMinutesPayload(rawValue: request.durationMinutes) else {
            throw .invalid
        }
        let input = Components.Schemas.PresentationOverrideInput(
            targetType: request.target == .screen ? .screen : .group,
            targetId: request.targetID,
            contentType: request.contentType == .playlist ? .playlist : .layout,
            contentId: request.contentID,
            durationMinutes: duration,
            afterAction: .resume,
            wakeDisplay: true
        )
        let output = try await accepting { try await client.createPresentationOverride(body: .json(input)) }
        guard let output else { return }
        switch output {
        case .created: return
        case .unauthorized: throw .unauthenticated
        case .notFound: throw .notFound
        case .conflict: throw .conflict
        case .unprocessableContent: throw .invalid
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func endQuickPresent(id: String) async throws(OperationsError) {
        let output = try await accepting {
            try await client.stopPresentationOverride(path: .init(id: id), body: .json(.init(reason: "Ended from Tilecast for Apple Watch")))
        }
        guard let output else { return }
        switch output {
        case .ok: return
        case .unauthorized: throw .unauthenticated
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func endTakeover(id: String) async throws(OperationsError) {
        let output = try await accepting {
            try await client.cancelTakeover(path: .init(id: id), body: .json(.init()))
        }
        guard let output else { return }
        switch output {
        case .ok: return
        case .unauthorized: throw .unauthenticated
        case .conflict: throw .conflict
        case .unprocessableContent: throw .invalid
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func setDefaultContent(_ request: DefaultContentRequest) async throws(OperationsError) {
        let reference: Components.Schemas.PresentationReference = switch request.contentType {
        case .playlist: .case1(.init(playlistId: request.contentID))
        case .layout: .case2(.init(layoutId: request.contentID))
        }
        let output = try await accepting {
            try await client.assignPresentation(path: .init(id: request.screenID), body: .json(reference))
        }
        guard let output else { return }
        switch output {
        case .ok: return
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .conflict: throw .conflict
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func acknowledgeIncident(id: String) async throws(OperationsError) {
        let output = try await accepting {
            try await client.updateIncident(path: .init(id: id), body: .json(.init(action: .acknowledge)))
        }
        guard let output else { return }
        switch output {
        case .ok: return
        case .badRequest, .unprocessableContent: throw .invalid
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    // MARK: Overview

    /// The Overview sections the fleet projection does not carry. The iPhone
    /// reads them directly; the Watch has no Overview.
    public func overview() async throws(OperationsError) -> OperationsOverview {
        let output = try await call { try await client.getOperationsOverview() }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    /// The Server's content health report, filtered to what the caller may
    /// read. An account without any of its capabilities gets `.forbidden`.
    public func contentHealth() async throws(OperationsError) -> ContentHealthReport {
        let output = try await call { try await client.getContentHealth() }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    /// Fleet availability over one window, from Activity.
    public func uptime(window: UptimeWindow) async throws(OperationsError) -> UptimeReport {
        let output = try await call { try await client.getActivityUptime(query: .init(window: window.query)) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .unprocessableContent: throw .invalid
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    // MARK: Helpers

    private func call<Output>(_ operation: () async throws -> Output) async throws(OperationsError) -> Output {
        do {
            return try await operation()
        } catch {
            throw OperationsError(thrown: error)
        }
    }

    /// Runs a mutation whose success body may be a closed schema. A 2xx
    /// body that this client cannot decode means the Server did the work:
    /// the caller refreshes the open projections to see the result, so the
    /// helper returns nil instead of failing.
    private func accepting<Output>(_ operation: () async throws -> Output) async throws(OperationsError) -> Output? {
        do {
            return try await operation()
        } catch {
            let mapped = OperationsError(thrown: error)
            if mapped == .unexpectedResponse { return nil }
            throw mapped
        }
    }

    private func json<Value>(_ read: () throws -> Value) throws(OperationsError) -> Value {
        do {
            return try read()
        } catch {
            throw .unexpectedResponse
        }
    }
}
