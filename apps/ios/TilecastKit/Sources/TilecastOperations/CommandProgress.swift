import Foundation

/// Where a Player command is, from the moment a person taps until the
/// Player reports a result. The phases follow the persistent command states
/// that the Server records; this type only names them for display. Success
/// is reported only when the Server says the Player succeeded.
public enum CommandPhase: Equatable, Sendable {
    /// The request is on its way to the Server.
    case sending
    /// The Server queued the command. The Player has not received it.
    case queued
    /// The Player received the command.
    case delivered
    /// The Player started the command.
    case running
    case succeeded
    /// The Player reported a failure, with its safe result code.
    case failed(resultCode: String?)
    /// The command expired before the Player ran it.
    case expired
    case cancelled
    /// The Server queued the command, but this client cannot see its state
    /// yet. The person can check again.
    case unconfirmed

    public var isFinal: Bool {
        switch self {
        case .succeeded, .failed, .expired, .cancelled: true
        default: false
        }
    }

    /// The phase of a command state from the screen detail. An unknown
    /// state from a newer Server is shown as `unconfirmed`, never as a
    /// success.
    public init(state: String, resultCode: String?) {
        switch state {
        case "pending": self = .queued
        case "delivered", "acknowledged": self = .delivered
        case "running": self = .running
        case "succeeded": self = .succeeded
        case "failed": self = .failed(resultCode: resultCode)
        case "expired": self = .expired
        case "cancelled": self = .cancelled
        default: self = .unconfirmed
        }
    }
}

/// Follows one queued command through the screen detail projection.
public struct CommandProgress: Sendable {
    public let service: any OperationsService
    public let screenID: String
    public let queued: QueuedCommand
    /// How long to follow the command before reporting `unconfirmed`.
    public let timeout: TimeInterval
    public let interval: Duration

    public init(service: any OperationsService, screenID: String, queued: QueuedCommand, timeout: TimeInterval = 90, interval: Duration = .seconds(3)) {
        self.service = service
        self.screenID = screenID
        self.queued = queued
        self.timeout = timeout
        self.interval = interval
    }

    /// The command in a screen detail, found by ID or by idempotency key.
    public static func find(_ queued: QueuedCommand, in detail: ScreenDetail) -> ScreenCommand? {
        detail.commands.first { command in
            if let id = queued.id, command.id == id { return true }
            return command.idempotencyKey == queued.idempotencyKey
        }
    }

    /// Yields each new phase until the command is final, the task is
    /// cancelled, or the timeout passes. A read failure does not end the
    /// stream early: the next poll tries again.
    public func phases(now: @escaping @Sendable () -> Date = { .now }) -> AsyncStream<CommandPhase> {
        AsyncStream { continuation in
            let task = Task {
                let started = now()
                var last: CommandPhase = .queued
                continuation.yield(last)
                while !Task.isCancelled {
                    if let detail = try? await service.screen(id: screenID),
                       let command = Self.find(queued, in: detail) {
                        let phase = CommandPhase(state: command.state, resultCode: command.resultCode)
                        if phase != last {
                            last = phase
                            continuation.yield(phase)
                        }
                        if phase.isFinal { break }
                    }
                    if now().timeIntervalSince(started) >= timeout {
                        continuation.yield(.unconfirmed)
                        break
                    }
                    try? await Task.sleep(for: interval)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
