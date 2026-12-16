import Foundation
import Testing
@testable import TilecastClient
@testable import TilecastCore

@MainActor
@Suite struct FileExportTests {
    @Test func stagesChunksAndCleansAfterShareCompletion() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let exports = FileExportCoordinator(root: root)
        let main = StudioBridge(origin: serverOrigin)
        let other = StudioBridge(origin: serverOrigin, context: .presentation)
        var shared: StagedFile?
        exports.present = { file in shared = file; return true }
        #expect(exports.handle(.start("export-1", "report.csv"), from: main))
        #expect(!exports.handle(.start("export-2", "other.csv"), from: other))
        #expect(!exports.handle(.append("export-1", Data("wrong".utf8)), from: other))
        #expect(exports.handle(.append("export-1", Data("abc".utf8)), from: main))
        #expect(exports.handle(.append("export-1", Data("def".utf8)), from: main))
        #expect(exports.handle(.finish("export-1"), from: main))
        let file = try #require(shared)
        let url = file.url
        #expect(url.lastPathComponent == "report.csv")
        #expect(try Data(contentsOf: url) == Data("abcdef".utf8))
        // One export at a time, until the person is done with this one.
        #expect(!exports.handle(.start("export-3", "next.csv"), from: main))
        file.release()
        #expect(!FileManager.default.fileExists(atPath: url.path))
        #expect(!exports.isStaging)
        #expect(exports.handle(.start("export-3", "next.csv"), from: main))
    }

    @Test func keepsAFileUntilEveryConsumerFinishes() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let exports = FileExportCoordinator(root: root)
        let file = try #require(exports.stage(Data("jpeg".utf8), filename: "Lobby.jpg"))
        // Quick Look holds it; the person marks it up, which keeps a copy.
        let edit = root.appending(path: "markup-temp.jpg")
        try Data("edited".utf8).write(to: edit)
        let copy = try #require(file.keepEditedCopy(from: edit, named: "Lobby (Edited).jpg"))
        #expect(try Data(contentsOf: file.url) == Data("jpeg".utf8), "Markup never replaces the original")
        #expect(try Data(contentsOf: copy) == Data("edited".utf8))
        // The copy's share sheet holds it after Quick Look closes.
        file.hold()
        file.release()
        exports.sweep()
        #expect(FileManager.default.fileExists(atPath: copy.path), "a held file survives a sweep")
        file.release()
        #expect(!FileManager.default.fileExists(atPath: file.url.path))
        #expect(!FileManager.default.fileExists(atPath: copy.path))
        #expect(!exports.isStaging)
        file.release()
        file.hold()
        #expect(file.isRemoved, "releasing again changes nothing")
    }

    @Test func refusesUnsafeOrOversizeImagesAndCopies() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let exports = FileExportCoordinator(root: root, maximumBytes: 4)
        #expect(exports.stage(Data("12345".utf8), filename: "big.jpg") == nil)
        #expect(exports.stage(Data("1".utf8), filename: "../escape.jpg") == nil)
        #expect(exports.stage(Data(), filename: "empty.jpg") == nil)
        let file = try #require(exports.stage(Data("1".utf8), filename: "a.jpg"))
        let edit = root.appending(path: "temp.jpg")
        try Data("2".utf8).write(to: edit)
        #expect(file.keepEditedCopy(from: edit, named: "a.jpg") == nil, "never under the original's name")
        #expect(file.keepEditedCopy(from: edit, named: "../b.jpg") == nil)
        let first = try #require(file.keepEditedCopy(from: edit, named: "a (Edited).jpg"))
        let second = try #require(file.keepEditedCopy(from: edit, named: "a (Edited).jpg"))
        #expect(first != second)
        file.release()
    }

    @Test func rejectsOversizeAndRemovesPartialOnWithdrawal() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let exports = FileExportCoordinator(root: root, maximumBytes: 4)
        let page = StudioBridge(origin: serverOrigin)
        exports.present = { _ in false }
        #expect(!exports.handle(.start("a", "../unsafe"), from: page))
        #expect(exports.handle(.start("a", "x.csv"), from: page))
        #expect(!exports.handle(.append("a", Data("12345".utf8)), from: page))
        #expect(try FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty)
        #expect(exports.handle(.start("b", "x.csv"), from: page))
        exports.withdraw(from: page)
        #expect(try FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty)
        #expect(!exports.handle(.finish("b"), from: page))
    }

    @Test func headerRefusesBusyDisabledAndUnknownActions() throws {
        let actions: [[String: Any]] = [
                ["id": "save", "label": "Save", "icon": "activity", "busy": true],
                ["id": "retry", "label": "Retry", "icon": "activity", "disabled": true],
                ["id": "open", "label": "Open", "icon": "activity"],
        ]
        let menu: [[String: Any]] = [["id": "export", "label": "Export", "busy": true]]
        let header: [String: Any] = ["title": "Fixture", "actions": actions, "menu": menu]
        let message = envelope("presentation/update", ["presentationId": "p-1", "header": header])
        guard case .accept(.presentationUpdate(let update), _) = NativeBridgeProtocol.decode(message) else {
            Issue.record("header was refused"); return
        }
        let decodedHeader = try #require(update.header)
        #expect(decodedHeader.actions[0].isBusy)
        #expect(!decodedHeader.permitsAction("save"))
        #expect(!decodedHeader.permitsAction("retry"))
        #expect(!decodedHeader.permitsAction("export"))
        #expect(!decodedHeader.permitsAction("unknown"))
        #expect(decodedHeader.permitsAction("open"))
    }
}
