import Foundation
import SwiftUI
import TilecastCore
import UniformTypeIdentifiers

/// A local, credential-free inbox. A share is never an upload or a server
/// selection; only Studio's existing Add Media request may consume a file.
extension SharedMediaInbox {
    static func files(kinds: [MediaIntakeKind]) -> [URL] {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "TilecastShareAppGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return [] }
        return files(in: container.appendingPathComponent("SharedMedia", isDirectory: true), kinds: kinds)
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
    @State private var removed: Set<URL> = []

    private var available: [URL] { files.filter { !removed.contains($0) } }

    var body: some View {
        NavigationStack {
            List {
                ForEach(available, id: \.self) { url in
                Button {
                    if selected.contains(url) { selected.remove(url) }
                    else if allowsMultiple {
                        if selected.count < 20 { selected.insert(url) }
                    }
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
                .onDelete { offsets in
                    let urls = offsets.map { available[$0] }
                    for url in urls {
                        do {
                            try FileManager.default.removeItem(at: url)
                            selected.remove(url)
                            removed.insert(url)
                        } catch { continue }
                    }
                }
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
