import Foundation
import OpenAPIRuntime
import TilecastClient

/// The Player settings of a screen or Display Group as the Server groups
/// and labels them. The Server picks each setting's control, so a new
/// registry setting needs no app release.
public typealias PlayerSettings = Components.Schemas.OperationsPlayerSettings
public typealias PlayerSettingSection = Components.Schemas.OperationsSettingSection
public typealias PlayerSetting = Components.Schemas.OperationsSetting
public typealias PlayerSettingValue = Components.Schemas.OperationsSettingValue
/// The screens a default-content change reaches, with its fingerprint.
public typealias AssignmentScope = Components.Schemas.AssignmentScope
public typealias PlaylistAssignment = Components.Schemas.ScreenPlaylistAssignment

extension PlayerSetting {
    /// The controls this client renders natively. Another control opens
    /// Studio.
    public static let nativeControls: Set<String> = [
        "toggle", "number", "decimal", "bytes", "percent", "choice", "text",
    ]

    public var isNativelyEditable: Bool { Self.nativeControls.contains(control) }
}

extension AssignmentScope {
    /// The change reaches more than this one screen.
    public var reachesGroup: Bool { kind == "group" }
}

/// The screen management calls of the iPhone and iPad app: the command
/// catalog, Player settings, and default-content assignment guarded by the
/// confirmed scope. Every call goes to the endpoint that owns the change;
/// none is retried on its own after it may have reached the Server.
public struct ScreenManagementService: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public init(session: NativeAuthSession) {
        client = session.makeClient()
    }

    /// Every native command, localized, for a selection of screens.
    public func commandCatalog() async throws(OperationsError) -> [CommandAction] {
        let output = try await call { try await client.listOperationsCommands() }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data.items }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func playerSettings(screenID: String) async throws(OperationsError) -> PlayerSettings {
        let output = try await call { try await client.getOperationsScreenSettings(path: .init(id: screenID)) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    public func playerSettings(groupID: String) async throws(OperationsError) -> PlayerSettings {
        let output = try await call { try await client.getOperationsGroupSettings(path: .init(id: groupID)) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .unauthorized: throw .unauthenticated
        case .forbidden: throw .forbidden
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    /// Replaces the target's whole override document. `conflict` means the
    /// revision is stale: the caller reads the settings again.
    public func savePlayerSettings(_ draft: PlayerSettingsDraft) async throws(OperationsError) {
        let values: Components.Schemas.PolicyUpdate.ValuesPayload
        do {
            values = .init(additionalProperties: try OpenAPIObjectContainer(unvalidatedValue: draft.document))
        } catch {
            throw .invalid
        }
        let update = Components.Schemas.PolicyUpdate(revision: draft.revision, priority: draft.priority, values: values)
        switch draft.target {
        case .screen(let id):
            let output = try await accepting { try await client.putScreenPolicy(path: .init(id: id), body: .json(update)) }
            guard let output else { return }
            switch output {
            case .ok: return
            case .conflict: throw .conflict
            case .undocumented(let status, _): throw OperationsError(status: status)
            }
        case .group(let id):
            let output = try await accepting { try await client.putGroupPolicy(path: .init(id: id), body: .json(update)) }
            guard let output else { return }
            switch output {
            case .ok: return
            case .conflict: throw .conflict
            case .undocumented(let status, _): throw OperationsError(status: status)
            }
        }
    }

    /// The screen's assignment, with the scope a change would reach.
    public func assignment(screenID: String) async throws(OperationsError) -> PlaylistAssignment {
        let output = try await call { try await client.getPlaylistAssignment(path: .init(id: screenID)) }
        switch output {
        case .ok(let ok): return try json { try ok.body.json.data }
        case .notFound: throw .notFound
        case .undocumented(let status, _): throw OperationsError(status: status)
        }
    }

    /// Sets the default content. With the scope fingerprint the person
    /// confirmed, the Server refuses with `conflict` when the screens it
    /// reaches have changed since.
    public func assignDefaultContent(screenID: String, contentType: ShowNowRequest.ContentType, contentID: String,
                                     expectedScope: String?) async throws(OperationsError) {
        let reference: Components.Schemas.PresentationReference = switch contentType {
        case .playlist: .case1(.init(playlistId: contentID))
        case .layout: .case2(.init(layoutId: contentID))
        }
        let output = try await accepting {
            try await client.assignPresentation(path: .init(id: screenID), query: .init(expectedScope: expectedScope),
                                                body: .json(reference))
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

    /// Removes the default content, guarded like `assignDefaultContent`.
    public func clearDefaultContent(screenID: String, expectedScope: String?) async throws(OperationsError) {
        let output = try await accepting {
            try await client.removePlaylistAssignment(path: .init(id: screenID), query: .init(expectedScope: expectedScope))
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

    // MARK: Helpers

    private func call<Output>(_ operation: () async throws -> Output) async throws(OperationsError) -> Output {
        do {
            return try await operation()
        } catch {
            throw OperationsError(thrown: error)
        }
    }

    /// A 2xx body this client cannot decode means the Server did the work.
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

/// An edit of one target's Player settings. The Server's policy write
/// replaces the whole document, so the draft keeps every override it does
/// not change, the dedicated keys included, and sends the revision it read.
public struct PlayerSettingsDraft: Sendable {
    public enum Target: Hashable, Sendable {
        case screen(String)
        case group(String)
    }

    public let target: Target
    public let revision: Int64
    public let priority: Int?
    /// The override values, by key, as JSON values.
    public private(set) var overrides: [String: AnySendableValue]

    public init(settings: PlayerSettings) {
        target = settings.target == "group" ? .group(settings.targetId) : .screen(settings.targetId)
        revision = settings.revision
        priority = settings.target == "group" ? (settings.priority ?? 0) : nil
        overrides = settings.overrides.additionalProperties.value.compactMapValues { AnySendableValue($0) }
    }

    public func isOverridden(_ key: String) -> Bool { overrides[key] != nil }

    public mutating func set(_ key: String, to value: AnySendableValue) {
        overrides[key] = value
    }

    /// Removes the override, so the target inherits the value again.
    public mutating func reset(_ key: String) {
        overrides.removeValue(forKey: key)
    }

    var document: [String: (any Sendable)?] { overrides.mapValues { $0.json } }
}

/// A JSON value of a Player setting: Boolean, number, string, or a list of
/// strings, which are the registry's value types.
public enum AnySendableValue: Hashable, Sendable {
    case bool(Bool)
    case integer(Int64)
    case number(Double)
    case string(String)
    case strings([String])

    public init?(_ value: (any Sendable)?) {
        switch value {
        case let bool as Bool: self = .bool(bool)
        case let int as Int: self = .integer(Int64(int))
        case let int as Int64: self = .integer(int)
        case let double as Double: self = double == double.rounded() && abs(double) < 1e15 ? .integer(Int64(double)) : .number(double)
        case let string as String: self = .string(string)
        case let list as [(any Sendable)?]: self = .strings(list.compactMap { $0 as? String })
        default: return nil
        }
    }

    var json: (any Sendable)? {
        switch self {
        case .bool(let value): value
        case .integer(let value): Int(clamping: value)
        case .number(let value): value
        case .string(let value): value
        case .strings(let value): value
        }
    }

    public var boolValue: Bool? { if case .bool(let value) = self { value } else { nil } }
    public var doubleValue: Double? {
        switch self {
        case .integer(let value): Double(value)
        case .number(let value): value
        default: nil
        }
    }
    public var stringValue: String? { if case .string(let value) = self { value } else { nil } }
}
