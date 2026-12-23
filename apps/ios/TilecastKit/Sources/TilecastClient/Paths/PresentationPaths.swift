import Foundation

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
