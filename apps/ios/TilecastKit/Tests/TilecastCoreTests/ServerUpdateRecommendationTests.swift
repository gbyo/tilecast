import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

struct ServerUpdateRecommendationTests {
    private let server = UUID()
    private let installation = UUID()

    private func recommendation(_ installed: String, _ app: String = "1.7") -> ServerUpdateRecommendation? {
        ServerUpdateRecommendation(serverID: server, installationID: installation,
                                   serverVersion: installed, appVersion: app)
    }

    @Test func olderServerCanUseSystemUpdates() {
        #expect(recommendation("1.6.0")?.hasSystemUpdates == true)
        #expect(recommendation("1.5.0")?.hasSystemUpdates == false)
        // The page comes from the Server, never from the app.
        #expect(recommendation("1.6.0")?.updatesPath == nil)
    }

    @Test func equalAndNewerServersDoNotNeedUpdate() {
        for version in ["1.7", "1.7.0", "1.7.1", "1.10.0", "2.0.0", "1.7.0-beta.2"] {
            #expect(recommendation(version) == nil)
        }
        #expect(recommendation("1.9.0", "1.10") != nil)
        #expect(recommendation("1.7.0", "1.7.1") != nil)
    }

    @Test func unknownVersionsDoNotWarn() {
        for version in ["development", "dev", "", "1.6.", "1.6.0-unknown", "1.6.0-beta.0", "1.-2", "1.6.0.1"] {
            #expect(recommendation(version) == nil)
        }
        #expect(recommendation("1.6.0-beta.2") != nil)
        #expect(recommendation("1.6.0", "0.2.0") == nil)
    }

    @Test func dismissalIsSpecificToInstallationAndVersionPair() throws {
        let a = try #require(recommendation("1.6.0"))
        let b = try #require(recommendation("1.6.1"))
        #expect(a.dismissalKey == b.dismissalKey)
        #expect(a.dismissalValue != b.dismissalValue)
        let other = try #require(ServerUpdateRecommendation(serverID: server, installationID: UUID(),
                                                           serverVersion: "1.6.0", appVersion: "1.7"))
        #expect(a.dismissalKey != other.dismissalKey)
    }
}
