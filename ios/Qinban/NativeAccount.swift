import Foundation

@MainActor
final class NativeAccount {
    struct Session: Decodable {
        struct User: Decodable {
            let id: String
            let email: String
            let state: String
            let role: String
        }

        fileprivate struct Invite: Decodable {
            let bonusTasks: Int
        }

        let user: User
        let sessionId: UUID
        fileprivate let csrfToken: String
        fileprivate let invite: Invite?
        private let newAccount: Bool?

        var isNewAccount: Bool { newAccount ?? false }

        private enum CodingKeys: String, CodingKey {
            case user, sessionId, csrfToken, invite
            case newAccount = "isNewAccount"
        }

        var bonusTasks: Int? { invite?.bonusTasks }
    }

    struct Challenge {
        let email: String
        let expiresAt: Date
        let retryAfterSeconds: Int
    }

    private struct PendingChallenge {
        let details: Challenge
        let id: UUID
        let invite: String?
        let resendAt: Date
    }

    enum Failure: LocalizedError {
        case unconfigured, offline, busy, invalidResponse, expired, unconfirmed
        case message(String)

        var errorDescription: String? {
            switch self {
            case .unconfigured: return "账号服务地址尚未配置。"
            case .expired: return "登录已过期，请重新登录。"
            case .unconfirmed: return "账号可能已创建，但未能确认登录状态，请重新登录。"
            case .offline: return "网络连接已断开，请联网后重试。"
            case .busy: return "正在处理上一次请求，请稍候。"
            case .invalidResponse: return "账号服务暂时不可用，请稍后重试。"
            case .message(let text): return text
            }
        }
    }

    private struct Context {
        let csrf: String
        let cookie: String
    }

    private struct Product: Decodable {
        struct Registration: Decodable {
            let open: Bool
        }
        let registration: Registration
    }

    private struct ContextResponse: Decodable {
        let csrfToken: String
    }

    private struct CodeResponse: Decodable {
        let challengeId: UUID
        let expiresAt: String
        let retryAfterSeconds: Int
    }

    private struct ErrorResponse: Decodable {
        let code: String
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private let origin: URL?
    private let configuration: URLSessionConfiguration
    private var pending: (id: UUID, task: Task<(Data, URLResponse), Error>)?
    private var challenge: PendingChallenge?
    private var loginContext: (credentials: Context, expiresAt: Date)?
    private var sessionCookie: String?
    private(set) var session: Session?
    var isConfigured: Bool { origin != nil }

    init(baseURL: URL?, configuration: URLSessionConfiguration = .ephemeral) {
        self.origin = baseURL.flatMap { url in
            guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  parts.scheme?.lowercased() == "https",
                  let host = parts.host, !host.isEmpty,
                  !host.lowercased().hasSuffix(".invalid"),
                  !host.contains("$"), !host.contains("*"),
                  parts.user == nil, parts.password == nil,
                  parts.query == nil, parts.fragment == nil,
                  parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
                  parts.port.map({ (1...65535).contains($0) }) ?? true else { return nil }
            return parts.url
        }
        // Keep only the two account cookies in this instance, including across ports.
        let isolated = URLSessionConfiguration.ephemeral
        isolated.protocolClasses = configuration.protocolClasses
        isolated.httpCookieStorage = nil
        isolated.httpShouldSetCookies = false
        isolated.urlCredentialStorage = nil
        isolated.urlCache = nil
        isolated.timeoutIntervalForRequest = 20
        isolated.timeoutIntervalForResource = 40
        self.configuration = isolated
    }

    private(set) var registrationOpen: Bool?

    func loadRegistrationPolicy() async throws {
        let (data, _) = try await request("product", method: "GET", status: 200)
        registrationOpen = try decode(Product.self, data).registration.open
    }

    func cancel() {
        session = nil
        sessionCookie = nil
        registrationOpen = nil
        loginContext = nil
        formReset()
    }

    // Switching forms must keep the same nonce so an already emailed code can be reused.
    func formReset() {
        pending?.task.cancel()
        pending = nil
        challenge = nil
    }

    func login(email: String, password: String) async throws -> Session {
        let address = try addressForLogin(email)
        guard !password.isEmpty else { throw Failure.message("请输入密码。") }
        challenge = nil
        let context = try await contextForLogin()
        return try await signIn(path: "auth/password", context: context, email: address,
                                body: ["email": address, "password": password, "remember": false])
    }

    func requestCode(email: String, inviteCode: String = "") async throws -> Challenge {
        let address = try addressForLogin(email)
        var body = ["email": address, "purpose": "login"]
        let invite = try formattedInvite(inviteCode)
        if let invite { body["inviteCode"] = invite }
        if let challenge, challenge.details.email == address,
           challenge.invite != invite, challenge.resendAt > Date() {
            throw Failure.message("更换邀请码后，请在 60 秒冷却期结束后重新获取验证码。")
        }
        let loginContext = try await contextForLogin()
        let (data, _) = try await request("auth/code", context: loginContext, body: body, status: 202)
        challenge = nil
        let result = try decode(CodeResponse.self, data)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let expires = formatter.date(from: result.expiresAt)
            ?? ISO8601DateFormatter().date(from: result.expiresAt),
              (0...600).contains(result.retryAfterSeconds) else { throw Failure.invalidResponse }
        let issued = Challenge(email: address, expiresAt: expires,
                               retryAfterSeconds: result.retryAfterSeconds)
        challenge = PendingChallenge(details: issued, id: result.challengeId,
                                     invite: invite,
                                     resendAt: Date().addingTimeInterval(TimeInterval(result.retryAfterSeconds)))
        return issued
    }

    func verify(code: String, password: String? = nil) async throws -> Session {
        try checkAvailable()
        guard let challenge, let loginContext, challenge.details.expiresAt > Date() else {
            throw Failure.message("验证码已过期，请重新获取。")
        }
        let digits = code.applyingTransform(.fullwidthToHalfwidth, reverse: false)?
            .filter { $0.isASCII && $0.isNumber } ?? ""
        guard digits.count == 8 else { throw Failure.message("请输入 8 位邮箱验证码。") }
        var body = ["challengeId": challenge.id.uuidString.lowercased(), "code": digits]
        if let password {
            guard password.unicodeScalars.count >= 12, password.utf16.count <= 128 else {
                throw Failure.message("密码须为 12–128 个字符，可使用空格和中文。")
            }
            body["password"] = password
        }
        return try await signIn(path: "auth/verify", context: loginContext.credentials,
                                email: challenge.details.email, body: body)
    }

    func logout() async throws {
        let previous = session
        let previousCookie = sessionCookie
        cancel()
        guard let session = previous, let cookie = previousCookie else { return }
        let context = Context(csrf: session.csrfToken, cookie: cookie)
        do {
            _ = try await request("sessions/" + session.sessionId.uuidString.lowercased(),
                                  method: "DELETE", context: context, status: 204)
        } catch Failure.expired {
            return
        }
    }

    private func checkAvailable() throws {
        try Task.checkCancellation()
        guard isConfigured else { throw Failure.unconfigured }
        guard pending == nil else { throw Failure.busy }
        guard session == nil else { throw Failure.message("请先退出当前账号。") }
    }

    private func addressForLogin(_ email: String) throws -> String {
        try checkAvailable()
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let pattern = #"^[-a-z0-9.!#$%&'*+/=?^_`{|}~]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$"#
        guard address.count <= 254, address.range(of: pattern, options: .regularExpression) != nil else {
            throw Failure.message("请输入有效邮箱。")
        }
        return address
    }

    private func formattedInvite(_ value: String) throws -> String? {
        guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        var raw = value.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        if raw.count == 12 && raw.hasPrefix("QB") { raw.removeFirst(2) }
        guard raw.count == 10, raw.allSatisfy("ABCDEFGHJKMNPQRSTVWXYZ23456789".contains) else {
            throw Failure.message("请输入有效邀请码。")
        }
        return "QB-\(raw.prefix(5))-\(raw.suffix(5))"
    }

    private func contextForLogin() async throws -> Context {
        if let loginContext, loginContext.expiresAt > Date() { return loginContext.credentials }
        let (data, response) = try await request("auth/context", method: "GET", status: 200)
        let result = try decode(ContextResponse.self, data)
        guard !result.csrfToken.isEmpty else { throw Failure.invalidResponse }
        let credentials = Context(csrf: result.csrfToken, cookie: try cookie("__Host-qinban_login", response))
        loginContext = (credentials, Date().addingTimeInterval(600))
        return credentials
    }

    private func signIn(path: String, context: Context, email: String,
                        body: [String: Any]) async throws -> Session {
        let (data, response) = try await request(path, context: context, body: body, status: 200)
        challenge = nil
        loginContext = nil
        let result = try decode(Session.self, data)
        guard result.user.email.lowercased() == email, !result.user.id.isEmpty,
              result.user.state == "active", !result.csrfToken.isEmpty else {
            throw Failure.invalidResponse
        }
        let token = try cookie("__Host-qinban_session", response)
        do {
            try await confirm(result, cookie: token)
        } catch Failure.offline {
            throw Failure.unconfirmed
        }
        sessionCookie = token
        session = result
        return result
    }

    func validateSession() async throws {
        guard let session, let cookie = sessionCookie else { throw Failure.expired }
        do {
            try await confirm(session, cookie: cookie)
        } catch Failure.expired {
            cancel()
            throw Failure.expired
        }
    }

    private func confirm(_ result: Session, cookie: String) async throws {
        let credentials = Context(csrf: result.csrfToken, cookie: cookie)
        let (check, _) = try await request("session", method: "GET", context: credentials, status: 200)
        let confirmed = try decode(Session.self, check)
        guard confirmed.sessionId == result.sessionId, confirmed.user.id == result.user.id,
              confirmed.user.email == result.user.email, confirmed.user.state == "active",
              confirmed.user.role == result.user.role, confirmed.csrfToken == result.csrfToken else {
            throw Failure.expired
        }
    }

    private func cookie(_ name: String, _ response: HTTPURLResponse) throws -> String {
        guard let url = response.url, let header = response.value(forHTTPHeaderField: "Set-Cookie"),
              let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url)
                .first(where: { $0.name == name && !$0.value.isEmpty && $0.isSecure &&
                    $0.path == "/" && $0.domain.lowercased() == url.host?.lowercased() }) else {
            throw Failure.invalidResponse
        }
        return "\(name)=\(cookie.value)"
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) }
        catch { throw Failure.invalidResponse }
    }

    private nonisolated static func fetch(_ urlRequest: URLRequest, using transport: URLSession) async throws -> (Data, URLResponse) {
        try await transport.data(for: urlRequest)
    }

    private func request(_ path: String, method: String = "POST", context: Context? = nil,
                         body: [String: Any]? = nil, status: Int) async throws -> (Data, HTTPURLResponse) {
        try Task.checkCancellation()
        guard let origin else { throw Failure.unconfigured }
        guard pending == nil else { throw Failure.busy }
        let url = origin.appendingPathComponent("api/v1/" + path)
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let context {
            request.setValue(context.cookie, forHTTPHeaderField: "Cookie")
            if method != "GET" {
                request.setValue(context.csrf, forHTTPHeaderField: "X-CSRF-Token")
                request.setValue(UUID().uuidString, forHTTPHeaderField: "Idempotency-Key")
            }
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }

        let transport = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
        let identifier = UUID()
        let task = Task { try await Self.fetch(request, using: transport) }
        pending = (identifier, task)
        defer {
            transport.finishTasksAndInvalidate()
            if pending?.id == identifier {
                pending = nil
            }
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await withTaskCancellationHandler {
                try await task.value
            } onCancel: {
                task.cancel()
            }
        } catch {
            if pending?.id != identifier || Task.isCancelled { throw CancellationError() }
            guard let urlError = error as? URLError else { throw Failure.invalidResponse }
            switch urlError.code {
            case .notConnectedToInternet, .networkConnectionLost: throw Failure.offline
            case .timedOut: throw Failure.message("连接超时，请稍后重试。")
            default: throw Failure.invalidResponse
            }
        }
        try Task.checkCancellation()
        guard pending?.id == identifier else { throw CancellationError() }
        guard let http = response as? HTTPURLResponse, http.url == url,
              !(300...399).contains(http.statusCode) else { throw Failure.invalidResponse }
        if path == "session", http.statusCode == 401 { throw Failure.expired }
        guard http.statusCode == status else { throw serverFailure(data) }
        return (data, http)
    }

    private func serverFailure(_ data: Data) -> Failure {
        switch (try? decode(ErrorResponse.self, data))?.code {
        case "INVALID_CREDENTIALS": return .message("邮箱或密码不正确。")
        case "INVALID_EMAIL": return .message("请输入有效邮箱。")
        case "INVALID_PASSWORD": return .message("密码须为 12–128 个字符，可使用空格和中文。")
        case "INVALID_CODE": return .message("验证码无效或已过期。已有账号请使用登录入口。")
        case "INVITE_INVALID", "INVALID_INVITE": return .message("邀请码无效、已过期或已用完。")
        case "RATE_LIMITED", "AUTH_RATE_LIMIT", "AUTH_BUSY": return .message("请求过于频繁，请稍后重试。")
        case "SESSION_REQUIRED": return .expired
        case "CSRF":
            loginContext = nil
            challenge = nil
            return .message("登录验证已过期，请重新开始。")
        default: return .invalidResponse
        }
    }
}
