import Foundation

/// Stages one explicit Studio export at a time without holding the entire
/// file in memory. No native API credential or cookie is used. The only
/// destination is a new app-private directory, then the system share UI.
@MainActor
public final class FileExportCoordinator {
    public var present: (@MainActor (URL, @escaping @MainActor () -> Void) -> Bool)?
    private let root: URL
    private let maximumBytes: Int64
    private var active: Transfer?
    private var idleDeadline: Task<Void, Never>?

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

    func sweep() {
        guard active == nil else { return }
        try? FileManager.default.removeItem(at: root)
    }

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
            guard present?(transfer.url, { [weak self] in
                guard self?.active?.directory == directory else { return }
                self?.clear()
            }) == true else {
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
