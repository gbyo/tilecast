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

    /// The Info.plist key that names the App Group of an app and its
    /// extensions. The build settings fill it in, so a fork with its own
    /// bundle identifiers needs no code change.
    public static let appGroupInfoKey = "TilecastAppGroup"

    /// The store of the App Group that the running bundle names.
    public static func forMainBundle() -> SnapshotStore? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: appGroupInfoKey) as? String, !group.isEmpty else { return nil }
        return SnapshotStore(appGroup: group)
    }

    private static let selectedKey = "selected-server"

    /// The server whose summary widgets show first.
    public var selectedServerID: UUID? {
        get {
            (try? Data(contentsOf: directory.appending(path: Self.selectedKey))).flatMap { UUID(uuidString: String(decoding: $0, as: UTF8.self)) }
        }
        nonmutating set {
            let url = directory.appending(path: Self.selectedKey)
            if let newValue {
                try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                try? Data(newValue.uuidString.utf8).write(to: url, options: .atomic)
            } else {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }

    /// The summary of the selected server, or the newest one.
    public func preferred() -> FleetSnapshot? {
        let snapshots = all()
        return snapshots.first { $0.serverID == selectedServerID } ?? snapshots.first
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
