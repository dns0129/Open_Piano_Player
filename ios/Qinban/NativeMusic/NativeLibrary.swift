import Foundation

enum NativeMusicError: LocalizedError {
    case missingResource, invalidScore, invalidSample, unavailableOutput

    var errorDescription: String? {
        switch self {
        case .missingResource: return "找不到本地音乐资源"
        case .invalidScore: return "乐谱数据有误"
        case .unavailableOutput: return "当前没有可用的音频输出，请检查播放设备。"
        case .invalidSample: return "钢琴采样无法读取"
        }
    }
}

enum NativeLibrary {
    // Editorial order mirrors lib/discovery-catalog.mjs. Never enumerate uploads.
    private static let ids = [
        "intermediate-beethoven-woo59",
        "beginner-burgmuller-op100-03",
        "intermediate-chopin-op28-04",
        "beginner-burgmuller-op100-02",
        "intermediate-beethoven-op13-m2",
        "beginner-burgmuller-op100-10",
        "intermediate-bach-bwv779",
        "beginner-burgmuller-op100-01",
        "intermediate-chopin-op28-07",
        "beginner-burgmuller-op100-05",
        "intermediate-beethoven-woo82",
        "beginner-burgmuller-op100-06",
        "intermediate-bach-bwv775",
        "beginner-burgmuller-op100-08",
        "intermediate-chopin-op28-06",
        "intermediate-chopin-op28-20",
        "intermediate-beethoven-op49-1-m1",
        "intermediate-beethoven-op49-1-m2",
        "intermediate-beethoven-op49-2-m1",
        "intermediate-beethoven-op49-2-m2",
        "intermediate-bach-bwv781",
        "intermediate-bach-bwv784",
        "intermediate-bach-bwv785",
        "intermediate-bach-bwv786",
        "guitar-beginner-first-string",
        "guitar-beginner-open-strings",
        "guitar-beginner-c-am-arpeggio",
        "guitar-beginner-two-strings",
        "qinban-practice-demo",
    ]

    private struct Index: Decodable {
        let version: Int
        let scores: [Entry]
    }

    private struct Entry: Decodable {
        let id, title, composer, file: String
        let tempo: Double
        let timeSignature: [Int]
        let license, instrument: String?
        let reviewRequired: Bool?
    }

    static let items: [NativePiece] = {
        var entries: [String: Entry] = [:]
        if let data = try? resource("index"),
           let index = try? JSONDecoder().decode(Index.self, from: data), index.version == 1 {
            for entry in index.scores where ids.contains(entry.id) {
                entries[entry.id] = entry
            }
        }
        return ids.enumerated().compactMap { position, id in
            if id == "qinban-practice-demo" {
                return NativePiece(id: id, fullTitle: "C 大调练习示例", composer: "琴伴",
                                   level: "入门", meter: "4/4", license: "琴伴原创练习",
                                   tempo: 80, art: position % 9)
            }
            guard let entry = entries[id], entry.file == "scores/\(id).json",
                  entry.reviewRequired != true, let license = entry.license, !license.isEmpty,
                  !entry.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  entry.tempo > 0, entry.timeSignature.count == 2,
                  entry.timeSignature.allSatisfy({ $0 > 0 }) else { return nil }
            let level = entry.instrument == "guitar" ? "吉他" :
                (id.hasPrefix("intermediate-") ? "进阶" : "入门")
            return NativePiece(id: id, fullTitle: entry.title, composer: entry.composer,
                               level: level, meter: entry.timeSignature.map(String.init).joined(separator: "/"),
                               license: license, tempo: entry.tempo, art: position % 9)
        }
    }()

    static func resource(_ name: String) throws -> Data {
        guard let url = Bundle.main.url(forResource: name, withExtension: "json") else {
            throw NativeMusicError.missingResource
        }
        return try Data(contentsOf: url)
    }

    static func search(_ query: String, level: String? = nil) -> [NativePiece] {
        let words = query.split(whereSeparator: \.isWhitespace).map { normalize(String($0)) }
        return items.filter { piece in
            (level == nil || level == piece.level) && words.allSatisfy {
                $0.isEmpty || piece.searchText.contains($0)
            }
        }
    }

    fileprivate static func normalize(_ value: String) -> String {
        value.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
                      locale: Locale(identifier: "en_US_POSIX"))
            .filter { $0.isLetter || $0.isNumber }
    }
}

struct NativePiece: Identifiable, Hashable {
    let id, fullTitle, composer, level, meter, license: String
    let tempo: Double
    let art: Int

    var title: String {
        let parts = fullTitle.components(separatedBy: " · ")
        return parts.prefix(parts.dropFirst().first?.contains("乐章") == true ? 2 : 1)
            .joined(separator: " · ")
    }

    var shortComposer: String {
        let name = composer.split(separator: " ").last.map(String.init) ?? composer
        return name.first?.isASCII == false ? name : composer
    }

    fileprivate var searchText: String {
        let aliases = [
            "intermediate-beethoven-woo59": "致愛麗絲 爱丽丝 elise fur",
            "intermediate-beethoven-op13-m2": "悲愴",
            "qinban-practice-demo": "C major practice"
        ]
        let instruments = level == "吉他" ? "guitar" : "piano 钢琴"
        return NativeLibrary.normalize([id, fullTitle, composer, level, instruments,
                                        aliases[id] ?? ""].joined(separator: " "))
    }

    func load() throws -> NativeScore {
        struct Document: Decodable {
            let version: Int
            let score: NativeScore
        }
        let document = try JSONDecoder().decode(Document.self, from: NativeLibrary.resource(id))
        let score = document.score
        guard document.version == 1, score.id == id, score.tempo > 0, score.durationBeats > 0,
              score.timeSignature.count == 2, score.timeSignature.allSatisfy({ $0 > 0 }),
              (-7...7).contains(score.keySignature), score.hasValidMeasures,
              !score.notes.isEmpty, score.notes.allSatisfy({
                  (21...108).contains($0.midi) && $0.beat >= 0 && $0.duration > 0 &&
                  $0.beat + $0.duration <= score.durationBeats + 0.000001
              }), (score.tempoMap ?? []).allSatisfy({
                  $0.beat >= 0 && $0.bpm > 0
              }) else { throw NativeMusicError.invalidScore }
        return score
    }
}

struct NativeScore: Decodable {
    struct Tempo: Decodable {
        let beat, bpm: Double
    }

    struct Measure: Decodable {
        let measure: Int?
        let beat, duration: Double
        let timeSignature: [Int]?
        let keySignature: Int?
    }

    struct Source: Decodable {
        let kind: String
    }

    struct Rest: Decodable {
        let beat, duration: Double
        let staff: Int
        let provenance: String?
        let rhythm: NativeNote.Rhythm?
    }

    let id, title, composer: String
    let notes: [NativeNote]
    let durationBeats, tempo: Double
    let timeSignature: [Int]
    let keySignature: Int
    let measureMap: [Measure]?
    let tempoMap: [Tempo]?
    let source: Source?
    let rests: [Rest]?

    fileprivate var hasValidMeasures: Bool {
        guard let measureMap, !measureMap.isEmpty else { return true }
        var end = 0.0
        for bar in measureMap {
            let meter = bar.timeSignature ?? timeSignature
            guard meter.count == 2, meter.allSatisfy({ $0 > 0 }),
                  (-7...7).contains(bar.keySignature ?? keySignature),
                  abs(bar.beat - end) < 0.00001, bar.duration > 0 else { return false }
            end = bar.beat + bar.duration
        }
        return abs(end - durationBeats) < 0.00001
    }

    // Keep the keyboard fixed while playing so the same finger always triggers the same note.
    var startingOctave: Int {
        min(96, max(24, ((notes.first?.midi ?? 60) / 12) * 12))
    }

    var measureStarts: [Double] {
        if let measureMap, !measureMap.isEmpty { return measureMap.map(\.beat) }
        let length = Double(timeSignature[0]) * 4 / Double(timeSignature[1])
        return Array(stride(from: 0.0, to: durationBeats, by: length))
    }
}

struct NativeNote: Decodable, Identifiable {
    struct Pitch: Decodable {
        let step: String
        let octave, alter: Int
    }

    struct Rhythm: Decodable {
        struct Tuplet: Decodable {
            let actual, normal: Int
            let group: String?
        }

        let type: String
        let dots: Int
        let tuplets: [Tuplet]?
    }

    let id, hand: String
    let midi: Int
    let beat, duration: Double
    let velocity: Double?
    let staff: Int?
    let pitch: Pitch?
    let rhythm: Rhythm?
    let accidental, tieTo: String?

    var staffIndex: Int {
        (staff ?? (hand == "left" ? 2 : 1)) == 2 ? 1 : 0
    }

    func isSustaining(at position: Double) -> Bool {
        // Source onsets and lengths are independently rounded to six decimals.
        beat < position && beat + duration > position + 0.0000015
    }
}
