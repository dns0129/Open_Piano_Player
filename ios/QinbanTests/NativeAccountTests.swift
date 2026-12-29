import XCTest
@testable import Qinban

final class NativeAccountTests: XCTestCase {
    private final class Stub: URLProtocol {
        static let sessionID = "0a767478-1887-4dc8-82fc-64190f8907d4"
        static let challengeID = "0a767478-1887-4dc8-82fc-64190f8907d5"

        private static let lock = NSLock()
        private static var requests: [Int: Int] = [:]

        static func count(_ port: Int, increment: Bool = false) -> Int {
            lock.lock()
            defer { lock.unlock() }
            if increment { requests[port, default: 0] += 1 }
            return requests[port, default: 0]
        }

        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}

        override func startLoading() {
            guard let url = request.url, url.host == "account.example", url.scheme == "https" else {
                XCTFail("Unexpected destination")
                client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                return
            }
            let cookie = request.value(forHTTPHeaderField: "Cookie")
            let csrf = request.value(forHTTPHeaderField: "X-CSRF-Token")
            let method = request.httpMethod
            let body = bodyData().flatMap {
                try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
            }
            if method != "GET" {
                XCTAssertNotNil(request.value(forHTTPHeaderField: "Idempotency-Key"))
                if method == "POST" {
                    XCTAssertEqual(cookie, "__Host-qinban_login=nonce")
                    XCTAssertEqual(csrf, "login-token")
                }
            }
            let user = ["id": "d31edfaf-9256-401e-b4dc-380f7d2c458f", "email": "test@example.org", "state": "active", "role": "user"]
            let session: [String: Any] = ["user": user, "sessionId": Self.sessionID, "csrfToken": "session-token"]
            let accountCookie = "__Host-qinban_session=account; Secure; HttpOnly; Path=/"
            switch url.path {
            case "/api/v1/product":
                respond(200, ["registration": ["open": false]])
            case "/api/v1/auth/context":
                if url.port == 8452 { _ = Self.count(8452, increment: true) }
                XCTAssertEqual(method, "GET")
                XCTAssertNil(cookie)
                switch url.port {
                case 8443:
                    client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
                case 8444:
                    respond(307, [:], headers: ["Location": "https://other.example/auth/context"])
                case 8445:
                    break
                default:
                    respond(200, ["csrfToken": "login-token"],
                            headers: ["Set-Cookie": "__Host-qinban_login=nonce; Secure; HttpOnly; Path=/"])
                }
            case "/api/v1/auth/code":
                XCTAssertEqual(body?["purpose"] as? String, "login")
                XCTAssertEqual(body?["email"] as? String, "test@example.org")
                XCTAssertEqual(body?["inviteCode"] as? String, "QB-7KX2M-P9QRT")
                XCTAssertNil(body?["password"])
                respond(202, ["challengeId": Self.challengeID, "retryAfterSeconds": 60,
                              "expiresAt": ISO8601DateFormatter().string(from: Date().addingTimeInterval(600))])
            case "/api/v1/auth/verify":
                XCTAssertEqual(body?["challengeId"] as? String, Self.challengeID)
                XCTAssertEqual(body?["code"] as? String, "01234567")
                if body?["password"] != nil {
                    respond(200, session.merging(["isNewAccount": true, "invite": ["bonusTasks": 3]]) { old, _ in old },
                            headers: ["Set-Cookie": accountCookie])
                } else {
                    respond(200, session, headers: ["Set-Cookie": accountCookie])
                }
            case "/api/v1/auth/password":
                XCTAssertEqual(body?["email"] as? String, "test@example.org")
                XCTAssertEqual(body?["remember"] as? Bool, false)
                if body?["password"] as? String == "wrong" {
                    respond(401, ["code": "INVALID_CREDENTIALS"])
                } else {
                    respond(200, session, headers: url.port == 8446 ? [:] : ["Set-Cookie": accountCookie])
                }
            case "/api/v1/session":
                XCTAssertEqual(method, "GET")
                XCTAssertEqual(cookie, "__Host-qinban_session=account")
                let port = url.port ?? 443
                let refresh = (8449...8451).contains(port) && Self.count(port, increment: true) > 1
                if port == 8447 || (port == 8451 && refresh) {
                    respond(401, ["code": "SESSION_REQUIRED"])
                } else if port == 8448 || (port == 8449 && refresh) {
                    client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
                } else if port == 8450 && refresh {
                    var changed = session
                    changed["sessionId"] = Self.challengeID
                    respond(200, changed)
                } else {
                    respond(200, session)
                }
            case "/api/v1/sessions/" + Self.sessionID:
                XCTAssertEqual(method, "DELETE")
                XCTAssertEqual(cookie, "__Host-qinban_session=account")
                XCTAssertEqual(csrf, "session-token")
                respond(204, [:])
            default:
                XCTFail("Unexpected request")
                client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            }
        }

        private func bodyData() -> Data? {
            if let data = request.httpBody { return data }
            guard let stream = request.httpBodyStream else { return nil }
            stream.open()
            defer { stream.close() }
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while true {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count < 0 { return nil }
                if count == 0 { return data }
                data.append(contentsOf: buffer.prefix(count))
            }
        }

        private func respond(_ status: Int, _ payload: [String: Any], headers: [String: String] = [:]) {
            let response = HTTPURLResponse(url: request.url!, statusCode: status,
                                           httpVersion: "HTTP/1.1", headerFields: headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if status != 204 {
                client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: payload))
            }
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    @MainActor
    private func account(_ port: Int = 443) -> NativeAccount {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Stub.self]
        return NativeAccount(baseURL: URL(string: "https://account.example:\(port)"), configuration: configuration)
    }

    @MainActor
    func testAccountAndGuestHaveSeparateFirstRuns() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let client = account()
        let journey = FirstJourney(testAccount: client, origin: URL(string: "https://account.example")!, storage: folder)
        XCTAssertEqual(journey.step, .account)
        journey.enter(offline: false)
        XCTAssertEqual(journey.step, .account)
        _ = try await client.requestCode(email: "test@example.org", inviteCode: "7kx2m p9qrt")
        _ = try await client.verify(code: "01234567", password: "test password")
        journey.enter(offline: false)
        XCTAssertEqual(journey.step, .tutorial)
        journey.select(.classics)
        journey.profile.saved.insert(MusicPath.classics.firstID)
        journey.finishTutorial()
        XCTAssertEqual(journey.step, .library)
        journey.exit()
        XCTAssertNil(journey.account.session)
        journey.enter(offline: true)
        XCTAssertEqual(journey.step, .tutorial)
        XCTAssertTrue(journey.profile.saved.isEmpty)
        XCTAssertEqual(journey.profile.interest, .beginning)
        journey.finishTutorial()
        journey.exit()
        journey.enter(offline: true)
        XCTAssertEqual(journey.step, .library)
        journey.tutorial()
        XCTAssertEqual(journey.step, .tutorial)
        let other = account()
        _ = try await other.login(email: "test@example.org", password: "test password")
        let restored = FirstJourney(testAccount: other, origin: URL(string: "https://account.example")!, storage: folder)
        restored.enter(offline: false)
        XCTAssertEqual(restored.step, .library)
        XCTAssertEqual(restored.chosen?.id, MusicPath.classics.firstID)
        XCTAssertEqual(restored.profile.saved, [MusicPath.classics.firstID])
    }

    @MainActor
    func testRegistrationAndLogout() async throws {
        let client = account()
        try await client.loadRegistrationPolicy()
        XCTAssertEqual(client.registrationOpen, false)
        let issued = try await client.requestCode(email: " Test@example.org ", inviteCode: "7kx2m p9qrt")
        XCTAssertEqual(issued.retryAfterSeconds, 60)
        do {
            _ = try await client.requestCode(email: issued.email, inviteCode: "QB-7KX2M-P9QRS")
            XCTFail("Changed invite accepted during cooldown")
        } catch NativeAccount.Failure.message {}
        _ = try await client.requestCode(email: issued.email, inviteCode: "7kx2m p9qrt")
        let session = try await client.verify(code: "０１２３-４５６７", password: "test password")
        XCTAssertTrue(session.isNewAccount)
        XCTAssertEqual(session.bonusTasks, 3)
        XCTAssertEqual(client.session?.user.email, issued.email)
        try await client.logout()
        XCTAssertNil(client.session)
    }

    @MainActor
    func testKnownAccountAndCancellation() async throws {
        let client = account()
        _ = try await client.requestCode(email: "test@example.org", inviteCode: "QB-7KX2M-P9QRT")
        let existing = try await client.verify(code: "01234567")
        XCTAssertFalse(existing.isNewAccount)
        client.cancel()
        XCTAssertNil(client.session)
        do {
            _ = try await client.login(email: "test@example.org", password: "wrong")
            XCTFail("Invalid password accepted")
        } catch NativeAccount.Failure.message(let text) {
            XCTAssertEqual(text, "邮箱或密码不正确。")
        }
        XCTAssertNil(client.session)
        let signedIn = try await client.login(email: "test@example.org", password: "test password")
        XCTAssertFalse(signedIn.isNewAccount)
        try await client.logout()
    }

    @MainActor
    func testInvalidOriginsAndUnavailableSessions() async {
        for origin in ["http://account.example", "https://user@account.example", "https://account.example/path"] {
            let client = NativeAccount(baseURL: URL(string: origin))
            XCTAssertFalse(client.isConfigured)
            do {
                _ = try await client.login(email: "test@example.org", password: "test password")
                XCTFail("Invalid origin accepted")
            } catch NativeAccount.Failure.unconfigured {} catch { XCTFail("Unexpected error") }
        }
        for port in [8443, 8444, 8446, 8447] {
            let client = account(port)
            do {
                _ = try await client.login(email: "test@example.org", password: "test password")
                XCTFail("Unverified session accepted")
            } catch NativeAccount.Failure.offline {
                XCTAssertEqual(port, 8443)
            } catch NativeAccount.Failure.invalidResponse {
                XCTAssertTrue([8444, 8446].contains(port))
            } catch NativeAccount.Failure.expired {
                XCTAssertEqual(port, 8447)
            } catch { XCTFail("Unexpected error") }
            XCTAssertNil(client.session)
        }
    }

    @MainActor
    func testUnconfirmedRegistration() async throws {
        let client = account(8448)
        _ = try await client.requestCode(email: "test@example.org", inviteCode: "7kx2m p9qrt")
        do {
            _ = try await client.verify(code: "01234567", password: "test password")
            XCTFail("Unconfirmed registration accepted")
        } catch NativeAccount.Failure.unconfirmed {}
        XCTAssertNil(client.session)
    }

    @MainActor
    func testSessionRevalidation() async throws {
        for port in [8449, 8450, 8451] {
            let client = account(port)
            let initial = try await client.login(email: "test@example.org", password: "test password")
            do {
                try await client.validateSession()
                XCTFail("Expected failure during refresh")
            } catch NativeAccount.Failure.offline {
                XCTAssertEqual(port, 8449)
                XCTAssertEqual(client.session?.sessionId, initial.sessionId)
            } catch NativeAccount.Failure.expired {
                XCTAssertTrue([8450, 8451].contains(port))
                XCTAssertNil(client.session)
            }
        }
    }

    @MainActor
    func testFormResetReusesNonce() async throws {
        let client = account(8452)
        let count = Stub.count(8452)
        _ = try await client.requestCode(email: "test@example.org", inviteCode: "7kx2m p9qrt")
        client.formReset()
        do {
            _ = try await client.verify(code: "01234567")
            XCTFail("Challenge survived form reset")
        } catch NativeAccount.Failure.message {}
        _ = try await client.requestCode(email: "test@example.org", inviteCode: "7kx2m p9qrt")
        XCTAssertEqual(Stub.count(8452), count + 1)
        client.cancel()
        _ = try await client.requestCode(email: "test@example.org", inviteCode: "7kx2m p9qrt")
        XCTAssertEqual(Stub.count(8452), count + 2)
    }

    @MainActor
    func testInterruptedLogin() async {
        let client = account(8445)
        let operation = Task { try await client.login(email: "test@example.org", password: "test password") }
        await Task.yield()
        client.cancel()
        operation.cancel()
        do {
            _ = try await operation.value
            XCTFail("Cancelled request completed")
        } catch is CancellationError {} catch { XCTFail("Unexpected error") }
        XCTAssertNil(client.session)
    }
}
