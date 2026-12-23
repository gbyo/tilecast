import QuickLook
import TilecastCore
import UIKit
import UniformTypeIdentifiers

/// Shows a staged file: in Quick Look when the system can preview it, with
/// Markup for images and PDFs, or in the share sheet otherwise.
///
/// Quick Look has its own share button. Markup never changes the staged
/// file: Quick Look saves an edited copy, which the app keeps beside the
/// original and offers in the share sheet once Quick Look closes, so the
/// person decides where the copy goes. Nothing is uploaded, and a file that
/// came from the Server is never replaced there.
@MainActor
enum StagedFilePresenter {
    /// Releases `file` once the person is done. Returns false when nothing
    /// could be shown; the file is then released at once.
    static func present(_ file: StagedFile) -> Bool {
        if QLPreviewController.canPreview(file.url as NSURL), QuickLookSession.present(file) { return true }
        if SystemSharePresenter.presentFile(file.url, completion: { file.release() }) { return true }
        file.release()
        return false
    }

    /// Opens Markup's host, Quick Look, directly. Returns false when the
    /// file cannot be previewed.
    static func markUp(_ file: StagedFile) -> Bool {
        guard QLPreviewController.canPreview(file.url as NSURL), QuickLookSession.present(file) else {
            file.release()
            return false
        }
        return true
    }
}

/// One Quick Look presentation of one staged file.
@MainActor
private final class QuickLookSession: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    /// The presentation on screen. Quick Look holds its delegate weakly.
    private static var current: QuickLookSession?

    private let file: StagedFile
    private var editedCopy: URL?
    private var editSaveFailed = false

    private init(file: StagedFile) {
        self.file = file
    }

    static func present(_ file: StagedFile) -> Bool {
        guard current == nil, let presenter = TopViewController.find() else { return false }
        let session = QuickLookSession(file: file)
        let controller = QLPreviewController()
        controller.dataSource = session
        controller.delegate = session
        current = session
        presenter.present(controller, animated: !UIAccessibility.isReduceMotionEnabled)
        return true
    }

    nonisolated func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

    nonisolated func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
        MainActor.assumeIsolated { file.url as NSURL }
    }

    nonisolated func previewController(_ controller: QLPreviewController, editingModeFor previewItem: any QLPreviewItem) -> QLPreviewItemEditingMode {
        MainActor.assumeIsolated {
            guard let type = UTType(filenameExtension: file.url.pathExtension),
                  type.conforms(to: .image) || type.conforms(to: .pdf) else { return .disabled }
            // Markup always makes a copy. The staged original stays as it was.
            return .createCopy
        }
    }

    nonisolated func previewController(_ controller: QLPreviewController, didSaveEditedCopyOf previewItem: any QLPreviewItem, at modifiedContentsURL: URL) {
        // Quick Look's temporary copy may go away after this returns.
        MainActor.assumeIsolated {
            let original = file.url
            let stem = original.deletingPathExtension().lastPathComponent
            let ext = modifiedContentsURL.pathExtension.isEmpty ? original.pathExtension : modifiedContentsURL.pathExtension
            let name = String(localized: "\(stem) (Edited)", comment: "The file name of a marked-up copy. The argument is the original name without its extension.")
            let requestedName = ext.isEmpty ? name : "\(name).\(ext)"
            // Reserve ample space for the extension and collision suffix.
            let boundedName = requestedName.utf8.count <= 180
                ? requestedName : (ext.isEmpty ? "Edited copy" : "Edited copy.\(ext)")
            if let copy = file.keepEditedCopy(from: modifiedContentsURL, named: boundedName) {
                editedCopy = copy
                editSaveFailed = false
            } else {
                editSaveFailed = true
            }
        }
    }

    nonisolated func previewControllerDidDismiss(_ controller: QLPreviewController) {
        MainActor.assumeIsolated {
            QuickLookSession.current = nil
            if editSaveFailed {
                let alert = UIAlertController(
                    title: String(localized: "Couldn’t Save Edited Copy"),
                    message: String(localized: "The edited file could not be copied."),
                    preferredStyle: .alert
                )
                alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { [file, editedCopy] _ in
                    if let editedCopy {
                        file.hold()
                        if !SystemSharePresenter.presentFile(editedCopy, completion: { file.release() }) { file.release() }
                    }
                    file.release()
                })
                if let presenter = TopViewController.find() {
                    presenter.present(alert, animated: !UIAccessibility.isReduceMotionEnabled)
                    return
                }
            }
            if let editedCopy {
                // The share sheet holds the file while it shows the copy.
                file.hold()
                if !SystemSharePresenter.presentFile(editedCopy, completion: { [file] in file.release() }) {
                    file.release()
                }
            }
            file.release()
        }
    }
}
