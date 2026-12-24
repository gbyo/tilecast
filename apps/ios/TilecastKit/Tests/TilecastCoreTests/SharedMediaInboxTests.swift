import Foundation
import Testing
@testable import TilecastCore

@Suite struct SharedMediaInboxTests {
    private func root() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func file(in root: URL, batch: String, name: String) throws -> URL {
        let directory = root.appendingPathComponent(batch).appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(name)
        try Data([1, 2, 3]).write(to: file)
        return file
    }

    @Test func onlyCompletedCompatibleFilesAreVisible() throws {
        let root = try root()
        defer { try? FileManager.default.removeItem(at: root) }
        let batch = UUID().uuidString
        let image = try file(in: root, batch: batch, name: "Image.jpg")
        let movie = try file(in: root, batch: batch, name: "Video.mov")
        _ = try file(in: root, batch: batch, name: "Notes.txt")
        _ = try file(in: root, batch: "Pending-" + UUID().uuidString, name: "Pending.jpg")
        _ = try file(in: root, batch: "not-a-share", name: "Other.jpg")
        #expect(SharedMediaInbox.files(in: root, kinds: [.image]) == [image])
        #expect(SharedMediaInbox.files(in: root, kinds: [.video]) == [movie])
        #expect(Set(SharedMediaInbox.files(in: root, kinds: [.image, .video])) == Set([image, movie]))
    }

    @Test func expiredBatchesAreRemovedAndSymlinksIgnored() throws {
        let root = try root()
        defer { try? FileManager.default.removeItem(at: root) }
        let oldID = UUID().uuidString
        _ = try file(in: root, batch: oldID, name: "Old.jpg")
        let old = root.appendingPathComponent(oldID)
        try FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-8 * 86400)], ofItemAtPath: old.path)
        let fresh = try file(in: root, batch: UUID().uuidString, name: "Fresh.jpg")
        let link = fresh.deletingLastPathComponent().appendingPathComponent("Link.jpg")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: fresh)
        #expect(SharedMediaInbox.files(in: root, kinds: [.image]) == [fresh])
        #expect(!FileManager.default.fileExists(atPath: old.path))
    }
}
