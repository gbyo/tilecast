import Foundation
import OpenAPIRuntime
#if os(watchOS)
import TilecastAPIWatch
#else
import TilecastAPI
#endif

/// The token client of Tilecast for Apple Watch. The Watch has no browser
/// sign-in: the iPhone app delegates a grant to it (see
/// `WatchDelegationRequest`), and the Watch redeems the single-use code
/// here with its own PKCE verifier. It then rotates its own refresh token at
/// the general token endpoint, so it never presents the iPhone's token.
///
/// It conforms to `IOSSessionExchanging` so that `NativeAuthSession` keeps
/// one single-flight rotation for every native client. It never receives a
/// Studio cookie.
public struct DelegatedTokenClient: IOSSessionExchanging {
    public static let clientID = "tilecast-watchos"
    public static let redirectURI = "urn:tilecast:watch-delegation"

    public let address: ServerAddress
    private let client: Client

    public init(address: ServerAddress, transport: any ClientTransport = NativeAPITransport.makeTransport()) {
        self.address = address
        client = NativeAPITransport.client(for: address, transport: transport)
    }

    public func exchange(code: String, verifier: String) async throws(IOSSessionError) -> IOSSessionGrant {
        try await send(.init(
            grantType: .authorizationCode,
            clientId: Self.clientID,
            code: code,
            redirectUri: Self.redirectURI,
            codeVerifier: verifier
        ))
    }

    /// Rotates the Watch's refresh token. A Watch grant never opens a Studio
    /// session, so `studioSession` is ignored.
    public func refresh(refreshToken: String, studioSession: Bool) async throws(IOSSessionError) -> IOSSessionGrant {
        try await send(.init(grantType: .refreshToken, refreshToken: refreshToken))
    }

    public func revoke(token: String) async {
        _ = try? await client.revokeOAuthCredential(body: .json(.init(token: token)))
    }

    private func send(_ request: Components.Schemas.OAuthTokenRequest) async throws(IOSSessionError) -> IOSSessionGrant {
        let output: Operations.IssueOAuthTokens.Output
        do {
            output = try await client.issueOAuthTokens(body: .json(request))
        } catch {
            throw .unavailable
        }
        switch output {
        case .ok(let ok):
            guard case .json(let payload) = ok.body else { throw .unavailable }
            let tokens = payload.data
            return IOSSessionGrant(
                cookie: nil,
                credential: NativeCredential(accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt)
            )
        case .badRequest:
            throw .rejected
        case .tooManyRequests, .undocumented:
            throw .unavailable
        }
    }
}
