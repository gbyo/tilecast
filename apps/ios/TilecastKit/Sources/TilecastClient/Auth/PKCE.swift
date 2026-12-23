import CryptoKit
import Foundation
import Security

/// A PKCE S256 verifier and its challenge (RFC 7636). The verifier is a
/// secret of the party that redeems the code; only the challenge travels.
public struct PKCEPair: Sendable, CustomStringConvertible, CustomReflectable {
    public let verifier: String
    public let challenge: String

    public init() throws(PKCEError) {
        self.init(verifier: try Self.randomURLSafe(byteCount: 32))
    }

    init(verifier: String) {
        self.verifier = verifier
        challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URLEncodedString()
    }

    /// Unpredictable base64url text from the system random source.
    static func randomURLSafe(byteCount: Int) throws(PKCEError) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        guard SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes) == errSecSuccess else {
            throw .randomUnavailable
        }
        return Data(bytes).base64URLEncodedString()
    }

    public var description: String { "PKCEPair(challenge: \(challenge))" }
    public var customMirror: Mirror { Mirror(self, children: ["challenge": challenge]) }
}

public enum PKCEError: Error, Equatable, Sendable {
    case randomUnavailable
}

extension Data {
    func base64URLEncodedString() -> String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
