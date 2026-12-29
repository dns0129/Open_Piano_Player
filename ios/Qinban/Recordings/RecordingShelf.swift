import Foundation

actor RecordingShelf {
    struct Entry: Identifiable, Sendable {
        let id: UUID
        let title: String
        let bpm: Int
        let noteCount: Int
        let modified: Date
    }

    struct Listing: Sendable {
        var entries: [Entry] = []
        var unreadableCount = 0
    }

    private enum Issue: String, LocalizedError {
        case unavailable = "无法访问本地曲谱目录，请检查设备存储空间。"
        case missing = "找不到这份曲谱，请刷新列表。"
        case invalid = "曲谱内容无效或版本不支持。"
        case damaged = "曲谱文件损坏或无法读取，已保留原文件。"
        case write = "保存失败，请检查设备存储空间后重试。"
        case deletion = "删除失败，请刷新列表后重试。"

        var errorDescription: String? { rawValue }
    }

    private let folder: URL?
    private let limit = 4 * 1024 * 1024

    init(folder: URL?) {
        self.folder = folder
    }

// The date is part of our own document. No file-system timestamps or library
    // of file bookmarks are needed. One actor owns the profile's folder.
    private struct Saved: Codable {
        let savedAt: Date
        let score: RecordingScore
    }

    private func directory(create: Bool = false) throws -> URL? {
        try Task.checkCancellation()
        guard var folder, folder.isFileURL, folder.path != "/", !folder.pathComponents.contains("..") else {
            throw Issue.unavailable
        }
        let manager = FileManager.default
        let parent = folder.deletingLastPathComponent()
        guard parent.resolvingSymlinksInPath().path == parent.path,
              (try? manager.destinationOfSymbolicLink(atPath: folder.path)) == nil else {
            throw Issue.unavailable
        }
        do {
            var isDirectory: ObjCBool = false
            if !manager.fileExists(atPath: folder.path, isDirectory: &isDirectory) {
                guard create else { return nil }
                try manager.createDirectory(at: folder, withIntermediateDirectories: true)
            } else if !isDirectory.boolValue { throw Issue.unavailable }
            guard folder.resolvingSymlinksInPath().path == folder.path else { throw Issue.unavailable }
            if create {
                var flags = URLResourceValues()
                flags.isExcludedFromBackup = true
                try folder.setResourceValues(flags)
            }
            return folder
        } catch { throw Issue.unavailable }
    }

    private func file(_ id: UUID, in directory: URL) -> URL {
        directory.appendingPathComponent(id.uuidString + ".json")
    }

    private func read(_ id: UUID, in directory: URL) throws -> Saved {
        try Task.checkCancellation()
        let url = file(id, in: directory)
        let manager = FileManager.default
        guard (try? manager.destinationOfSymbolicLink(atPath: url.path)) == nil else { throw Issue.damaged }
        guard manager.fileExists(atPath: url.path) else { throw Issue.missing }
        guard let props = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              props.isRegularFile == true, let size = props.fileSize, (1...limit).contains(size),
              let data = try? Data(contentsOf: url), data.count == size,
              let saved = try? JSONDecoder().decode(Saved.self, from: data),
              saved.score.id == id, saved.score.valid else { throw Issue.damaged }
        try Task.checkCancellation()
        return saved
    }

    func list() throws -> Listing {
        var result = Listing()
        guard let folder = try directory() else { return result }
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else {
            throw Issue.unavailable
        }
        for name in names where name.hasSuffix(".json") {
            try Task.checkCancellation()
            guard let id = UUID(uuidString: String(name.dropLast(5))),
                  name == file(id, in: folder).lastPathComponent else {
                result.unreadableCount += 1
                continue
            }
            do {
                let saved = try read(id, in: folder)
                let score = saved.score
                result.entries.append(Entry(id: id, title: score.title, bpm: score.bpm,
                                            noteCount: score.notes.count, modified: saved.savedAt))
            } catch is CancellationError { throw CancellationError() }
            catch { result.unreadableCount += 1 }
        }
        result.entries.sort {
            if $0.modified == $1.modified { return $0.id.uuidString < $1.id.uuidString }
            return $0.modified > $1.modified
        }
        try Task.checkCancellation()
        return result
    }
func load(_ id: UUID) throws -> RecordingScore {
        guard let folder = try directory() else { throw Issue.missing }
        return try read(id, in: folder).score
    }

    func save(_ score: RecordingScore) throws {
        try Task.checkCancellation()
        guard score.valid, let data = try? JSONEncoder().encode(Saved(savedAt: Date(), score: score)),
              data.count <= limit else { throw Issue.invalid }
        guard let folder = try directory(create: true) else { throw Issue.unavailable }
        do { _ = try read(score.id, in: folder) }
        catch Issue.missing { /* Creating a new work. */ }
        try Task.checkCancellation()
        do {
            try data.write(to: file(score.id, in: folder), options: [.atomic, .completeFileProtection])
        } catch { throw Issue.write }
    }

    func remove(_ id: UUID) throws {
        guard let folder = try directory() else { throw Issue.missing }
        _ = try read(id, in: folder)
        try Task.checkCancellation()
        do { try FileManager.default.removeItem(at: file(id, in: folder)) }
        catch { throw Issue.deletion }
    }
}
