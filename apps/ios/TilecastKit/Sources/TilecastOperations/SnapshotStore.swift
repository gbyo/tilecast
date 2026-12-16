import Foundation

/// Keeps one `FleetSnapshot` for each server profile in a directory that an
/// app and its widget extension share, normally an App Group container.
///
/// The store holds summaries only. Sign-out, removal of a server, and a
/// changed installation delete the snapshot, so a widget never shows the
/// fleet of an installation the app no longer trusts.
public struct SnapshotStore: Sendable {
    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// The store in the App Group container, or nil when the entitlement is
    /// missing, for example in an unsigned test build.
    public init?(appGroup: String) {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
            return nil
        }
        self.init(directory: container.appending(path: "Snapshots", directoryHint: .isDirectory))
    }

    public func save(_ snapshot: FleetSnapshot) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try OperationsCoding.encoder().encode(snapshot)
        try data.write(to: file(for: snapshot.serverID), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// The snapshot of a profile, or nil when there is none or when it was
    /// made for another installation.
    public func snapshot(serverID: UUID, installationID: UUID) -> FleetSnapshot? {
        guard let data = try? Data(contentsOf: file(for: serverID)),
              let snapshot = try? OperationsCoding.decoder().decode(FleetSnapshot.self, from: data),
              snapshot.installationID == installationID else { return nil }
        return snapshot
    }

    /// Every stored snapshot, newest first.
    public func all() -> [FleetSnapshot] {
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { url in
            guard url.pathExtension == "json", let data = try? Data(contentsOf: url) else { return nil }
            return try? OperationsCoding.decoder().decode(FleetSnapshot.self, from: data)
        }
        .sorted { $0.generatedAt > $1.generatedAt }
    }

    public func delete(serverID: UUID) {
        try? FileManager.default.removeItem(at: file(for: serverID))
    }

    /// Deletes the snapshots of profiles that no longer exist.
    public func delete(except known: Set<UUID>) {
        for snapshot in all() where !known.contains(snapshot.serverID) {
            delete(serverID: snapshot.serverID)
        }
    }

    private func file(for serverID: UUID) -> URL {
        directory.appending(path: "\(serverID.uuidString.lowercased()).json", directoryHint: .notDirectory)
    }
}
