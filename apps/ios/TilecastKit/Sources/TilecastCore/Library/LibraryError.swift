import Foundation
import OpenAPIRuntime
import TilecastClient

/// Why a library request (media, playlists, Layouts, schedules) did not
/// complete. The cases are what a person can act on; the app maps each one
/// to localized text.
public enum LibraryError: Error, Equatable, Sendable {
    /// No credential, or the Server refused it. Sign in again.
    case unauthenticated
    /// The account cannot do this.
    case forbidden
    /// The item is gone or outside the account's content access.
    case notFound
    /// The Server refused the change because of the item's state: a media
    /// item still in use, or a draft that changed since it was read.
    case conflict
    /// The Server refused the input.
    case invalid
    /// The Server could not be reached or could not answer now.
    case unavailable
    /// The Server answered in a form this client does not understand.
    case unexpectedResponse

    init(status: Int) {
        switch status {
        case 401: self = .unauthenticated
        case 403: self = .forbidden
        case 404: self = .notFound
        case 409: self = .conflict
        case 400, 413, 422: self = .invalid
        default: self = status >= 500 || status == 429 ? .unavailable : .unexpectedResponse
        }
    }

    init(thrown error: any Error) {
        var underlying: any Error = error
        if let client = error as? ClientError { underlying = client.underlyingError }
        switch underlying {
        case let error as LibraryError: self = error
        case NativeAuthError.unauthenticated: self = .unauthenticated
        case is DecodingError: self = .unexpectedResponse
        default: self = .unavailable
        }
    }
}
