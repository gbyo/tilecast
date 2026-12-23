import Foundation

/// JSON coding for every value that crosses between the iPhone and the
/// Watch or that is written to an App Group container. Both sides use the
/// same strategies, so a generated type survives the round trip.
public enum OperationsCoding {
    public static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        }
        return encoder
    }

    public static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) { return date }
            return try Date.ISO8601FormatStyle().parse(text)
        }
        return decoder
    }
}

/// One request that the Watch asks the iPhone to send to the Server for it.
/// It names the server profile so that a reply can never apply to another
/// installation.
public struct RelayRequest: Codable, Sendable {
    public enum Operation: Codable, Sendable, Equatable {
        case fleet
        case screens
        case screen(id: String)
        case group(id: String)
        case content(search: String?)
        case activity
        case deployment(id: String)
        case renewPreview(screenID: String, forceCapture: Bool)
        case previewImage(screenID: String, maxWidth: Int)
        case sendCommand(screenID: String, commandType: String, idempotencyKey: String)
        case sendGroupCommand(GroupCommandRequest)
        case showNow(ShowNowRequest)
        case endQuickPresent(id: String)
        case endTakeover(id: String)
        case setDefaultContent(DefaultContentRequest)
        case acknowledgeIncident(id: String)
    }

    public var serverID: UUID
    public var installationID: UUID
    public var operation: Operation

    public init(serverID: UUID, installationID: UUID, operation: Operation) {
        self.serverID = serverID
        self.installationID = installationID
        self.operation = operation
    }
}

/// The iPhone's answer to one `RelayRequest`.
public enum RelayResponse: Codable, Sendable {
    case fleet(FleetStatus)
    case screens(ScreenList)
    case screen(ScreenDetail)
    case group(GroupDetail)
    case content([ContentItem])
    case activity(ActivityFeed)
    case deployment(DeploymentProgress)
    case previewImage(PreviewImage)
    case queued(QueuedCommand)
    case groupQueued(GroupCommandOutcome)
    case done
    case failed(OperationsError)
}

/// How the Watch sends one relay message and waits for its reply. The
/// WatchConnectivity adapter sends it with `sendMessageData`, which needs a
/// reachable iPhone. It never queues a request for later delivery.
public protocol RelayChannel: Sendable {
    func send(_ request: Data) async throws(OperationsError) -> Data
}

/// Runs operational requests through the paired iPhone. Used when the Watch
/// has no credential of its own, or when the iPhone is the faster path.
public struct RelayedOperationsService: OperationsService {
    public let serverID: UUID
    public let installationID: UUID
    private let channel: any RelayChannel

    public init(serverID: UUID, installationID: UUID, channel: any RelayChannel) {
        self.serverID = serverID
        self.installationID = installationID
        self.channel = channel
    }

    public func fleet() async throws(OperationsError) -> FleetStatus {
        guard case .fleet(let value) = try await relay(.fleet) else { throw .unexpectedResponse }
        return value
    }

    public func screens() async throws(OperationsError) -> ScreenList {
        guard case .screens(let value) = try await relay(.screens) else { throw .unexpectedResponse }
        return value
    }

    public func screen(id: String) async throws(OperationsError) -> ScreenDetail {
        guard case .screen(let value) = try await relay(.screen(id: id)) else { throw .unexpectedResponse }
        return value
    }

    public func group(id: String) async throws(OperationsError) -> GroupDetail {
        guard case .group(let value) = try await relay(.group(id: id)) else { throw .unexpectedResponse }
        return value
    }

    public func content(search: String?) async throws(OperationsError) -> [ContentItem] {
        guard case .content(let value) = try await relay(.content(search: search)) else { throw .unexpectedResponse }
        return value
    }

    public func activity() async throws(OperationsError) -> ActivityFeed {
        guard case .activity(let value) = try await relay(.activity) else { throw .unexpectedResponse }
        return value
    }

    public func deployment(id: String) async throws(OperationsError) -> DeploymentProgress {
        guard case .deployment(let value) = try await relay(.deployment(id: id)) else { throw .unexpectedResponse }
        return value
    }

    public func renewPreview(screenID: String, forceCapture: Bool) async throws(OperationsError) {
        try await expectDone(.renewPreview(screenID: screenID, forceCapture: forceCapture))
    }

    public func previewImage(screenID: String, maxWidth: Int) async throws(OperationsError) -> PreviewImage {
        guard case .previewImage(let value) = try await relay(.previewImage(screenID: screenID, maxWidth: maxWidth)) else {
            throw .unexpectedResponse
        }
        return value
    }

    public func sendCommand(screenID: String, commandType: String, idempotencyKey: String) async throws(OperationsError) -> QueuedCommand {
        guard case .queued(let value) = try await relay(.sendCommand(screenID: screenID, commandType: commandType, idempotencyKey: idempotencyKey)) else {
            throw .unexpectedResponse
        }
        return value
    }

    public func sendGroupCommand(_ request: GroupCommandRequest) async throws(OperationsError) -> GroupCommandOutcome {
        guard case .groupQueued(let value) = try await relay(.sendGroupCommand(request)) else { throw .unexpectedResponse }
        return value
    }

    public func showNow(_ request: ShowNowRequest) async throws(OperationsError) {
        try await expectDone(.showNow(request))
    }

    public func endQuickPresent(id: String) async throws(OperationsError) {
        try await expectDone(.endQuickPresent(id: id))
    }

    public func endTakeover(id: String) async throws(OperationsError) {
        try await expectDone(.endTakeover(id: id))
    }

    public func setDefaultContent(_ request: DefaultContentRequest) async throws(OperationsError) {
        try await expectDone(.setDefaultContent(request))
    }

    public func acknowledgeIncident(id: String) async throws(OperationsError) {
        try await expectDone(.acknowledgeIncident(id: id))
    }

    private func expectDone(_ operation: RelayRequest.Operation) async throws(OperationsError) {
        guard case .done = try await relay(operation) else { throw .unexpectedResponse }
    }

    private func relay(_ operation: RelayRequest.Operation) async throws(OperationsError) -> RelayResponse {
        let request = RelayRequest(serverID: serverID, installationID: installationID, operation: operation)
        let encoded: Data
        do {
            encoded = try OperationsCoding.encoder().encode(request)
        } catch {
            throw .unexpectedResponse
        }
        let reply = try await channel.send(encoded)
        let response: RelayResponse
        do {
            response = try OperationsCoding.decoder().decode(RelayResponse.self, from: reply)
        } catch {
            throw .unexpectedResponse
        }
        if case .failed(let error) = response { throw error }
        return response
    }
}

/// The iPhone side of the relay. It answers a request only for a profile
/// whose installation matches, through that profile's own native session.
public struct RelayResponder: Sendable {
    /// Resolves the service for a profile and installation, or nil when the
    /// iPhone has no verified, signed-in session for it.
    public typealias ServiceLookup = @Sendable (_ serverID: UUID, _ installationID: UUID) async -> (any OperationsService)?

    private let lookup: ServiceLookup

    public init(lookup: @escaping ServiceLookup) {
        self.lookup = lookup
    }

    /// Answers one encoded request with one encoded response. It never
    /// throws: every failure becomes a `failed` response.
    public func respond(to data: Data) async -> Data {
        let response: RelayResponse
        if let request = try? OperationsCoding.decoder().decode(RelayRequest.self, from: data) {
            if let service = await lookup(request.serverID, request.installationID) {
                response = await Self.perform(request.operation, with: service)
            } else {
                response = .failed(.unauthenticated)
            }
        } else {
            response = .failed(.unexpectedResponse)
        }
        return (try? OperationsCoding.encoder().encode(response))
            ?? (try! OperationsCoding.encoder().encode(RelayResponse.failed(.unexpectedResponse)))
    }

    static func perform(_ operation: RelayRequest.Operation, with service: any OperationsService) async -> RelayResponse {
        do {
            switch operation {
            case .fleet: return .fleet(try await service.fleet())
            case .screens: return .screens(try await service.screens())
            case .screen(let id): return .screen(try await service.screen(id: id))
            case .group(let id): return .group(try await service.group(id: id))
            case .content(let search): return .content(try await service.content(search: search))
            case .activity: return .activity(try await service.activity())
            case .deployment(let id): return .deployment(try await service.deployment(id: id))
            case .renewPreview(let screenID, let force):
                try await service.renewPreview(screenID: screenID, forceCapture: force)
                return .done
            case .previewImage(let screenID, let maxWidth):
                return .previewImage(try await service.previewImage(screenID: screenID, maxWidth: maxWidth))
            case .sendCommand(let screenID, let type, let key):
                return .queued(try await service.sendCommand(screenID: screenID, commandType: type, idempotencyKey: key))
            case .sendGroupCommand(let request):
                return .groupQueued(try await service.sendGroupCommand(request))
            case .showNow(let request):
                try await service.showNow(request)
                return .done
            case .endQuickPresent(let id):
                try await service.endQuickPresent(id: id)
                return .done
            case .endTakeover(let id):
                try await service.endTakeover(id: id)
                return .done
            case .setDefaultContent(let request):
                try await service.setDefaultContent(request)
                return .done
            case .acknowledgeIncident(let id):
                try await service.acknowledgeIncident(id: id)
                return .done
            }
        } catch {
            return .failed(error)
        }
    }
}
