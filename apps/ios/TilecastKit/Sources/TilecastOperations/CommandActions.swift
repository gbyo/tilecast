import Foundation
import OpenAPIRuntime
import TilecastClient

/// One Player command the Server offers for a screen, from its command
/// catalog: labels, icon token, role, confirmation and parameter form. The
/// client renders it and sends it back by type; the Server validates the
/// type and payload again, so a new catalog command needs no app release.
public typealias CommandAction = Components.Schemas.OperationsCommandAction
public typealias CommandParameter = Components.Schemas.OperationsActionParameter

extension CommandAction {
    /// The only action kind this client runs. Another kind is shown as
    /// unavailable with a Studio fallback.
    public static let commandKind = "command"

    public var isDestructive: Bool { role == "destructive" }
    /// Disruptive and destructive commands interrupt what the screen shows.
    public var interruptsPlayback: Bool { role == "disruptive" || role == "destructive" }
    public var appliesToSelections: Bool { selection == "any" }

    /// Whether this client can render and send the action natively: a
    /// known kind and only parameter types it can edit.
    public var isNativelySupported: Bool {
        kind == Self.commandKind && parameters.allSatisfy(\.isNativelySupported)
    }

    /// Whether one tap may send the command: it has no parameters, asks for
    /// no confirmation and does not interrupt playback.
    public var sendsImmediately: Bool {
        parameters.isEmpty && confirmation == nil && !interruptsPlayback
    }
}

extension CommandParameter {
    public static let supportedTypes: Set<String> = ["integer", "string", "boolean", "enum"]

    public var isNativelySupported: Bool { Self.supportedTypes.contains(_type) }

    /// The Server's suggested value, when it has the parameter's type.
    public var defaultValue: CommandValue? {
        guard let value = _default?.value else { return nil }
        switch (_type, value) {
        case ("integer", let int as Int): return .integer(Int64(int))
        case ("integer", let int as Int64): return .integer(int)
        case ("integer", let double as Double) where double == double.rounded(): return .integer(Int64(double))
        case ("boolean", let bool as Bool): return .boolean(bool)
        case ("string", let string as String), ("enum", let string as String): return .string(string)
        default: return nil
        }
    }
}

/// A command payload value. The catalog names only these types.
public enum CommandValue: Hashable, Sendable {
    case integer(Int64)
    case string(String)
    case boolean(Bool)

    var json: any Sendable {
        switch self {
        // The runtime's JSON containers accept Int, not Int64.
        case .integer(let value): Int(clamping: value)
        case .string(let value): value
        case .boolean(let value): value
        }
    }

    /// The payload as the generated clients send a free-form object.
    static func container(_ payload: [String: CommandValue]) throws -> OpenAPIObjectContainer {
        try OpenAPIObjectContainer(unvalidatedValue: payload.mapValues(\.json))
    }
}

/// The values a person enters for a command's parameters, checked against
/// the catalog's bounds before the command is sent. The Server checks them
/// again; this only keeps the form from offering a value it will refuse.
public struct CommandParameterForm: Hashable, Sendable {
    public enum Issue: Hashable, Sendable {
        case required
        case belowMinimum(Int64)
        case aboveMaximum(Int64)
        case tooLong(Int)
        case mismatchedPattern
        case unknownOption
    }

    public let parameters: [CommandParameter]
    public var values: [String: CommandValue]

    public init(parameters: [CommandParameter]) {
        self.parameters = parameters
        var values: [String: CommandValue] = [:]
        for parameter in parameters {
            if let value = parameter.defaultValue {
                values[parameter.name] = Self.clamped(value, parameter)
            } else if parameter._type == "integer", let minimum = parameter.min {
                values[parameter.name] = .integer(minimum)
            } else if parameter._type == "boolean" {
                values[parameter.name] = .boolean(false)
            } else if parameter._type == "enum", let first = parameter.options?.first {
                values[parameter.name] = .string(first.value)
            }
        }
        self.values = values
    }

    public init(action: CommandAction) {
        self.init(parameters: action.parameters)
    }

    public func issue(for parameter: CommandParameter) -> Issue? {
        guard let value = values[parameter.name] else { return parameter.optional == true ? nil : .required }
        switch (parameter._type, value) {
        case ("integer", .integer(let int)):
            if let minimum = parameter.min, int < minimum { return .belowMinimum(minimum) }
            if let maximum = parameter.max, int > maximum { return .aboveMaximum(maximum) }
        case ("string", .string(let string)):
            if string.isEmpty, parameter.optional != true { return .required }
            if let limit = parameter.maxLength, string.count > limit { return .tooLong(limit) }
            if let pattern = parameter.pattern, !Self.matches(string, pattern: pattern) { return .mismatchedPattern }
        case ("enum", .string(let string)):
            if let options = parameter.options, !options.contains(where: { $0.value == string }) { return .unknownOption }
        case ("boolean", .boolean):
            break
        default:
            return .required
        }
        return nil
    }

    public var isValid: Bool { parameters.allSatisfy { issue(for: $0) == nil } }

    /// The payload to send, or nil while a value is invalid. A command
    /// without parameters sends none.
    public var payload: [String: CommandValue]? {
        guard isValid else { return nil }
        var payload: [String: CommandValue] = [:]
        for parameter in parameters {
            if let value = values[parameter.name] { payload[parameter.name] = value }
        }
        return payload
    }

    private static func clamped(_ value: CommandValue, _ parameter: CommandParameter) -> CommandValue {
        guard case .integer(var int) = value else { return value }
        if let maximum = parameter.max { int = Swift.min(int, maximum) }
        if let minimum = parameter.min { int = Swift.max(int, minimum) }
        return .integer(int)
    }

    /// Matches the whole value. A pattern this client cannot compile is
    /// left to the Server, which validates every payload.
    private static func matches(_ value: String, pattern: String) -> Bool {
        guard pattern.count <= 256, let expression = try? NSRegularExpression(pattern: pattern) else { return true }
        let range = NSRange(value.startIndex..., in: value)
        guard let match = expression.firstMatch(in: value, range: range) else { return false }
        return match.range == range
    }
}
