import Foundation

/// A file the app staged for the person: an export from Studio, or an image
/// the app made. It lives in its own protected directory until every
/// consumer (Quick Look, the share sheet, an edited copy's share) has
/// finished with it. Each consumer holds it and releases it once; the last
/// release removes the directory.
@MainActor
public final class StagedFile {
    public let url: URL
    let directory: URL
    private var holds = 1
    private let removed: @MainActor (StagedFile) -> Void
    /// Copies the person made with Markup. The original is never replaced.
    public private(set) var editedCopies: [URL] = []
    public private(set) var isRemoved = false

    init(url: URL, directory: URL, removed: @escaping @MainActor (StagedFile) -> Void) {
        self.url = url
        self.directory = directory
        self.removed = removed
    }

    /// Another consumer starts using the file.
    public func hold() {
        guard !isRemoved else { return }
        holds += 1
    }

    /// A consumer finished. The last one removes the file and its copies.
    public func release() {
        guard !isRemoved, holds > 0 else { return }
        holds -= 1
        guard holds == 0 else { return }
        isRemoved = true
        try? FileManager.default.removeItem(at: directory)
        removed(self)
    }

    /// Keeps an edited copy beside the original, under a new name, and
    /// returns where. `source` is the system's temporary file, which may
    /// disappear once this returns, so it is copied at once.
    public func keepEditedCopy(from source: URL, named name: String) -> URL? {
        guard !isRemoved, FileExportCommand.isSafeFilename(name), name != url.lastPathComponent else { return nil }
        var destination = directory.appending(path: name)
        var suffix = 2
        while FileManager.default.fileExists(atPath: destination.path) {
            let stem = (name as NSString).deletingPathExtension
            let ext = (name as NSString).pathExtension
            destination = directory.appending(path: ext.isEmpty ? "\(stem) \(suffix)" : "\(stem) \(suffix).\(ext)")
            suffix += 1
        }
        do {
            try FileManager.default.copyItem(at: source, to: destination)
            editedCopies.append(destination)
            return destination
        } catch {
            return nil
        }
    }
}

/// Stages one explicit Studio export at a time without holding the entire
/// file in memory, and the images the app stages for Quick Look and
/// sharing. No native API credential or cookie is used. The only
/// destination is a new app-private directory, then system UI.
@MainActor
public final class FileExportCoordinator {
    /// Shows a staged file. The presenter releases it once when the person
    /// is done with it, and returns false when it showed nothing.
    public var present: (@MainActor (StagedFile) -> Bool)?
    private let root: URL
    private let maximumBytes: Int64
    private var active: Transfer?
    private var idleDeadline: Task<Void, Never>?
    /// Staged files that a consumer still holds.
    private var live: [ObjectIdentifier: StagedFile] = [:]

    private struct Transfer {
        let owner: ObjectIdentifier
        let id: String
        let directory: URL
        let url: URL
        let handle: FileHandle
        var count: Int64 = 0
        var sharing = false
    }

    public init(root: URL = FileManager.default.temporaryDirectory.appending(path: "TilecastFileExports", directoryHint: .isDirectory),
                maximumBytes: Int64 = 8 * 1024 * 1024 * 1024) {
        self.root = root
        self.maximumBytes = maximumBytes
    }

    /// Removes what an earlier launch left behind. Nothing is swept while
    /// a file is still being received or held.
    func sweep() {
        guard active == nil, live.isEmpty else { return }
        try? FileManager.default.removeItem(at: root)
    }

    /// Whether anything is staged now.
    public var isStaging: Bool { active != nil || !live.isEmpty }

    /// Stages bytes the app made, such as a screen's preview image, for
    /// Quick Look and sharing. The caller holds the result once and
    /// releases it when done. Returns nil for an unsafe name or more than
    /// the staging limit.
    public func stage(_ data: Data, filename: String) -> StagedFile? {
        guard FileExportCommand.isSafeFilename(filename), !data.isEmpty, Int64(data.count) <= maximumBytes else { return nil }
        let directory = root.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        let url = directory.appending(path: filename)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: url, options: Self.writeOptions)
        } catch {
            try? FileManager.default.removeItem(at: directory)
            return nil
        }
        return track(StagedFile(url: url, directory: directory) { [weak self] in self?.forget($0) })
    }

    private func track(_ file: StagedFile) -> StagedFile {
        live[ObjectIdentifier(file)] = file
        return file
    }

    private func forget(_ file: StagedFile) {
        live[ObjectIdentifier(file)] = nil
    }

    #if os(iOS)
    static let writeOptions: Data.WritingOptions = [.completeFileProtection]
    #else
    static let writeOptions: Data.WritingOptions = []
    #endif

    func handle(_ command: FileExportCommand, from bridge: StudioBridge) -> Bool {
        let owner = ObjectIdentifier(bridge)
        switch command {
        case .start(let id, let filename):
            guard active == nil, present != nil, FileExportCommand.isSafeFilename(filename) else { return false }
            let directory = root.appending(path: UUID().uuidString, directoryHint: .isDirectory)
            let url = directory.appending(path: filename)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                #if os(iOS)
                let attributes: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.complete]
                #else
                let attributes: [FileAttributeKey: Any] = [:]
                #endif
                guard FileManager.default.createFile(atPath: url.path, contents: nil, attributes: attributes) else {
                    try? FileManager.default.removeItem(at: directory)
                    return false
                }
                active = Transfer(owner: owner, id: id, directory: directory, url: url, handle: try FileHandle(forWritingTo: url))
                armDeadline()
                return true
            } catch {
                try? FileManager.default.removeItem(at: directory)
                return false
            }
        case .append(let id, let data):
            guard var transfer = active, transfer.owner == owner, transfer.id == id, !transfer.sharing else { return false }
            guard !data.isEmpty, data.count <= 262_144, Int64(data.count) <= maximumBytes - transfer.count else {
                clear()
                return false
            }
            do {
                try transfer.handle.write(contentsOf: data)
                transfer.count += Int64(data.count)
                active = transfer
                armDeadline()
                return true
            } catch {
                clear()
                return false
            }
        case .finish(let id):
            guard var transfer = active, transfer.owner == owner, transfer.id == id, !transfer.sharing else { return false }
            do { try transfer.handle.close() } catch { clear(); return false }
            idleDeadline?.cancel()
            transfer.sharing = true
            active = transfer
            let directory = transfer.directory
            let file = track(StagedFile(url: transfer.url, directory: directory) { [weak self] file in
                self?.forget(file)
                guard self?.active?.directory == directory else { return }
                self?.active = nil
            })
            guard present?(file) == true else {
                forget(file)
                clear()
                return false
            }
            return true
        case .cancel(let id):
            guard let transfer = active, transfer.owner == owner, transfer.id == id, !transfer.sharing else { return false }
            clear()
            return true
        }
    }

    func withdraw(from bridge: StudioBridge) {
        if active?.owner == ObjectIdentifier(bridge) { cancelReceiving() }
    }

    func cancelReceiving() {
        if active?.sharing == false { clear() }
    }

    private func armDeadline() {
        idleDeadline?.cancel()
        idleDeadline = Task { [weak self] in
            try? await Task.sleep(for: .seconds(60))
            guard !Task.isCancelled else { return }
            self?.cancelReceiving()
        }
    }

    private func clear() {
        idleDeadline?.cancel()
        idleDeadline = nil
        if let transfer = active {
            if !transfer.sharing { try? transfer.handle.close() }
            try? FileManager.default.removeItem(at: transfer.directory)
        }
        active = nil
    }
}
