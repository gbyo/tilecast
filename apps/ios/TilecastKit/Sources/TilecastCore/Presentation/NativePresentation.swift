import Foundation

/// How much room a presentation asks for. Studio may name other sizes
/// later; the app shows any size it does not know as `full`, so a new size
/// never needs a Swift case.
public enum PresentationSize: String, Equatable, Sendable {
    /// Starts at half height and can grow.
    case compact
    /// The whole sheet.
    case full

    init(token: String) {
        self = Self(rawValue: token) ?? .full
    }
}

/// The native header of a presentation, as Studio describes it. Every
/// update replaces the whole header, so an old toolbar never survives a
/// new snapshot. Labels are localized by Studio; action ids are opaque.
public struct PresentationHeader: Equatable, Sendable {
    public enum Navigation: Equatable, Sendable {
        /// Dismisses the presentation.
        case close
        /// Reports `PresentationHeader.backActionID` to Studio.
        case back
        /// Dismisses a dismissible presentation. Otherwise reports
        /// `PresentationHeader.cancelActionID`, so Studio can confirm
        /// discarding changes before it closes.
        case cancel
    }

    public struct Action: Equatable, Sendable, Identifiable {
        public enum Role: Equatable, Sendable {
            /// An icon button among the trailing actions.
            case secondary
            /// The confirming action of the step, such as Save, Add, or
            /// Done: a text button in the confirmation position.
            case primary
        }

        public let id: String
        public let label: String
        /// Advisory. An unknown token shows the generic icon.
        public let icon: String
        public var isDisabled = false
        public var isBusy = false
        public var role: Role = .secondary
    }

    public struct MenuItem: Equatable, Sendable, Identifiable {
        public let id: String
        public let label: String
        public let icon: String?
        public let isDisabled: Bool
        public var isBusy = false
    }

    /// The action id a back button reports.
    public static let backActionID = "back"
    /// The action id a cancel button reports when the presentation is not
    /// dismissible.
    public static let cancelActionID = "cancel"

    public var title: String
    public var subtitle: String?
    public var navigation: Navigation
    public var navigationLabel: String?
    public var menuLabel: String?
    public var actions: [Action]
    public var menu: [MenuItem]

    /// IDs are opaque; only actions offered by the current header can run.
    public func permitsAction(_ id: String) -> Bool {
        if id == Self.backActionID, navigation == .back { return true }
        if id == Self.cancelActionID, navigation == .cancel { return true }
        if let action = actions.first(where: { $0.id == id }) { return !action.isDisabled && !action.isBusy }
        if let item = menu.first(where: { $0.id == id }) { return !item.isDisabled && !item.isBusy }
        return false
    }

    public init(
        title: String,
        subtitle: String? = nil,
        navigation: Navigation = .close,
        navigationLabel: String? = nil,
        menuLabel: String? = nil,
        actions: [Action] = [],
        menu: [MenuItem] = []
    ) {
        self.title = title
        self.subtitle = subtitle
        self.navigation = navigation
        self.navigationLabel = navigationLabel
        self.menuLabel = menuLabel
        self.actions = actions
        self.menu = menu
    }
}

/// One presentation of a Studio route in a native sheet. The app knows its
/// path only as an opaque route below `PresentationPaths.root`; what it
/// shows belongs to Studio.
public struct NativePresentation: Identifiable, Equatable, Sendable {
    /// Studio's presentation id. It separates this presentation from the
    /// next, so a late message about an old one cannot change it.
    public let id: String
    public let path: String
    public var header: PresentationHeader
    public var size: PresentationSize
    public var isDismissible: Bool
    /// Bounded input for the route. Relayed to Studio unchanged; the app
    /// never reads it.
    var input: JSONValue?
    /// The result type the caller awaits, or nil when it awaits none.
    /// Opaque: the app compares it and never interprets it.
    public internal(set) var resultType: String?

    public init(id: String, path: String, header: PresentationHeader, size: PresentationSize = .full, isDismissible: Bool = true) {
        self.id = id
        self.path = path
        self.header = header
        self.size = size
        self.isDismissible = isDismissible
    }

    init(id: String, path: String, header: PresentationHeader, size: PresentationSize, isDismissible: Bool, input: JSONValue?, resultType: String?) {
        self.init(id: id, path: path, header: header, size: size, isDismissible: isDismissible)
        self.input = input
        self.resultType = resultType
    }
}

/// A result Studio returned. Opaque: the app bounds it and relays it.
public struct PresentationResultValue: Equatable, Sendable {
    let json: JSONValue
}

/// How a presentation ended, as the main page learns in
/// `presentation/ended`.
enum PresentationOutcome: Equatable, Sendable {
    /// Studio returned a result with `presentation/complete`. The value is
    /// Studio's own and stays opaque.
    case completed(resultType: String?, value: JSONValue?)
    /// Dismissed without a result, however that happened.
    case cancelled
    /// Dismissed while the presentation could not show its content.
    case failed

    var token: String {
        switch self {
        case .completed: "completed"
        case .cancelled: "cancelled"
        case .failed: "failed"
        }
    }
}

/// The bounds of the opaque values a presentation carries. The app relays
/// them, so it only measures them.
public enum PresentationLimits {
    public static let maximumInputBytes = 16_384
    public static let maximumResultBytes = 32_768

    /// The size of a value as compact JSON, or nil when it is not an object
    /// or cannot be serialized.
    static func jsonByteCount(_ value: JSONValue) -> Int? {
        guard case .object = value,
              let data = try? JSONSerialization.data(withJSONObject: value.foundation, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return nil }
        return data.count
    }
}

/// A change the presentation page makes to its native chrome. Each value
/// that is present replaces the current one.
public struct PresentationUpdate: Equatable, Sendable {
    public let presentationID: String
    public var header: PresentationHeader?
    public var size: PresentationSize?
    public var isDismissible: Bool?
}

/// The path rules of native presentations.
///
/// The app knows one route: the root of the reserved presentation tree.
/// Every child route belongs to Studio, so a new presentation needs no
/// Swift change, and the app never names one.
public enum PresentationPaths {
    public static let root = "/__native/modal"
    static let reservedTree = "/__native"

    /// A same-origin path inside the presentation tree.
    public static func isPresentationPath(_ value: String) -> Bool {
        isSafeRelativePath(value, maximumLength: 1024) && isInTree(pathComponent(value), root)
    }

    /// An ordinary same-origin Studio path, for navigation out of a
    /// presentation. The reserved tree is never a destination.
    public static func isStudioPath(_ value: String) -> Bool {
        isSafeRelativePath(value, maximumLength: 2048) && !isInTree(pathComponent(value), reservedTree)
    }

    private static func isSafeRelativePath(_ value: String, maximumLength: Int) -> Bool {
        guard !value.isEmpty, value.count <= maximumLength, value.hasPrefix("/"), !value.hasPrefix("//") else { return false }
        // Whitespace, controls, and backslashes, which browsers read as slashes.
        let unsafe = value.unicodeScalars.contains {
            $0 == "\\" || $0.value < 0x20 || $0.value == 0x7F || $0.properties.isWhitespace
        }
        return !unsafe && !hasDotSegment(pathComponent(value))
    }

    private static func pathComponent(_ value: String) -> Substring {
        value.prefix { $0 != "?" && $0 != "#" }
    }

    /// A `.` or `..` segment, also percent-encoded, could leave a tree.
    private static func hasDotSegment(_ path: Substring) -> Bool {
        path.split(separator: "/", omittingEmptySubsequences: false).contains { segment in
            let decoded = segment.lowercased().replacingOccurrences(of: "%2e", with: ".")
            return decoded == "." || decoded == ".."
        }
    }

    private static func isInTree(_ path: Substring, _ tree: String) -> Bool {
        path == tree || path.hasPrefix(tree + "/")
    }
}
