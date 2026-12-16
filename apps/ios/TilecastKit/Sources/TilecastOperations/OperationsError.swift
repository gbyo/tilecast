import Foundation
import OpenAPIRuntime
import TilecastClient

/// Why an operational request did not complete. The cases are what a person
/// can act on; the app target maps each one to localized text.
public enum OperationsError: Error, Codable, Equatable, Sendable {
    /// No credential, or the Server refused it. Sign in again.
    case unauthenticated
    /// The account cannot do this, or a pending second-factor enrollment
    /// blocks it.
    case forbidden
    /// The resource is gone or outside the account's screen access.
    case notFound
    /// The Server refused the request because of the current state, for
    /// example a conflicting temporary presentation.
    case conflict
    /// The Server refused the input, for example content that is not ready
    /// for the screen's Players.
    case invalid
    /// Too many requests. Try again later.
    case rateLimited
    /// The Server could not be reached or could not answer now.
    case unavailable
    /// The iPhone that relays requests is not reachable now.
    case relayUnreachable
    /// The Server answered in a form this client does not understand.
    case unexpectedResponse

    /// An HTTP status of a refusal that the contract does not describe.
    public init(status: Int) {
        switch status {
        case 401: self = .unauthenticated
        case 403: self = .forbidden
        case 404: self = .notFound
        case 409: self = .conflict
        case 400, 422: self = .invalid
        case 429: self = .rateLimited
        default: self = status >= 500 ? .unavailable : .unexpectedResponse
        }
    }

    /// A failure that the generated client threw before it had a response:
    /// a transport failure, or the credential failure of the bearer
    /// middleware.
    public init(thrown error: any Error) {
        var underlying: any Error = error
        if let client = error as? ClientError { underlying = client.underlyingError }
        switch underlying {
        case let error as OperationsError: self = error
        case NativeAuthError.unauthenticated: self = .unauthenticated
        case NativeAuthError.unavailable: self = .unavailable
        case is DecodingError: self = .unexpectedResponse
        default: self = .unavailable
        }
    }
}
