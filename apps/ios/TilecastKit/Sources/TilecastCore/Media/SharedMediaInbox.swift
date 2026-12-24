import Foundation
import UniformTypeIdentifiers

/// Lists only completed, bounded share batches. Pending directories are invisible.
public enum SharedMediaInbox {
    public static func files(in root: URL, kinds: [MediaIntakeKind], now: Date = Date()) -> [URL] {
        let fm = FileManager.default
        let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey]
        func children(_ url: URL) -> [URL] {
            (try? fm.contentsOfDirectory(at: url, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles])) ?? []
        }
        func realDirectory(_ url: URL) -> Bool {
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { return false }
            return values.isDirectory == true && values.isSymbolicLink != true
        }
        guard realDirectory(root) else { return [] }
        var result: [URL] = []
        let expiry = now.addingTimeInterval(-7 * 24 * 60 * 60)
        for batch in children(root) where realDirectory(batch) {
            let pending = batch.lastPathComponent.hasPrefix("Pending-")
            let batchID = pending ? String(batch.lastPathComponent.dropFirst(8)) : batch.lastPathComponent
            guard UUID(uuidString: batchID) != nil else { continue }
            if let modified = try? batch.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
               modified < expiry {
                try? fm.removeItem(at: batch)
                continue
            }
            guard !pending else { continue }
            for item in children(batch) where realDirectory(item) && UUID(uuidString: item.lastPathComponent) != nil {
                for file in children(item) {
                    guard let values = try? file.resourceValues(forKeys: Set(keys)),
                          values.isRegularFile == true, values.isSymbolicLink != true,
                          let type = UTType(filenameExtension: file.pathExtension),
                          kinds.contains(where: { type.conforms(to: $0 == .image ? .image : .movie) })
                    else { continue }
                    result.append(file)
                }
            }
        }
        return result.sorted { $0.path < $1.path }
    }
}
