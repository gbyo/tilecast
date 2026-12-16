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
    private var generation = 0

    var activeScope: NativeCredentialKey? {
        guard let profile = host.directory.activeServer, host.hasNativeCredential(forServer: profile.id) else { return nil }
        return NativeCredentialKey(profile: profile)
    }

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

    func activeSignInChanged() {
        generation += 1
        companion.publish()
        Task { [weak self] in
            guard let self else { return }
            await self.activities.endOutside(scope: self.activeScope)
        }
    }

    func appLeftForeground() {
        loop?.cancel()
        loop = nil
        companion.publish()
        Task { await activities.endOutside(scope: activeScope) }
    }

    private func refreshOnce() async {
        companion.publish()
        guard let scope = activeScope else {
            await activities.endAll()
            return
        }
        let attempt = generation
        let isCurrent: @MainActor () -> Bool = { [weak self] in
            guard let self else { return false }
            return !Task.isCancelled && self.generation == attempt && self.activeScope == scope
        }
        guard let session = await host.nativeSession(forServer: scope.serverID, installationID: scope.installationID), isCurrent() else { return }
        let service = DirectOperationsService(session: session)
        await companion.refreshSnapshot(using: service, serverID: scope.serverID, installationID: scope.installationID)
        guard isCurrent() else { return }
        await activities.refresh(using: service, serverID: scope.serverID, installationID: scope.installationID, isCurrent: isCurrent)
    }
}
