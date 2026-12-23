import Foundation

/// Who an intake belongs to: one server, its verified installation, and
/// the account partition of the sign-in that started it. A checkpoint is
/// resumed only by the same owner, so an upload never continues on another
/// server, installation, or account.
public struct UploadOwner: Codable, Equatable, Hashable, Sendable {
    public var serverID: UUID
    public var installationID: UUID
    /// Made anew at every sign-in and cleared at sign-out, so a different
    /// account on the same server never inherits an upload.
    public var partition: UUID

    public init(serverID: UUID, installationID: UUID, partition: UUID) {
        self.serverID = serverID
        self.installationID = installationID
        self.partition = partition
    }
}

/// The durable record of one intake, written beside its staged files after
/// every step that matters, so an upload the system interrupted can resume
/// where the server says it stopped.
///
/// It holds only what resuming needs: names, sizes, types, the server's
/// upload session ids, and each file's state. No credential, Studio
/// content, or file bytes. Files and checkpoint live in the intake's own
/// directory and leave with it.
public struct UploadCheckpoint: Codable, Equatable, Sendable {
    public static let currentVersion = 1
    /// How long an interrupted intake can wait to be resumed. The server
    /// expires idle upload sessions on its own; a session it no longer
    /// knows starts again from the first byte.
    public static let maximumAge: TimeInterval = 24 * 60 * 60

    public enum ItemState: String, Codable, Equatable, Sendable {
        /// Staged, and nothing is known on the server yet.
        case pending
        /// The server holds a session for it; bytes may be partly sent.
        case sending
        /// Every byte was sent and completion was asked for. The answer may
        /// have been lost, so the session's status decides on resume.
        case finalizing
        /// The server made the asset. Never sent or completed again.
        case uploaded
        /// The server refused it for good, or it could not be staged.
        case failed
        case cancelled

        /// Whether resuming still has work to do for this file.
        public var isOpen: Bool {
            switch self {
            case .pending, .sending, .finalizing: true
            case .uploaded, .failed, .cancelled: false
            }
        }
    }

    public struct Item: Codable, Equatable, Sendable {
        public var displayName: String
        /// The staged file's generated name in the intake directory. Never
        /// a path: anything else is refused on read.
        public var storedName: String?
        public var size: Int64
        public var mimeType: String
        public var sessionID: String?
        public var state: ItemState
        public var assetID: UUID?

        public init(displayName: String, storedName: String?, size: Int64, mimeType: String, sessionID: String? = nil, state: ItemState, assetID: UUID? = nil) {
            self.displayName = displayName
            self.storedName = storedName
            self.size = size
            self.mimeType = mimeType
            self.sessionID = sessionID
            self.state = state
            self.assetID = assetID
        }
    }

    public var version = Self.currentVersion
    public var owner: UploadOwner
    /// The request Studio made. A resumed intake reports to it again, so
    /// Studio refreshes its media.
    public var requestID: String
    public var folderID: UUID?
    public var createdAt: Date
    public var items: [Item]

    public init(owner: UploadOwner, requestID: String, folderID: UUID?, createdAt: Date, items: [Item]) {
        self.owner = owner
        self.requestID = requestID
        self.folderID = folderID
        self.createdAt = createdAt
        self.items = items
    }

    public var hasOpenItems: Bool { items.contains { $0.state.isOpen } }

    public func isExpired(at now: Date) -> Bool {
        now.timeIntervalSince(createdAt) > Self.maximumAge || createdAt > now.addingTimeInterval(5 * 60)
    }
}

extension MediaStaging {
    static let checkpointName = "checkpoint.json"

    /// Writes `checkpoint` into `directory`, atomically and protected.
    public func write(_ checkpoint: UploadCheckpoint, in directory: URL) throws {
        guard isIntakeDirectory(directory) else { throw CocoaError(.fileWriteInvalidFileName) }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(checkpoint)
        #if os(iOS)
        try data.write(to: directory.appending(path: Self.checkpointName), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: directory.appending(path: Self.checkpointName), options: .atomic)
        #endif
    }

    /// The checkpoint in `directory`, when it is valid and every open
    /// item's staged file is still there at its recorded size.
    public func checkpoint(in directory: URL) -> UploadCheckpoint? {
        guard isIntakeDirectory(directory),
              let data = try? Data(contentsOf: directory.appending(path: Self.checkpointName)) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard let checkpoint = try? decoder.decode(UploadCheckpoint.self, from: data),
              checkpoint.version == UploadCheckpoint.currentVersion,
              NativeBridgeProtocol.isOpaqueID(checkpoint.requestID) else { return nil }
        for item in checkpoint.items where item.state.isOpen {
            guard let url = stagedURL(item.storedName, in: directory),
                  let size = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int64,
                  size == item.size, size > 0 else { return nil }
        }
        return checkpoint
    }

    /// The staged file a checkpoint names, only when the name is a plain
    /// file name in `directory`.
    func stagedURL(_ name: String?, in directory: URL) -> URL? {
        guard let name, !name.isEmpty, !name.contains("/"), !name.contains("\\"), name != ".", name != "..",
              name != Self.checkpointName, !name.hasPrefix(".") else { return nil }
        return directory.appending(path: name, directoryHint: .notDirectory)
    }

    /// Intake directories that hold a checkpoint with work left, newest
    /// first.
    public func resumableIntakes() -> [(directory: URL, checkpoint: UploadCheckpoint)] {
        let entries = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        return entries.compactMap { directory in
            guard let checkpoint = checkpoint(in: directory), checkpoint.hasOpenItems else { return nil }
            return (directory, checkpoint)
        }
        .sorted { $0.checkpoint.createdAt > $1.checkpoint.createdAt }
    }

    /// Removes everything except intakes with work left whose owner
    /// `keeps` still accepts and that have not expired. Call when no intake
    /// is running, at launch.
    public func sweep(keeping keeps: (UploadOwner) -> Bool, now: Date = .now) {
        Self.removeLegacyRoot()
        let entries = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        for entry in entries {
            if let checkpoint = checkpoint(in: entry), checkpoint.hasOpenItems,
               !checkpoint.isExpired(at: now), keeps(checkpoint.owner) { continue }
            try? FileManager.default.removeItem(at: entry)
        }
    }

    /// Removes every intake of `owner`'s server, for example because the
    /// server was removed from the app.
    public func remove(serverID: UUID) {
        for (directory, checkpoint) in resumableIntakes() where checkpoint.owner.serverID == serverID {
            remove(directory)
        }
    }

    func isIntakeDirectory(_ directory: URL) -> Bool {
        directory.deletingLastPathComponent().standardizedFileURL == root.standardizedFileURL
            && !directory.lastPathComponent.hasPrefix("Inbox-")
    }

    /// Earlier versions staged in the temporary directory.
    static func removeLegacyRoot() {
        try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appending(path: "TilecastMediaIntake", directoryHint: .isDirectory))
    }
}
