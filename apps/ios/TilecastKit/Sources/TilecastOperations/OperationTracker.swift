import Foundation
import Observation

/// One action a person took, followed until the Server shows its result.
/// The tracker owns it, not the view that started it, so the person can
/// leave the progress view and find the action again in the pending list.
public struct TrackedOperation: Identifiable, Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case screen(id: String, name: String)
        case group(id: String, name: String)

        fileprivate func sameIdentity(as other: Self) -> Bool {
            switch (self, other) {
            case (.screen(let a, _), .screen(let b, _)), (.group(let a, _), .group(let b, _)): a == b
            default: false
            }
        }

        public var name: String {
            switch self {
            case .screen(_, let name), .group(_, let name): name
            }
        }
    }

    public enum Kind: Equatable, Sendable {
        case command(type: String)
        case showNow(contentID: String, contentName: String)

        fileprivate func sameIdentity(as other: Self) -> Bool {
            switch (self, other) {
            case (.command(let a), .command(let b)), (.showNow(let a, _), .showNow(let b, _)): a == b
            default: false
            }
        }
    }

    /// One screen the action reached.
    public struct Member: Identifiable, Equatable, Sendable {
        public var screenID: String
        public var name: String
        public var phase: CommandPhase
        /// The Server's reason code when it skipped or refused the member.
        public var reason: String?
        public var commandID: String?
        public var id: String { screenID }
    }

    /// The action as a whole.
    public enum Phase: Equatable, Sendable {
        case sending
        /// Queued commands that have not all finished.
        case inProgress
        case succeeded
        /// Some members succeeded and some did not.
        case partial
        case failed
        /// The Server accepted the request, and this client cannot see the
        /// result yet.
        case unconfirmed
        case showNow(ShowNowPhase)
        /// The request did not reach the Server, or the Server refused it.
        case refused(OperationsError)

        public var isFinal: Bool {
            switch self {
            case .succeeded, .partial, .failed, .refused, .unconfirmed: true
            case .showNow(let phase): phase.isFinal
            case .sending, .inProgress: false
            }
        }
    }

    /// The idempotency key of a command, or a local ID for Show Now.
    public let id: UUID
    public let serverID: UUID
    public let installationID: UUID
    public let target: Target
    public let kind: Kind
    public let startedAt: Date
    public internal(set) var members: [Member]
    public internal(set) var phase: Phase
}

/// Where a Show Now is, from what the Server reports.
public enum ShowNowPhase: Equatable, Sendable {
    /// The Server accepted it. The playback plan does not select it yet.
    case submitted
    /// The playback plan selects it. The Player has not reported it.
    case preparing
    /// The Player reports this content.
    case playing
    /// A Takeover outranks it on this screen. It shows when the Takeover ends.
    case blockedByTakeover
    /// The group session is active. `blocked` members show a Takeover.
    case groupActive(blocked: Int)
    /// It is no longer active: it ended, expired, or someone ended it.
    case ended

    public var isFinal: Bool {
        switch self {
        case .playing, .ended, .groupActive: true
        case .submitted, .preparing, .blockedByTakeover: false
        }
    }

    /// The phase that a screen detail shows for content that a Show Now
    /// started. Only the Player's own report counts as playing.
    public static func evaluate(_ detail: ScreenDetail, contentID: String) -> ShowNowPhase? {
        let active = detail.overrides.contains { $0.kind == "quick_present" && $0.contentId == contentID }
        let selected = detail.expected.source == "quick_present" && detail.expected.contentId == contentID
        if selected {
            let reported = [detail.actual.presentation, detail.actual.content].contains { $0?.id == contentID }
            return reported ? .playing : .preparing
        }
        guard active else { return nil }
        return detail.expected.source == "takeover" ? .blockedByTakeover : .submitted
    }

    /// The phase that a group projection shows for a group Show Now.
    public static func evaluate(_ detail: GroupDetail, contentID: String) -> ShowNowPhase? {
        guard detail.overrides.contains(where: { $0.kind == "quick_present" && $0.contentId == contentID }) else { return nil }
        return .groupActive(blocked: detail.summary.takeoverScreens)
    }
}

/// Sends actions and follows them through the Server's projections. It
/// never retries a mutation and never sends the same action twice while one
/// is still in progress.
@MainActor
@Observable
public final class OperationTracker {
    public private(set) var operations: [TrackedOperation] = []

    @ObservationIgnored private var tasks: [UUID: Task<Void, Never>] = [:]
    @ObservationIgnored private let interval: Duration
    @ObservationIgnored private let timeout: TimeInterval
    @ObservationIgnored private let now: @Sendable () -> Date

    /// How many finished operations the list keeps.
    public static let historyLimit = 8

    public init(interval: Duration = .seconds(3), timeout: TimeInterval = 90, now: @escaping @Sendable () -> Date = { .now }) {
        self.interval = interval
        self.timeout = timeout
        self.now = now
    }

    public var pending: [TrackedOperation] { operations.filter { !$0.phase.isFinal } }

    public func operation(_ id: UUID) -> TrackedOperation? {
        operations.first { $0.id == id }
    }

    /// The unfinished operation of this kind on this target, if any.
    public func inProgress(target: TrackedOperation.Target, kind: TrackedOperation.Kind, serverID: UUID) -> TrackedOperation? {
        operations.first {
            $0.serverID == serverID && $0.target.sameIdentity(as: target)
                && $0.kind.sameIdentity(as: kind) && !$0.phase.isFinal
        }
    }

    // MARK: Starting

    /// Queues a command for one screen and follows it. A second request for
    /// the same command on the same screen returns the one in progress.
    @discardableResult
    public func sendCommand(_ commandType: String, payload: [String: CommandValue]? = nil, screenID: String, screenName: String,
                            serverID: UUID, installationID: UUID, service: any OperationsService) -> UUID {
        let target = TrackedOperation.Target.screen(id: screenID, name: screenName)
        let kind = TrackedOperation.Kind.command(type: commandType)
        if let existing = inProgress(target: target, kind: kind, serverID: serverID) { return existing.id }
        let key = UUID()
        insert(TrackedOperation(id: key, serverID: serverID, installationID: installationID, target: target, kind: kind,
                                startedAt: now(), members: [.init(screenID: screenID, name: screenName, phase: .sending)], phase: .sending))
        tasks[key] = Task { [weak self] in
            let queued: QueuedCommand
            do {
                queued = try await service.sendCommand(screenID: screenID, commandType: commandType, payload: payload,
                                                       idempotencyKey: key.uuidString.lowercased())
            } catch {
                self?.update(key) { $0.phase = .refused(OperationsError(thrown: error)); $0.members[0].phase = .failed(resultCode: nil) }
                return
            }
            self?.update(key) {
                $0.phase = .inProgress
                $0.members[0].phase = .queued
                $0.members[0].commandID = queued.id
            }
            await self?.follow(key, service: service) { service in
                let detail = try await service.screen(id: screenID)
                return CommandProgress.find(queued, in: detail).map { [screenID: CommandPhase(state: $0.state, resultCode: $0.resultCode)] } ?? [:]
            }
        }
        return key
    }

    /// Sends one group action. The Server picks the members; the result
    /// lists each one.
    @discardableResult
    public func sendGroupCommand(_ action: GroupAction, groupID: String, groupName: String,
                                 serverID: UUID, installationID: UUID, service: any OperationsService) -> UUID {
        let target = TrackedOperation.Target.group(id: groupID, name: groupName)
        let kind = TrackedOperation.Kind.command(type: action.commandType)
        if let existing = inProgress(target: target, kind: kind, serverID: serverID) { return existing.id }
        let key = UUID()
        insert(TrackedOperation(id: key, serverID: serverID, installationID: installationID, target: target, kind: kind,
                                startedAt: now(), members: [], phase: .sending))
        let request = GroupCommandRequest(groupID: groupID, commandType: action.commandType,
                                          fingerprint: action.fingerprint, idempotencyKey: key.uuidString.lowercased())
        tasks[key] = Task { [weak self] in
            let outcome: GroupCommandOutcome
            do {
                outcome = try await service.sendGroupCommand(request)
            } catch {
                self?.update(key) { $0.phase = .refused(OperationsError(thrown: error)) }
                return
            }
            self?.update(key) {
                $0.members = outcome.members.map { member in
                    let phase: CommandPhase = switch member.state {
                    case .queued: .queued
                    case .skipped: .cancelled
                    case .failed, .unknown: .failed(resultCode: member.reason)
                    }
                    return .init(screenID: member.screenID, name: member.name, phase: phase, reason: member.reason, commandID: member.commandID)
                }
                $0.phase = Self.summary($0.members)
            }
            let commands = Dictionary(outcome.queued.compactMap { member in member.commandID.map { ($0, member.screenID) } },
                                      uniquingKeysWith: { first, _ in first })
            guard !commands.isEmpty else { return }
            await self?.follow(key, service: service) { service in
                let detail = try await service.group(id: groupID)
                var phases: [String: CommandPhase] = [:]
                for command in detail.commands {
                    if let screen = commands[command.id] {
                        phases[screen] = CommandPhase(state: command.state, resultCode: command.resultCode)
                    }
                }
                return phases
            }
        }
        return key
    }

    /// Starts a Show Now and follows it until the Player reports the
    /// content, a Takeover holds it back, or it ends.
    @discardableResult
    public func showNow(_ request: ShowNowRequest, contentName: String, targetName: String,
                        serverID: UUID, installationID: UUID, service: any OperationsService) -> UUID {
        let target: TrackedOperation.Target = request.target == .screen
            ? .screen(id: request.targetID, name: targetName) : .group(id: request.targetID, name: targetName)
        let kind = TrackedOperation.Kind.showNow(contentID: request.contentID, contentName: contentName)
        if let existing = inProgress(target: target, kind: kind, serverID: serverID) { return existing.id }
        let key = UUID()
        insert(TrackedOperation(id: key, serverID: serverID, installationID: installationID, target: target, kind: kind,
                                startedAt: now(), members: [], phase: .sending))
        tasks[key] = Task { [weak self] in
            do {
                try await service.showNow(request)
            } catch {
                self?.update(key) { $0.phase = .refused(OperationsError(thrown: error)) }
                return
            }
            self?.update(key) { $0.phase = .showNow(.submitted) }
            await self?.followShowNow(key, request: request, service: service)
        }
        return key
    }

    // MARK: Ending

    /// Stops following every operation of a server, for a sign-out, a
    /// changed installation, or a removed server. Late answers are dropped.
    public func discard(serverID: UUID) {
        for operation in operations where operation.serverID == serverID {
            tasks.removeValue(forKey: operation.id)?.cancel()
        }
        operations.removeAll { $0.serverID == serverID }
    }

    /// Removes finished operations from the list.
    public func clearFinished() {
        operations.removeAll { $0.phase.isFinal }
    }

    // MARK: Following

    private func insert(_ operation: TrackedOperation) {
        operations.insert(operation, at: 0)
        trimHistory()
    }

    private func trimHistory() {
        var finished = 0
        operations.removeAll { item in
            guard item.phase.isFinal else { return false }
            finished += 1
            return finished > Self.historyLimit
        }
    }

    private func update(_ id: UUID, _ change: (inout TrackedOperation) -> Void) {
        guard let index = operations.firstIndex(where: { $0.id == id }) else { return }
        change(&operations[index])
        if operations[index].phase.isFinal {
            tasks[id] = nil
            trimHistory()
        }
    }

    /// Polls until every queued member is final or the timeout passes. A
    /// failed read does not end the poll.
    private func follow(_ id: UUID, service: any OperationsService,
                        read: @escaping @Sendable (any OperationsService) async throws -> [String: CommandPhase]) async {
        let started = now()
        while !Task.isCancelled {
            try? await Task.sleep(for: interval)
            guard !Task.isCancelled else { return }
            if let phases = try? await read(service) {
                update(id) { operation in
                    for index in operation.members.indices {
                        if let phase = phases[operation.members[index].screenID] { operation.members[index].phase = phase }
                    }
                    operation.phase = Self.summary(operation.members)
                }
            }
            guard let operation = operation(id), !operation.phase.isFinal else { return }
            if now().timeIntervalSince(started) >= timeout {
                update(id) { operation in
                    for index in operation.members.indices where !operation.members[index].phase.isFinal {
                        operation.members[index].phase = .unconfirmed
                    }
                    operation.phase = .unconfirmed
                }
                return
            }
        }
    }

    private func followShowNow(_ id: UUID, request: ShowNowRequest, service: any OperationsService) async {
        let started = now()
        var seen = false
        while !Task.isCancelled {
            try? await Task.sleep(for: interval)
            guard !Task.isCancelled else { return }
            var phase: ShowNowPhase?
            var read = false
            do {
                switch request.target {
                case .screen:
                    phase = ShowNowPhase.evaluate(try await service.screen(id: request.targetID), contentID: request.contentID)
                case .group:
                    phase = ShowNowPhase.evaluate(try await service.group(id: request.targetID), contentID: request.contentID)
                }
                read = true
            } catch {}
            guard !Task.isCancelled else { return }
            if read {
                if let phase {
                    seen = true
                    update(id) { $0.phase = .showNow(phase) }
                } else if seen {
                    update(id) { $0.phase = .showNow(.ended) }
                }
            }
            guard let operation = operation(id), !operation.phase.isFinal else { return }
            if now().timeIntervalSince(started) >= timeout {
                update(id) { $0.phase = .unconfirmed }
                return
            }
        }
    }

    /// The phase of a whole action from its members' phases.
    static func summary(_ members: [TrackedOperation.Member]) -> TrackedOperation.Phase {
        let sent = members.filter { $0.phase != .cancelled }
        guard !sent.isEmpty else { return .failed }
        if sent.contains(where: { !$0.phase.isFinal && $0.phase != .unconfirmed }) { return .inProgress }
        let succeeded = sent.filter { $0.phase == .succeeded }.count
        if succeeded == members.count { return .succeeded }
        if succeeded > 0 { return .partial }
        if sent.allSatisfy({ $0.phase == .unconfirmed }) { return .unconfirmed }
        return .failed
    }
}
