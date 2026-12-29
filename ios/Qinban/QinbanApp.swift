import SwiftUI
import StoreKit

@main
@MainActor
struct QinbanApp: App {
    @StateObject private var journey = FirstJourney()

    var body: some Scene {
        WindowGroup {
            FirstRoot()
                .environmentObject(journey)
                .tint(LakeColor.pine)
        }
    }
}

struct FirstRoot: View {
    @EnvironmentObject private var journey: FirstJourney
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase

    private var dissolve: AnyTransition {
        guard !reduced else { return .identity }
        // Keep the outgoing surface visible until the new artwork has faded in.
        return .asymmetric(
            insertion: .opacity.animation(.easeOut(duration: 0.32)),
            removal: .opacity.animation(.easeIn(duration: 0.20).delay(0.18)))
    }

    var body: some View {
        ZStack {
            ZStack {
                switch journey.step {
                case .account: AccountLanding()
                case .tutorial: LakeTutorial()
                case .library: NativeLibraryHome()
                }
            }
            .id(journey.step)
            .transition(dissolve)
        }
        .background(LakeColor.night.ignoresSafeArea())
        .animation(reduced ? .none : .easeInOut(duration: 0.38), value: journey.step)
        .preferredColorScheme(journey.step == .library ? .light : .dark)
        .task { await journey.configure() }
        .onChange(of: phase) { value in
            if value != .active { journey.player.pause() }
            else { Task { await journey.revalidate() } }
        }
    }
}

enum MusicPath: String, CaseIterable, Codable {
    case beginning = "钢琴入门", classics = "古典名曲", guitar = "吉他入门"

    var firstID: String {
        switch self {
        case .beginning: return "qinban-practice-demo"
        case .classics: return "intermediate-beethoven-woo59"
        case .guitar: return "guitar-beginner-open-strings"
        }
    }

    var icon: String {
        switch self {
        case .beginning: return "pianokeys"
        case .classics: return "music.quarternote.3"
        case .guitar: return "guitars"
        }
    }

    func recommends(_ piece: NativePiece) -> Bool {
        piece.level == (self == .beginning ? "入门" : self == .guitar ? "吉他" : "进阶")
    }
}

struct PracticeProfile: Codable, Equatable {
    var finished = false
    var interest: MusicPath = .beginning
    var saved = Set<String>()
    var recent: String?
    var positions = [String: Double]()
    var rates = [String: Double]()
    // Optional so existing offline and account-specific profiles stay decodable.
    var notation: PracticeStyle?
}

@MainActor
final class FirstJourney: ObservableObject {
    enum Step { case account, tutorial, library }
    @Published private(set) var step: Step = .account
    @Published private(set) var account = NativeAccount(baseURL: nil)
    @Published private(set) var service: URL?
    @Published private(set) var preparing = true
    @Published var notice: String?
    @Published var profile = PracticeProfile()
    @Published var chosen: NativePiece?
    @Published var loadError: String?
    @Published var query = ""
    @Published private(set) var recordingSpace: RecordingSpace?
    let player = NativePlayer()

    private var profileURL: URL?
    private let storage: URL?
    private var initialConfiguration = true
    private var generation = UUID()

    init(storage: URL? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first) {
        self.storage = storage
    }

    #if DEBUG
    // Injection for the isolated URLProtocol fixtures; no app launch flag bypasses authentication.
    convenience init(testAccount: NativeAccount, origin: URL, storage: URL) {
        self.init(storage: storage)
        account = testAccount
        service = origin
        initialConfiguration = false
        preparing = false
    }
    #endif

    func configure(retry: Bool = false) async {
        guard initialConfiguration || (retry && !preparing && account.session == nil) else { return }
        initialConfiguration = false
        preparing = true
        defer { preparing = false }
        do {
            let destination: AppConfiguration.Destination
            #if DEBUG
            destination = .sandbox
            #else
            let receipt: VerificationResult<AppTransaction>
            if retry { receipt = try await AppTransaction.refresh() }
            else { receipt = try await AppTransaction.shared }
            guard case .verified(let app) = receipt, app.bundleID == Bundle.main.bundleIdentifier,
                  app.environment == .production || app.environment == .sandbox
            else { throw NativeAccount.Failure.unconfigured }
            destination = app.environment == .production ? .production : .sandbox
            #endif
            let url = try AppConfiguration.load(destination: destination).origin
            guard !Task.isCancelled else { return }
            service = url
            account = NativeAccount(baseURL: url)
            notice = nil
        } catch {
            service = nil
            if retry { notice = unavailableMessage }
        }
    }

    var unavailableMessage: String {
        #if DEBUG
        return "尚未配置测试账号服务。可先离线体验教程。"
        #else
        return "暂时无法连接账号服务。请检查网络后重试，或先离线体验。"
        #endif
    }

    func enter(offline: Bool) {
        let key: String
        if offline {
            account.cancel()
            key = "guest"
        } else {
            guard let user = account.session?.user, user.state == "active",
                  let id = UUID(uuidString: user.id), let host = service?.host else {
                notice = "登录状态未确认，请重新登录。"
                account.cancel()
                return
            }
            key = host + "-" + id.uuidString
        }
        notice = nil
        recordingSpace?.revoke()
        let recordingFolder = storage?.resolvingSymlinksInPath()
            .appendingPathComponent("recordings-" + key, isDirectory: true)
        recordingSpace = RecordingSpace(folder: recordingFolder, guest: offline)
        profileURL = storage?.appendingPathComponent("practice-" + key + ".json")
        profile = PracticeProfile()
        if let url = profileURL, let data = try? Data(contentsOf: url),
           let stored = try? JSONDecoder().decode(PracticeProfile.self, from: data) {
            profile = stored
        }
        let target = profile.recent ?? profile.interest.firstID
        choose(NativeLibrary.items.first { $0.id == target } ?? NativeLibrary.items.first)
        step = profile.finished ? .library : .tutorial
    }

    func choose(_ piece: NativePiece?) {
        player.stop()
        loadError = nil
        do {
            guard let piece else { throw NativeMusicError.missingResource }
            let score = try piece.load()
            player.load(score)
            player.speed = 1
            chosen = piece
        } catch {
            chosen = nil
            loadError = "这份乐谱未能打开，请选择其他曲目。"
        }
    }

    /// Library taps can arrive in quick succession. Only the live selection
    /// owns the player, and opening a preview reuses its decoded score.
    func prepareLibraryPiece(_ piece: NativePiece, preview: Bool) async -> Bool {
        guard !Task.isCancelled, step == .library else { return false }
        let activeProfile = profileURL
        player.pause()
        loadError = nil
        do {
            let score: NativeScore
            if let existing = player.score, existing.id == piece.id {
                score = existing
            } else {
                let decode = Task.detached(priority: .userInitiated) { try piece.load() }
                score = try await decode.value
            }
            guard !Task.isCancelled, step == .library, activeProfile == profileURL else { return false }
            player.load(score)
            player.speed = preview ? 1 : profile.rates[piece.id] ?? 1
            if !preview {
                chosen = piece
                player.seek(to: profile.positions[piece.id] ?? 0)
                profile.recent = piece.id
                persist()
            }
            return true
        } catch {
            if !Task.isCancelled, step == .library, activeProfile == profileURL {
                loadError = "乐谱未能打开，请重新点选或换一首。"
            }
            return false
        }
    }

    func select(_ path: MusicPath) {
        profile.interest = path
        choose(NativeLibrary.items.first { $0.id == path.firstID })
    }

    var libraryFeature: NativePiece? {
        if let recent = profile.recent, let piece = NativeLibrary.items.first(where: { $0.id == recent }) {
            return piece
        }
        // The onboarding exercise is intentionally only two bars long.
        // Keep it in the list, but open a complete beginner piece on first use.
        if profile.interest == .beginning, chosen?.id == MusicPath.beginning.firstID {
            return NativeLibrary.items.first { $0.id != MusicPath.beginning.firstID && profile.interest.recommends($0) } ?? chosen
        }
        return chosen
    }

    func preparePractice(from results: [NativePiece]) {
        if let first = results.first, chosen.map({ results.contains($0) }) != true {
            choose(first)
        }
        player.seek(to: 0)
    }

    func tutorial() {
        query = ""
        if player.score?.id != chosen?.id { choose(chosen) }
        player.loop = nil
        player.speed = 1
        player.stop()
        step = .tutorial
    }

    func finishTutorial() {
        player.pause()
        if !profile.finished, let id = chosen?.id, profile.rates[id] == nil {
            profile.rates[id] = player.speed
        }
        profile.finished = true
        persist()
        step = .library
    }

    func persist() {
        guard let url = profileURL else { return }
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(profile).write(to: url, options: [.atomic, .completeFileProtection])
        } catch {
            loadError = "本机未能保存练习偏好，请检查可用空间。"
        }
    }

    func revalidate() async {
        guard step != .account, account.session != nil else { return }
        let current = account
        do { try await current.validateSession() }
        catch NativeAccount.Failure.expired {
            guard current === account else { return }
            exit()
            notice = "登录已过期，请重新登录。"
        } catch {
            // A network failure is not proof of revocation. Transcribed files
            // live in this device's profile and never require a remote fetch.
        }
    }

    func exit() {
        recordingSpace?.revoke()
        recordingSpace = nil
        player.stop()
        query = ""
        chosen = nil
        profileURL = nil
        profile = PracticeProfile()
        loadError = nil
        notice = nil
        let old = account
        account = NativeAccount(baseURL: service)
        let key = UUID()
        generation = key
        step = .account
        Task {
            do { try await old.logout() }
            catch {
                if generation == key && step == .account {
                    notice = "本机已退出，网络异常，未能确认服务器会话已撤销。"
                }
            }
        }
    }
}
