import SwiftUI

struct AccountLanding: View {
    @EnvironmentObject private var journey: FirstJourney
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.verticalSizeClass) private var orientation
    @Environment(\.dynamicTypeSize) private var type
    @State private var opened = false
    @State private var typing = false

    var body: some View {
        GeometryReader { geometry in
            let w = geometry.size.width
            let h = geometry.size.height
            let wide = (w >= 940 || (w >= 610 && orientation == .compact)) && !type.isAccessibilitySize
            let panel: CGFloat = min(476, w * 0.48)
            let insets = geometry.safeAreaInsets
            let artHeight = wide ? h : min(w * 1.14, max(210, h - 360))
            let artWidth = wide ? w - panel + 72 : w
            ZStack(alignment: .topLeading) {
                LakeColor.night.ignoresSafeArea()
                LakeScene(kind: .piano, wide: wide)
                    .frame(width: artWidth + insets.leading + (wide ? 0 : insets.trailing),
                           height: artHeight + insets.top + (wide ? insets.bottom : 0))
                    .offset(x: -insets.leading, y: -insets.top)
                    .opacity(opened ? 1 : 0.65)
                    .animation(reduced ? nil : .easeOut(duration: 0.85), value: opened)
                if wide {
                    QinbanMark(size: 48)
                        .padding(.leading, 48).padding(.top, 40)
                }
                ScrollView(showsIndicators: false) {
                    VStack(spacing: 0) {
                        if !wide {
                            HStack {
                                QinbanMark(size: 35)
                                Spacer()
                                ListenButton(player: journey.player)
                            }
                            .padding(.horizontal, 28)
                            .padding(.top, 14)
                            .frame(height: max(92, artHeight - 40), alignment: .top)
                        } else {
                            Spacer(minLength: 22)
                        }
                        LoginForm(typing: $typing)
                            .frame(maxWidth: 420)
                            .padding(.horizontal, wide ? 30 : (w < 365 ? 20 : 28))
                            .padding(.bottom, 10)
                            .background {
                                if !wide {
                                    LinearGradient(colors: [.clear, LakeColor.night, LakeColor.night],
                                                   startPoint: .top, endPoint: UnitPoint(x: 0.5, y: 0.25))
                                        .padding(.top, -55)
                                }
                            }
                        if wide { Spacer(minLength: 22) }
                    }
                    .frame(maxWidth: .infinity, minHeight: h)
                }
                .scrollDismissesKeyboard(.interactively)
                .frame(width: wide ? panel : w, height: h)
                .frame(width: w, alignment: .trailing)
                if wide {
                    ListenButton(player: journey.player).padding(.leading, 48)
                        .frame(height: h - 46, alignment: .bottom)
                }
            }
            .frame(width: w, height: h)
        }
        .onAppear { opened = true }
        .onChange(of: typing) { value in if value { journey.player.pause() } }
    }
}

private struct ListenButton: View {
    @EnvironmentObject private var journey: FirstJourney
    @ObservedObject var player: NativePlayer

    var body: some View {
        Button {
            if player.isPlaying { player.pause() }
            else if let sample = NativeLibrary.items.first(where: { $0.id == MusicPath.beginning.firstID }),
                    let score = try? sample.load() {
                player.load(score)
                player.speed = 1
                player.play()
            }
        } label: {
            PulseBars(active: player.isPlaying, bars: 5)
                .foregroundStyle(LakeColor.pearl)
                .frame(width: 44, height: 44)
                .background(LakeColor.night.opacity(0.55), in: Circle())
                .overlay(Circle().stroke(.white.opacity(0.28)))
        }
        .accessibilityLabel(player.isPlaying ? "暂停试听" : "试听琴伴练习曲")
        .accessibilityIdentifier("welcome.listen")
        .onChange(of: player.error) { issue in
            if issue != nil { journey.notice = "试听暂不可用，请检查音频输出设备。" }
        }
    }
}

private struct LoginForm: View {
    enum Field { case email, password, code, invitation, confirm }
    @Binding var typing: Bool
    @EnvironmentObject private var flow: FirstJourney
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.openURL) private var openURL
    @Namespace private var selector
    @FocusState private var focus: Field?
    @State private var newUser = false
    @State private var byCode = false
    @State private var email = ""
    @State private var password = ""
    @State private var confirm = ""
    @State private var code = ""
    @State private var invite = ""
    @State private var wantsInvitation = false
    @State private var agreed = false
    @State private var challenge: NativeAccount.Challenge?
    @State private var resendAfter = Date.distantPast
    @State private var request: Task<Void, Never>?
    @State private var busy = false

    private var codeLogin: Bool { byCode || newUser }
    private var cta: String {
        if !codeLogin { return "登录" }
        if challenge == nil { return "获取验证码" }
        return newUser ? "创建账号" : "验证并登录"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 0) { tabs; Spacer(minLength: 10); alternative }
                VStack(alignment: .leading) { tabs; alternative }
            }
            .padding(.bottom, 14)
            fields
                .background(.white.opacity(0.075), in: RoundedRectangle(cornerRadius: 19))
                .overlay(RoundedRectangle(cornerRadius: 19).stroke(.white.opacity(focus == nil ? 0.17 : 0.4)))
            if newUser && challenge == nil {
                Button {
                    wantsInvitation.toggle()
                    if !wantsInvitation { invite = "" }
                } label: {
                    Label(wantsInvitation ? "收起邀请码" : "有邀请码？", systemImage: wantsInvitation ? "minus" : "plus")
                        .font(.subheadline).frame(minHeight: 44)
                }
                .disabled(busy)
            }
            if byCode && !newUser {
                Text("未注册的邮箱首次验证后将创建账号。")
                    .font(.footnote).padding(.top, 10)
            }
            if challenge != nil { resend }
            consent.padding(.top, newUser || challenge != nil ? 0 : 9)
            if let message = flow.notice {
                Text(message).font(.subheadline)
                    .foregroundStyle(LakeColor.gold)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 10)
                    .accessibilityIdentifier("account.error")
                    .onAppear { UIAccessibility.post(notification: .announcement, argument: message) }
            }
            Button(action: submit) {
                ZStack {
                    if busy {
                        ProgressView().tint(LakeColor.night).accessibilityLabel("正在处理")
                    } else {
                        Text(cta)
                        Image(systemName: "arrow.right").font(.body).frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
            }
            .buttonStyle(LakeButton())
            .accessibilityIdentifier("account.continue")
            .disabled(busy || flow.preparing)
            .padding(.top, 6)
            Button {
                reset()
                flow.enter(offline: true)
            } label: {
                HStack(spacing: 5) {
                    Text("离线体验")
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                }
                .font(.subheadline.weight(.medium))
                .frame(maxWidth: .infinity, minHeight: 48)
                .contentShape(Rectangle())
            }
            .padding(.top, 5)
            .accessibilityIdentifier("account.offline")
        }
        .foregroundStyle(LakeColor.pearl)
        .tint(LakeColor.gold)
        .animation(reduced ? nil : .spring(response: 0.4, dampingFraction: 0.88), value: newUser)
        .animation(reduced ? nil : .easeInOut(duration: 0.28), value: challenge != nil)
        .animation(reduced ? nil : .easeInOut(duration: 0.28), value: wantsInvitation)
        .onChange(of: focus) { typing = $0 != nil }
        .onDisappear { request?.cancel() }
    }

    private var tabs: some View {
        HStack(spacing: 26) {
            ForEach([false, true], id: \.self) { registration in
                Button {
                    if newUser != registration {
                        reset()
                        newUser = registration
                        byCode = false
                    }
                } label: {
                    VStack(spacing: 8) {
                        Text(registration ? "注册" : "登录")
                            .font(.song(27))
                            .foregroundStyle(LakeColor.pearl.opacity(newUser == registration ? 1 : 0.62))
                        ZStack {
                            if newUser == registration {
                                Capsule().fill(LakeColor.gold).matchedGeometryEffect(id: "mode", in: selector)
                            }
                        }.frame(width: 22, height: 2.5)
                    }
                    .fixedSize().frame(minHeight: 48).contentShape(Rectangle())
                }
                .accessibilityIdentifier(registration ? "account.register" : "account.signin")
                .accessibilityAddTraits(newUser == registration ? .isSelected : [])
            }
        }
    }

    @ViewBuilder private var alternative: some View {
        if !newUser {
            Button(byCode ? "密码登录" : "验证码登录") {
                reset()
                byCode.toggle()
            }.font(.subheadline).frame(minHeight: 44)
            .accessibilityIdentifier("account.method")
        }
    }

    private var fields: some View {
        VStack(spacing: 0) {
            row(.email, "envelope") {
                TextField("邮箱地址", text: $email, prompt: prompt("邮箱地址"))
                    .keyboardType(.emailAddress).textContentType(.username)
                    .focused($focus, equals: .email).submitLabel(codeLogin ? .done : .next)
                    .onSubmit { if !codeLogin { focus = .password } }
                    .disabled(challenge != nil)
                    .accessibilityIdentifier("account.email")
                if challenge != nil {
                    Button("更改") { reset(); focus = .email }.font(.subheadline).frame(minHeight: 44)
                }
            }
            if wantsInvitation && newUser && challenge == nil {
                row(.invitation, "ticket") {
                    TextField("邀请码", text: $invite, prompt: prompt("邀请码"))
                        .focused($focus, equals: .invitation)
                }
            }
            if challenge != nil {
                row(.code, "number") {
                    TextField("8 位验证码", text: $code, prompt: prompt("8 位验证码"))
                        .keyboardType(.numberPad).textContentType(.oneTimeCode)
                        .focused($focus, equals: .code)
                        .accessibilityIdentifier("account.code")
                }
            }
            if !codeLogin || (newUser && challenge != nil) {
                row(.password, "lock") {
                    SecureField("密码", text: $password, prompt: prompt(newUser ? "设置密码，12 至 128 个字符" : "密码"))
                        .textContentType(newUser ? .newPassword : .password)
                        .focused($focus, equals: .password)
                        .submitLabel(newUser ? .next : .go)
                        .onSubmit { if newUser { focus = .confirm } else { submit() } }
                        .accessibilityIdentifier("account.password")
                }
                if newUser {
                    row(.confirm, "lock.badge.checkmark") {
                        SecureField("确认密码", text: $confirm, prompt: prompt("再次输入密码"))
                            .textContentType(.newPassword).focused($focus, equals: .confirm)
                            .onSubmit { submit() }
                    }
                }
            }
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled()
        .disabled(busy)
    }

    private func prompt(_ label: String) -> Text {
        Text(label).foregroundColor(LakeColor.pearl.opacity(0.65))
    }

    private func row<Content: View>(_ field: Field, _ icon: String,
                                    @ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 0) {
            if field != .email { Divider().overlay(.white.opacity(0.16)).padding(.leading, 52) }
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .frame(width: 20)
                    .foregroundStyle(focus == field ? LakeColor.gold : LakeColor.pearl.opacity(0.78))
                content()
            }
            .padding(.horizontal, 18)
            .frame(minHeight: 56)
        }
    }

    private var consent: some View {
        HStack(spacing: 2) {
            Button { agreed.toggle() } label: {
                HStack(spacing: 8) {
                    Image(systemName: agreed ? "checkmark.circle.fill" : "circle").font(.body)
                        .foregroundStyle(agreed ? LakeColor.gold : LakeColor.pearl.opacity(0.75))
                    Text("已阅读并同意")
                }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("account.agree")
            .accessibilityValue(agreed ? "已同意" : "未同意")
            .disabled(busy)
            Button("用户协议") { legal("terms") }.frame(minHeight: 44).foregroundStyle(LakeColor.gold)
            Text("和")
            Button("隐私政策") { legal("privacy") }.frame(minHeight: 44).foregroundStyle(LakeColor.gold)
        }
        .font(.footnote)
        .foregroundStyle(LakeColor.pearl.opacity(0.85))
    }

    private var resend: some View {
        TimelineView(.periodic(from: Date(), by: 1)) { clock in
            let seconds = max(0, Int(ceil(resendAfter.timeIntervalSince(clock.date))))
            Button(seconds > 0 ? "\(seconds) 秒后可重发" : "重新获取验证码") { submit(resending: true) }
                .font(.subheadline).frame(minHeight: 44)
                .disabled(seconds > 0 || busy)
        }
    }

    private func legal(_ resource: String) {
        if let origin = flow.service { openURL(origin.appendingPathComponent(resource + ".html")) }
        else { flow.notice = flow.unavailableMessage }
    }

    private func reset() {
        focus = nil
        request?.cancel()
        busy = false
        flow.account.formReset()
        flow.notice = nil
        challenge = nil
        password = ""
        confirm = ""
        code = ""
        invite = ""
        wantsInvitation = false
    }

    private func submit() { submit(resending: false) }

    private func submit(resending: Bool) {
        guard !busy && !flow.preparing else { return }
        focus = nil
        flow.notice = nil
        guard flow.account.isConfigured else {
            flow.notice = flow.unavailableMessage
            request = Task { await flow.configure(retry: true) }
            return
        }
        guard agreed else { flow.notice = "请先阅读并同意用户协议和隐私政策。"; return }
        busy = true
        request = Task { @MainActor in
            defer { if !Task.isCancelled { busy = false } }
            do {
                let account = flow.account
                if codeLogin && (challenge == nil || resending) {
                    if newUser && account.registrationOpen == nil {
                        try await account.loadRegistrationPolicy()
                    }
                    if newUser && account.registrationOpen == false && invite.isEmpty {
                        wantsInvitation = true
                        flow.notice = "当前为邀请注册，请填写邀请码。"
                        return
                    }
                    let response = try await account.requestCode(email: email, inviteCode: newUser ? invite : "")
                    try Task.checkCancellation()
                    challenge = response
                    code = ""
                    resendAfter = Date().addingTimeInterval(Double(response.retryAfterSeconds))
                    focus = .code
                    return
                }
                if codeLogin {
                    if newUser && password != confirm { flow.notice = "两次密码不一致，请重新确认。"; return }
                    _ = try await account.verify(code: code, password: newUser ? password : nil)
                } else {
                    _ = try await account.login(email: email, password: password)
                }
                try Task.checkCancellation()
                flow.enter(offline: false)
            } catch NativeAccount.Failure.unconfirmed {
                if Task.isCancelled { return }
                reset()
                byCode = !newUser && byCode
                newUser = false
                flow.notice = NativeAccount.Failure.unconfirmed.localizedDescription
            } catch is CancellationError {
                return
            } catch {
                if !Task.isCancelled { flow.notice = error.localizedDescription }
            }
        }
    }
}
