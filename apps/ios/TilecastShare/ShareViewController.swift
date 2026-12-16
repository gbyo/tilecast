import UIKit
import UniformTypeIdentifiers

/// This extension never holds a Tilecast credential or makes a network request.
/// The containing app imports the saved media in the context of Studio's
/// explicit media request (including its destination folder).
final class ShareViewController: UIViewController {
    private let status = UILabel()
    private let save = UIButton(type: .system)
    private var saving = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        status.text = String(localized: "Save shared photos and videos to Tilecast. Open Add Media in Studio to import them.")
        status.numberOfLines = 0
        status.font = .preferredFont(forTextStyle: .body)
        let cancel = UIButton(type: .system)
        cancel.setTitle(String(localized: "Cancel"), for: .normal)
        cancel.addTarget(self, action: #selector(cancelShare), for: .touchUpInside)
        save.configuration = .filled()
        save.setTitle(String(localized: "Save to Tilecast"), for: .normal)
        save.addTarget(self, action: #selector(saveShare), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [status, save, cancel])
        stack.axis = .vertical
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
            stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor)
        ])
    }

    @objc private func cancelShare() {
        guard !saving else { return }
        extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    @objc private func saveShare() {
        guard !saving else { return }
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? [])
            .flatMap { $0.attachments ?? [] }
        saving = true
        save.isEnabled = false
        status.text = String(localized: "Saving…")
        Task {
            do {
                try await ShareWriter.store(providers)
                extensionContext?.completeRequest(returningItems: nil)
            } catch {
                status.text = String(localized: "Could not save this media. Try again or share fewer files.")
                saving = false
                save.isEnabled = true
            }
        }
    }
}

private enum ShareWriter {
    static let byteLimit: Int64 = 1_000_000_000

    @MainActor static func store(_ providers: [NSItemProvider]) async throws {
        guard (1...20).contains(providers.count),
              let group = Bundle.main.object(forInfoDictionaryKey: "TilecastShareAppGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { throw CocoaError(.fileWriteUnknown) }

        let root = container.appendingPathComponent("SharedMedia", isDirectory: true)
        let id = UUID().uuidString
        let pending = root.appendingPathComponent("Pending-" + id, isDirectory: true)
        let ready = root.appendingPathComponent(id, isDirectory: true)
        let fm = FileManager.default
        try fm.createDirectory(at: pending, withIntermediateDirectories: true,
                               attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        defer { try? fm.removeItem(at: pending) }
        var excludedRoot = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try excludedRoot.setResourceValues(values)
        var remaining = byteLimit
        for provider in providers {
            let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
            guard let type = types.first(where: { $0.conforms(to: .image) || $0.conforms(to: .movie) })
            else { throw CocoaError(.fileReadUnsupportedScheme) }
            let directory = pending.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try fm.createDirectory(at: directory, withIntermediateDirectories: false)
            let limit = remaining
            remaining -= try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Int64, any Error>) in
                provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                    do {
                        if let error { throw error }
                        guard let url else { throw CocoaError(.fileReadUnknown) }
                        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                        guard info.isRegularFile == true, info.isSymbolicLink != true,
                              let size = info.fileSize, size > 0, Int64(size) <= limit
                        else { throw CocoaError(.fileReadTooLarge) }
                        // Only the extension from the type identifier is used;
                        // the external name cannot create a directory or path.
                        let ext = type.preferredFilenameExtension ?? (type.conforms(to: .image) ? "jpg" : "mov")
                        let stem = url.deletingPathExtension().lastPathComponent
                            .unicodeScalars.filter { $0.value >= 32 && $0.value != 127 && $0 != "/" && $0 != "\\" }
                        let name = String(String.UnicodeScalarView(stem)).trimmingCharacters(in: .whitespacesAndNewlines)
                        let safeName = name.isEmpty || name == "." || name == ".." ? "Shared media" : String(name.prefix(100))
                        let destination = directory.appendingPathComponent(safeName + "." + ext)
                        try FileManager.default.copyItem(at: url, to: destination)
                        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: destination.path)
                        continuation.resume(returning: Int64(size))
                    } catch { continuation.resume(throwing: error) }
                }
            }
        }
        // Publish only complete batches; the app ignores Pending directories.
        try fm.moveItem(at: pending, to: ready)
    }
}
