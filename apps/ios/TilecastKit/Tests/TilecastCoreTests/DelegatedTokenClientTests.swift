import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

extension StubbedHTTPTests {
    @Suite struct DelegatedTokenClientTests {
        let serverAddress = address("signage.example.org")

        init() { StubProtocol.reset() }

        var client: DelegatedTokenClient { DelegatedTokenClient(address: serverAddress, transport: stubTransport()) }

        static let tokens = #"{"data":{"access_token":"tca_w","refresh_token":"tcr_w","token_type":"Bearer","expires_at":"2026-12-15T21:45:00Z","scope":"read write"}}"#

        @Test func redeemsADelegationCodeAsTheWatchClient() async throws {
            StubProtocol.answer("/api/v1/oauth/token", .init(status: 200, body: Self.tokens))
            let grant = try await client.exchange(code: "tcd_code", verifier: "verifier")
            #expect(grant.cookie == nil)
            #expect(grant.credential?.refreshToken == "tcr_w")
            let request = try #require(StubProtocol.requests.first)
            #expect(request.url.path == "/api/v1/oauth/token")
            #expect(request.headers.keys.contains { ["cookie", "authorization"].contains($0.lowercased()) } == false)
            let body = try #require(try JSONSerialization.jsonObject(with: request.body ?? Data()) as? [String: String])
            #expect(body == [
                "grant_type": "authorization_code", "client_id": "tilecast-watchos", "code": "tcd_code",
                "redirect_uri": "urn:tilecast:watch-delegation", "code_verifier": "verifier",
            ])
        }

        @Test func rotatesItsOwnRefreshTokenWithoutAStudioSession() async throws {
            StubProtocol.answer("/api/v1/oauth/token", .init(status: 200, body: Self.tokens))
            let grant = try await client.refresh(refreshToken: "tcr_old", studioSession: true)
            #expect(grant.cookie == nil)
            #expect(grant.credential?.accessToken == "tca_w")
            let body = try #require(try JSONSerialization.jsonObject(with: StubProtocol.requests.first?.body ?? Data()) as? [String: Any])
            #expect(body["grant_type"] as? String == "refresh_token")
            #expect(body["refresh_token"] as? String == "tcr_old")
            #expect(body["studio_session"] == nil)
        }

        @Test func aRefusedCodeIsRejectedAndAnOutageIsUnavailable() async throws {
            StubProtocol.answer("/api/v1/oauth/token", .init(status: 400, body: #"{"error":{"code":"invalid_grant","message":"x"}}"#))
            await #expect(throws: IOSSessionError.rejected) { try await client.exchange(code: "c", verifier: "v") }
            StubProtocol.reset()
            StubProtocol.answer("/api/v1/oauth/token", .init(status: 503))
            await #expect(throws: IOSSessionError.unavailable) { try await client.refresh(refreshToken: "r", studioSession: false) }
        }
    }
}

@Suite struct DelegatedSignInTests {
    let server = FakeSessionServer()
    let store = InMemoryCredentialStore()
    let key = NativeCredentialKey(serverID: UUID(), installationID: UUID())

    func makeSession() -> NativeAuthSession {
        NativeAuthSession(key: key, address: address("signage.example.org"), exchanger: server, store: store)
    }

    @Test func storesOnlyTheRefreshTokenOfTheDelegatedGrant() async throws {
        let session = makeSession()
        #expect(try await session.completeDelegation(code: "code", verifier: "verifier"))
        #expect(try store.refreshToken(for: key) == "tcr_refresh1")
        #expect(try await session.accessToken() == "tca_access1")
    }

    @Test func aSecondDelegationReplacesAndRevokesTheFirst() async throws {
        let session = makeSession()
        _ = try await session.completeDelegation(code: "one", verifier: "v")
        _ = try await session.completeDelegation(code: "two", verifier: "v")
        #expect(try store.refreshToken(for: key) == "tcr_refresh2")
        let deadline = Date().addingTimeInterval(5)
        while server.revokedTokens.isEmpty, Date() < deadline { try await Task.sleep(for: .milliseconds(5)) }
        #expect(server.revokedTokens == ["tcr_refresh1"])
    }

    @Test func pkcePairsAreUnpredictableAndRedactTheVerifier() throws {
        let first = try PKCEPair()
        let second = try PKCEPair()
        #expect(first.verifier != second.verifier)
        #expect(first.challenge.count == 43)
        #expect(!String(describing: first).contains(first.verifier))
        #expect(!String(reflecting: first).contains(first.verifier))
        // `printf %s <verifier> | openssl dgst -sha256 -binary | base64`, made URL-safe.
        #expect(PKCEPair(verifier: "dBjftJeZ4CVP-mB92K-vuaEcbGlxwSdSFpAA4zrPVdw").challenge == "TGWiAxSI_O7qwpdoWtZM-UuM3y02DMq-Jf2yoom2mzE")
    }
}
