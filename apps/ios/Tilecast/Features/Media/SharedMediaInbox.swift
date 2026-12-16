import Foundation
import SwiftUI
import TilecastCore
import UniformTypeIdentifiers

/// A local, credential-free inbox. A share is never an upload or a server
/// selection; only Studio's existing Add Media request may consume a file.
enum SharedMediaInbox {
    static func files(kinds: [MediaIntakeKind]) -> [URL] {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "TilecastShareAppGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return [] }
        let root = container.appendingPathComponent("SharedMedia", isDirectory: true)
        let fm = FileManager.default
        let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey]
        func children(_ url: URL) -> [URL] {
            (try? fm.contentsOfDirectory(at: url, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles])) ?? []
        }
        func realDirectory(_ url: URL) -> Bool {
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { return false }
            return values.isDirectory == true && values.isSymbolicLink != true
        }
        var result: [URL] = []
        let expiry = Date().addingTimeInterval(-7 * 24 * 60 * 60)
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

struct SharedMediaSource: MediaIntakeSource {
    let url: URL

    func materialize(into directory: URL, staging: MediaStaging) async throws -> MediaIntakeFile {
        try Task.checkCancellation()
        let file = try await FileImportSource(url: url).materialize(into: directory, staging: staging)
        // Once staged, the existing durable intake owns the copy.
        try? FileManager.default.removeItem(at: url)
        return file
    }
}

struct SharedMediaPicker: View {
    let files: [URL]
    let allowsMultiple: Bool
    let onFinish: ([URL]) -> Void
    @State private var selected: Set<URL> = []

    var body: some View {
        NavigationStack {
            List(files, id: \.self) { url in
                Button {
                    if selected.contains(url) { selected.remove(url) }
                    else if allowsMultiple { selected.insert(url) }
                    else { selected = [url] }
                } label: {
                    HStack {
                        Text(verbatim: url.lastPathComponent)
                            .foregroundStyle(.primary)
                        Spacer()
                        if selected.contains(url) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                    }
                }
                .accessibilityAddTraits(selected.contains(url) ? .isSelected : [])
            }
            .navigationTitle("Shared Media")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { onFinish([]) }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Import") { onFinish(files.filter { selected.contains($0) }) }
                        .disabled(selected.isEmpty)
                }
            }
        }
    }
}
