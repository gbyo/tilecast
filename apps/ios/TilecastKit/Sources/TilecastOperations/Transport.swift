import Foundation

/// How a request reached the Server.
public enum OperationsTransport: Equatable, Sendable {
    /// The Watch's own delegated grant.
    case direct
    /// Relayed through the paired iPhone.
    case iPhone
}

/// The Watch's direct connection with the iPhone relay behind it. A read
/// that cannot reach the Server directly tries the relay, because a read
/// changes nothing. A mutation uses one transport only: a request that
/// timed out may still have run, so it is never sent again another way.
/// The person sees the failure and decides.
public final class FallbackOperationsService: OperationsService, @unchecked Sendable {
    private let primary: any OperationsService
    private let primaryTransport: OperationsTransport
    private let fallback: (any OperationsService)?
    private let lock = NSLock()
    private var _lastSuccess: OperationsTransport?
    private let onResult: (@Sendable (OperationsTransport?) -> Void)?

    /// `onResult` hears the transport of each answer, or nil when neither
    /// transport reached the Server.
    public init(primary: any OperationsService, transport: OperationsTransport, fallback: (any OperationsService)?,
                onResult: (@Sendable (OperationsTransport?) -> Void)? = nil) {
        self.primary = primary
        primaryTransport = transport
        self.fallback = fallback
        self.onResult = onResult
    }

    /// The transport of the last answer from the Server, or nil after a
    /// request that reached it by neither transport.
    public var lastSuccess: OperationsTransport? { lock.withLock { _lastSuccess } }

    private func record(_ transport: OperationsTransport?) {
        lock.withLock { _lastSuccess = transport }
        onResult?(transport)
    }

    /// Whether the failure says the Server was not reached. Any answer from
    /// the Server, a refusal included, ends the attempt.
    static func unreached(_ error: OperationsError) -> Bool {
        error == .unavailable || error == .relayUnreachable
    }

    private func read<Value>(_ body: (any OperationsService) async throws(OperationsError) -> Value) async throws(OperationsError) -> Value {
        do {
            let value = try await body(primary)
            record(primaryTransport)
            return value
        } catch {
            guard Self.unreached(error), let fallback, !Task.isCancelled else {
                record(Self.unreached(error) ? nil : primaryTransport)
                throw error
            }
            do {
                let value = try await body(fallback)
                record(.iPhone)
                return value
            } catch let second {
                record(Self.unreached(second) ? nil : .iPhone)
                throw second
            }
        }
    }

    private func mutate<Value>(_ body: (any OperationsService) async throws(OperationsError) -> Value) async throws(OperationsError) -> Value {
        do {
            let value = try await body(primary)
            record(primaryTransport)
            return value
        } catch {
            record(Self.unreached(error) ? nil : primaryTransport)
            throw error
        }
    }

    public func fleet() async throws(OperationsError) -> FleetStatus { try await read { s throws(OperationsError) in try await s.fleet() } }
    public func screens() async throws(OperationsError) -> ScreenList { try await read { s throws(OperationsError) in try await s.screens() } }
    public func screen(id: String) async throws(OperationsError) -> ScreenDetail { try await read { s throws(OperationsError) in try await s.screen(id: id) } }
    public func group(id: String) async throws(OperationsError) -> GroupDetail { try await read { s throws(OperationsError) in try await s.group(id: id) } }
    public func content(search: String?) async throws(OperationsError) -> [ContentItem] {
        try await read { s throws(OperationsError) in try await s.content(search: search) }
    }
    public func activity() async throws(OperationsError) -> ActivityFeed { try await read { s throws(OperationsError) in try await s.activity() } }
    public func deployment(id: String) async throws(OperationsError) -> DeploymentProgress {
        try await read { s throws(OperationsError) in try await s.deployment(id: id) }
    }
    public func previewImage(screenID: String, maxWidth: Int) async throws(OperationsError) -> PreviewImage {
        try await read { s throws(OperationsError) in try await s.previewImage(screenID: screenID, maxWidth: maxWidth) }
    }

    /// Renewing a lease only extends it, so a renewal may use the relay.
    /// A capture request asks the Player to work, and uses one transport.
    public func previewState(screenID: String) async throws(OperationsError) -> ScreenPreview {
        try await read { s throws(OperationsError) in try await s.previewState(screenID: screenID) }
    }

    public func renewPreview(screenID: String, forceCapture: Bool) async throws(OperationsError) {
        if forceCapture {
            try await mutate { s throws(OperationsError) in try await s.renewPreview(screenID: screenID, forceCapture: true) }
        } else {
            try await read { s throws(OperationsError) in try await s.renewPreview(screenID: screenID, forceCapture: false) }
        }
    }

    public func sendCommand(screenID: String, commandType: String, idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        try await mutate { s throws(OperationsError) in
            try await s.sendCommand(screenID: screenID, commandType: commandType, idempotencyKey: idempotencyKey)
        }
    }
    public func sendCommand(screenID: String, commandType: String, payload: [String: CommandValue]?,
                            idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        try await mutate { s throws(OperationsError) in
            try await s.sendCommand(screenID: screenID, commandType: commandType, payload: payload, idempotencyKey: idempotencyKey)
        }
    }
    public func sendGroupCommand(_ request: GroupCommandRequest) async throws(OperationsError) -> GroupCommandOutcome {
        try await mutate { s throws(OperationsError) in try await s.sendGroupCommand(request) }
    }
    public func showNow(_ request: ShowNowRequest) async throws(OperationsError) { try await mutate { s throws(OperationsError) in try await s.showNow(request) } }
    public func endQuickPresent(id: String) async throws(OperationsError) { try await mutate { s throws(OperationsError) in try await s.endQuickPresent(id: id) } }
    public func endTakeover(id: String) async throws(OperationsError) { try await mutate { s throws(OperationsError) in try await s.endTakeover(id: id) } }
    public func setDefaultContent(_ request: DefaultContentRequest) async throws(OperationsError) {
        try await mutate { s throws(OperationsError) in try await s.setDefaultContent(request) }
    }
    public func acknowledgeIncident(id: String) async throws(OperationsError) {
        try await mutate { s throws(OperationsError) in try await s.acknowledgeIncident(id: id) }
    }
}
