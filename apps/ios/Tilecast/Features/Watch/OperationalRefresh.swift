import Foundation
import TilecastCore
import TilecastOperations

/// Native work that follows the connected server while the app is active:
/// the summary for the Watch's complications and the Player update Live
/// Activities. It reads the Server once a minute and stops when the app
/// leaves the foreground.
@MainActor
final class OperationalRefresh {
    let companion: WatchCompanion
    private let host: StudioHost
    private let activities = PlayerUpdateActivities()
    private var loop: Task<Void, Never>?

    static let interval: Duration = .seconds(60)

    init(host: StudioHost) {
        self.host = host
        companion = WatchCompanion(host: host)
    }

    func start() {
        companion.activate()
    }

    func appBecameActive() {
        loop?.cancel()
        loop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshOnce()
                try? await Task.sleep(for: Self.interval)
            }
        }
    }

    func appLeftForeground() {
        loop?.cancel()
        loop = nil
        companion.publish()
    }

    private func refreshOnce() async {
        companion.publish()
        guard let profile = host.directory.activeServer, host.hasNativeCredential(forServer: profile.id) else {
            await activities.endAll()
            return
        }
        guard let session = await host.nativeSession(forServer: profile.id, installationID: profile.installationID) else { return }
        let service = DirectOperationsService(session: session)
        await companion.refreshSnapshot(using: service, serverID: profile.id, installationID: profile.installationID)
        await activities.refresh(using: service, serverID: profile.id, installationID: profile.installationID)
    }
}
