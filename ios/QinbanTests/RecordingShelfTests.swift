import Foundation
import XCTest
@testable import Qinban

final class RecordingShelfTests: XCTestCase {
    private func temporaryFolder() throws -> URL {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        return root
    }

    private func score(_ title: String = "同名曲谱") -> RecordingScore {
        RecordingScore(version: 1, id: UUID(), title: title, meter: .four, bpm: 96,
                       keySignature: 0, offsetSeconds: 0, length: 4,
                       notes: [.init(id: UUID(), midi: 60, beat: 0, duration: 1, strength: 0.7, left: false)])
    }

    private func file(_ folder: URL, _ id: UUID) -> URL {
        folder.appendingPathComponent(id.uuidString + ".json")
    }

    private func expectFailure(_ operation: () async throws -> Void) async {
        do {
            try await operation()
            XCTFail("操作应当失败")
        } catch {
            XCTAssertFalse(error.localizedDescription.isEmpty)
        }
    }

    func testReopenEditAndOrder() async throws {
        let folder = try temporaryFolder().appendingPathComponent("guest")
        let shelf = RecordingShelf(folder: folder)
        let empty = try await shelf.list()
        XCTAssertTrue(empty.entries.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
        let first = score()
        let second = score()
        try await shelf.save(first)
        try await shelf.save(second)
        let reopened = RecordingShelf(folder: folder)
        var edited = first
        edited.title = "../新标题"
        try await reopened.save(edited)
        let listing = try await reopened.list()
        XCTAssertEqual(listing.entries.map(\.id), [first.id, second.id])
        XCTAssertEqual(listing.entries.first?.title, edited.title)
        XCTAssertEqual(listing.entries.first?.bpm, 96)
        XCTAssertEqual(listing.entries.first?.noteCount, 1)
        let saved = try await shelf.load(first.id)
        XCTAssertEqual(saved, edited)
        let values = try folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(values.isExcludedFromBackup, true)
    }

    func testCorruptFilesStayIntact() async throws {
        let folder = try temporaryFolder()
        let shelf = RecordingShelf(folder: folder)
        let good = score()
        try await shelf.save(good)
        var invalid = score()
        invalid.notes[0].midi = 109
        let unsupported = RecordingScore(version: 2, id: UUID(), title: good.title, meter: .four, bpm: 96,
                                         keySignature: 0, offsetSeconds: 0, length: 4, notes: good.notes)
        let corrupt = score()
        let mismatched = score()
        struct Saved: Encodable {
            let score: RecordingScore
            let savedAt = Date()
        }
        let files = [
            (invalid.id, try JSONEncoder().encode(Saved(score: invalid))),
            (unsupported.id, try JSONEncoder().encode(Saved(score: unsupported))),
            (corrupt.id, Data("{".utf8)),
            (mismatched.id, try JSONEncoder().encode(Saved(score: good))),
            (UUID(), Data(count: 4 * 1024 * 1024 + 1))
        ]
        for (id, bytes) in files {
            try bytes.write(to: file(folder, id))
            await expectFailure { _ = try await shelf.load(id) }
        }
        await expectFailure { try await shelf.save(invalid) }
        await expectFailure { try await shelf.save(corrupt) }
        await expectFailure { try await shelf.remove(corrupt.id) }
        let listing = try await shelf.list()
        XCTAssertEqual(listing.unreadableCount, files.count)
        XCTAssertEqual(listing.entries.map(\.id), [good.id])
        for (id, bytes) in files {
            XCTAssertEqual(try Data(contentsOf: file(folder, id)), bytes)
        }
    }

    func testIsolationAndDeletion() async throws {
        let root = try temporaryFolder()
        let guest = RecordingShelf(folder: root.appendingPathComponent("guest"))
        let account = RecordingShelf(folder: root.appendingPathComponent("account"))
        let sharedID = score()
        let other = score()
        try await guest.save(sharedID)
        try await guest.save(other)
        try await account.save(sharedID)
        try await guest.remove(sharedID.id)
        await expectFailure { _ = try await guest.load(sharedID.id) }
        let remaining = try await guest.load(other.id)
        let accountCopy = try await account.load(sharedID.id)
        XCTAssertEqual(remaining, other)
        XCTAssertEqual(accountCopy, sharedID)
    }

    func testLinksAndUnavailableFolder() async throws {
        let root = try temporaryFolder()
        let folder = root.appendingPathComponent("guest")
        let shelf = RecordingShelf(folder: folder)
        let original = score()
        let target = file(root, original.id)
        let bytes = try JSONEncoder().encode(original)
        try bytes.write(to: target)
        let manager = FileManager.default
        try manager.createDirectory(at: folder, withIntermediateDirectories: false)
        try manager.createSymbolicLink(at: file(folder, original.id), withDestinationURL: target)
        await expectFailure { _ = try await shelf.load(original.id) }
        await expectFailure { try await shelf.save(original) }
        await expectFailure { try await shelf.remove(original.id) }
        let link = root.appendingPathComponent("alias")
        try manager.createSymbolicLink(at: link, withDestinationURL: folder)
        let redirected = RecordingShelf(folder: link.appendingPathComponent("new"))
        await expectFailure { try await redirected.save(original) }
        let unavailable = RecordingShelf(folder: nil)
        await expectFailure { try await unavailable.save(original) }
        let blocked = RecordingShelf(folder: target)
        await expectFailure { try await blocked.save(original) }
        XCTAssertEqual(try Data(contentsOf: target), bytes)
        XCTAssertFalse(manager.fileExists(atPath: folder.appendingPathComponent("new").path))
    }

    func testCancelledSave() async throws {
        let folder = try temporaryFolder()
        let shelf = RecordingShelf(folder: folder)
        let original = score()
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            try await shelf.save(original)
        }
        do {
            try await task.value
            XCTFail("取消后不应保存")
        } catch is CancellationError {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: file(folder, original.id).path))
    }
}
