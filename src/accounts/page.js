import { createScoreShelf, practiceLink } from "../score-shelf.js";
import "../score-shelf.css";
import { authLayout, authForm } from "./auth-view.js";
import { navigation } from "../commercial/shared.js";
import { createAccountClient } from "./client.js";
import { accountSecurity, canDeleteAccount } from "./security-view.js";
import { attachNativePurchases } from "../ios/transaction-sync.js";
import {
  createSignInFlow,
  normalizeCode,
  normalizeInviteCode,
  formatInviteCode,
  safeNext,
  CODE_LENGTH,
} from "./sign-in.js";
import { readDigitalScore } from "./digital-import.js";
import { readScoreDocument } from "../../lib/score-document.ts";
import { escapeHTML as esc } from "../html.js";
import "./style.css";
import "./auth.css";
const shelf = createScoreShelf();
const root = document.querySelector("#account-app");
const account = createAccountClient(),
  state = {
    records: [],
    nextCursor: null,
    trash: false,
    busy: false,
    error: "",
    message: "",
    codeDraft: "",
    authMethod: "password",
    passwordDraft: "",
    passwordConfirmDraft: "",
    passwordVisible: false,
    remember: false,
    consent: false,
    emailDraft: null,
    inviteDraft: "",
    inviteCheck: null,
    product: null,
    invites: null,
    quota: null,
    newInvite: null,
    context: null,
    devices: [],
    reauthChallenge: null,
    reauthCodeDraft: "",
    deletionOpen: false,
    deletionMode: "immediate",
    deletionEmail: "",
    deletionAccepted: false,
    deviceCleanupPending: false,
    preview: null,
    localRecords: [],
    group: null,
    groups: [],
    pendingImages: [],
  };
attachNativePurchases(account);
let sessionStore = null;
try {
  sessionStore = window.sessionStorage;
} catch {}
const signIn = createSignInFlow({ account, storage: sessionStore });
// Where to return after signing in, e.g. account.html?next=/recognition.html
const params = new URLSearchParams(location.search),
  next = safeNext(params.get("next"));
// An invite link (account.html?invite=QB-…) opens registration with the code filled in.
if (params.get("invite")) state.inviteDraft = params.get("invite").slice(0, 20);
if (params.get("invite") || params.get("mode") === "register")
  signIn.setMode("register");
let resendTimer = null,
  inviteTimer = null;
const $ = (s) => root.querySelector(s),
  $$ = (s) => [...root.querySelectorAll(s)];
async function run(fn) {
  if (state.busy) return;
  state.busy = true;
  state.error = "";
  render();
  try {
    await fn();
  } catch (e) {
    state.error = e.message;
  } finally {
    state.busy = false;
    render();
  }
}
async function loadRecords(cursor) {
  const url =
    "/library/entries?limit=100&deleted=" +
    state.trash +
    (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  const page = await account.json(url);
  state.records = cursor ? [...state.records, ...page.records] : page.records;
  state.nextCursor = page.nextCursor || null;
}
async function load() {
  // Recovery sessions can only restore the account, not read private data.
  // A library request here would return 401 and erase the recovery session.
  if (account.session?.user.state !== "active") return;
  await loadRecords();
  state.devices = (await account.json("/sessions")).sessions;
  state.groups = (await account.json("/source-groups")).groups;
  // Invites and quota are optional services; the library stays usable without them.
  state.invites = await account.json("/invites").catch(() => null);
  state.quota = await account.json("/recognition/quota").catch(() => null);
}
const registration = () => state.product?.registration || { open: true };
function render() {
  const s = account.session;
  document.body.classList.toggle("is-signing-in", !s);
  if (!s) {
    root.innerHTML = authLayout({
      content:
        login() +
        (state.deviceCleanupPending
          ? '<section class="account-card" role="status"><p>服务器会话已失效，本机登录数据清理尚未完成。</p><button type="button" data-retry-device-cleanup>重试清理登录数据</button></section>'
          : ""),
      error: state.error,
      message: state.message,
      busy: state.busy,
    });
    bind();
    return;
  }
  root.innerHTML = `${navigation("account", s)}<main class="account-shell"><header class="account-heading"><a href="/">← 返回我的曲库</a><span>账号与原始资料</span></header>${state.context?.profile === "local-validation" ? '<div class="account-notice">商业版本机预览：账号和文件保存在独立数据库。验证码写入开发邮箱，未发送真实邮件。</div>' : ""}<div role="alert" class="account-error">${esc(state.error)}</div><div role="status" class="account-message">${esc(state.message)}</div>${!s ? login() : s.user.state === "deletion_pending" ? `<section class="account-card"><h1>恢复账号</h1><p>已验证 ${esc(s.user.email)}，可以在等待期内恢复账号。</p><button data-recover>恢复账号</button></section>` : dashboard(s)}<div class="account-busy" role="status">${state.busy ? "正在处理，请稍候…" : ""}</div></main>`;
  bind();
}
function resendLabel(seconds) {
  return seconds > 0 ? `${seconds} 秒后可重新发送` : "重新发送验证码";
}
function inviteStatus() {
  const check = state.inviteCheck;
  if (!check) return "";
  if (check.pending)
    return '<span class="invite-pending">正在核对邀请码…</span>';
  return check.valid
    ? `<span class="invite-ok">邀请码有效${check.bonusTasks ? `，注册后获赠 ${check.bonusTasks} 个识谱任务` : ""}</span>`
    : '<span class="invite-bad">邀请码无效、已过期或已用完</span>';
}
// One card for both: the email gets a code, and the first verified sign-in creates the account.
function login() {
  return authForm({
    flow: signIn.state,
    state,
    next,
    open: registration().open,
    inviteStatus: inviteStatus(),
    resendLabel,
  });
}
// After a successful sign-in, go back to the page that asked for it.
async function afterSignIn({ session, isNewAccount, invite }) {
  state.codeDraft = "";
  state.passwordDraft = "";
  state.passwordConfirmDraft = "";
  state.inviteDraft = "";
  state.inviteCheck = null;
  state.deviceCleanupPending = false;
  if (next && session.user.state !== "deletion_pending") {
    state.message = "已登录，正在返回…";
    location.replace(next);
    return;
  }
  await load();
  state.message =
    session.user.state === "deletion_pending"
      ? "邮箱已验证，可以恢复账号。"
      : isNewAccount
        ? `注册完成，欢迎来到琴伴。${invite?.bonusTasks ? `已获赠 ${invite.bonusTasks} 个识谱任务。` : ""}曲谱默认私有保存，可以从「上传识谱」开始。`
        : "欢迎回来，已登录。";
}
// Re-check the invite code shortly after typing stops; the status updates in place.
function scheduleInviteCheck(value) {
  clearTimeout(inviteTimer);
  const raw = normalizeInviteCode(value);
  const show = () => {
    const target = $("[data-invite-status]");
    if (target) target.innerHTML = inviteStatus();
  };
  if (!raw) {
    state.inviteCheck = null;
    return show();
  }
  if (
    state.inviteCheck?.code === formatInviteCode(raw) &&
    !state.inviteCheck.pending
  )
    return show();
  state.inviteCheck = { pending: true, code: formatInviteCode(raw) };
  show();
  inviteTimer = setTimeout(async () => {
    try {
      const result = await signIn.checkInvite(raw);
      if (normalizeInviteCode(state.inviteDraft) === raw)
        state.inviteCheck = result;
    } catch (error) {
      state.inviteCheck = null;
      state.error = error.message;
    }
    show();
  }, 400);
}
function bindSignIn() {
  clearInterval(resendTimer);
  const emailInput = $("input[name=email]"),
    inviteInput = $("[data-login] input[name=invite]"),
    codeInput = $("[data-verify] input[name=code]");
  if (!state.busy)
    (codeInput || (emailInput?.value ? null : emailInput))?.focus();
  $$("[data-auth-mode]").forEach((tab) =>
    tab.addEventListener("click", () => {
      if (state.busy) return;
      signIn.setMode(tab.dataset.authMode);
      state.passwordDraft = "";
      state.passwordConfirmDraft = "";
      state.passwordVisible = false;
      state.error = "";
      state.message = "";
      render();
    }),
  );
  $$("[data-auth-method]").forEach((tab) => {
    tab.addEventListener("click", () => {
      if (state.busy) return;
      state.authMethod = tab.dataset.authMethod;
      state.error = "";
      state.passwordDraft = "";
      state.passwordVisible = false;
      render();
    });
    tab.addEventListener("keydown", (event) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const target =
          event.key === "Home"
            ? "password"
            : event.key === "End"
              ? "code"
              : state.authMethod === "password"
                ? "code"
                : "password";
        $(`[data-auth-method="${target}"]`).click();
        $(`[data-auth-method="${target}"]`).focus();
      }
    });
  });
  $$("input[name=password], input[name=confirmPassword]").forEach((input) =>
    input.addEventListener("input", () => {
      state[
        input.name === "password" ? "passwordDraft" : "passwordConfirmDraft"
      ] = input.value;
      $("input[name=confirmPassword]")?.setCustomValidity("");
    }),
  );
  $("[data-toggle-password]")?.addEventListener("click", () => {
    state.passwordVisible = !state.passwordVisible;
    $$("input[name=password], input[name=confirmPassword]").forEach((input) => {
      input.type = state.passwordVisible ? "text" : "password";
    });
    const toggle = $("[data-toggle-password]");
    toggle.setAttribute("aria-pressed", String(state.passwordVisible));
    toggle.setAttribute(
      "aria-label",
      state.passwordVisible ? "隐藏密码" : "显示密码",
    );
  });
  $("input[name=remember]")?.addEventListener("change", (e) => {
    state.remember = e.target.checked;
  });
  $("input[name=consent]")?.addEventListener("change", (e) => {
    state.consent = e.target.checked;
  });
  $("[data-password-login]")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = new FormData(e.target);
    run(async () => {
      await account.loginContext();
      const result = await account.passwordLogin({
        email: form.get("email"),
        password: form.get("password"),
        remember: form.get("remember") === "on",
      });
      await afterSignIn(result);
    });
  });
  const info = {
    help: [
      "帮助中心",
      "已有账号但没有密码？点击“忘记密码”，用账号邮箱验证后即可设置。邮箱验证码为 8 位，10 分钟内有效；未收到时请检查垃圾邮件，倒计时结束后可重新发送。仍可随时选择“验证码登录”。",
    ],
    terms: [
      "用户协议",
      "琴伴提供乐谱收藏、识别与练习功能。请使用本人邮箱注册，妥善保管密码及验证码，并仅上传有权使用的资料。AI 识别结果需要对照原谱核对。订阅价格与积分消耗以订阅页面显示为准。",
    ],
    privacy: [
      "隐私政策",
      "账号邮箱用于登录验证和找回密码；密码以加盐哈希保存。你的私有曲谱、原始文件和识别任务按账号隔离。选择云端识谱时，相关谱面会发送到服务配置的识别服务。你可在账号页面导出资料、管理设备或申请注销。本设备曲库不会因登录自动上传。",
    ],
  };
  $$("[data-auth-info]").forEach((button) =>
    button.addEventListener("click", () => {
      const [title, content] = info[button.dataset.authInfo];
      $("#auth-dialog-title").textContent = title;
      const body = $("[data-auth-info-body]");
      body.textContent = content;
      if (["privacy", "terms"].includes(button.dataset.authInfo)) {
        const link = document.createElement("a"),
          paragraph = document.createElement("p");
        link.href = "/" + button.dataset.authInfo + ".html";
        link.textContent = "查看完整" + title;
        paragraph.append(link);
        body.append(paragraph);
      }
      $(".auth-dialog").showModal();
    }),
  );
  emailInput?.addEventListener("input", () => {
    state.emailDraft = emailInput.value;
  });
  if (inviteInput) {
    inviteInput.addEventListener("input", () => {
      state.inviteDraft = inviteInput.value;
      scheduleInviteCheck(inviteInput.value);
    });
    if (state.inviteDraft && !state.inviteCheck)
      scheduleInviteCheck(state.inviteDraft);
  }
  $("[data-login]")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = new FormData(e.target),
      register = signIn.state.mode === "register";
    run(async () => {
      if (
        register &&
        state.inviteCheck &&
        !state.inviteCheck.valid &&
        !state.inviteCheck.pending
      )
        throw new Error("邀请码无效、已过期或已用完；可以清空后直接注册。");
      await signIn.requestCode(form.get("email"), {
        mode: register
          ? "register"
          : signIn.state.mode === "reset"
            ? "reset"
            : "login",
        inviteCode: register ? form.get("invite") || "" : "",
      });
      state.emailDraft = null;
      state.codeDraft = "";
      state.message =
        signIn.state.mode === "reset"
          ? "如果该邮箱已注册，重置验证码将发送至邮箱。"
          : "验证码已发送，通常一分钟内送达。";
    });
  });
  if (codeInput) {
    codeInput.focus();
    codeInput.setSelectionRange(codeInput.value.length, codeInput.value.length);
    codeInput.addEventListener("input", () => {
      const digits = normalizeCode(codeInput.value);
      codeInput.value = digits;
      state.codeDraft = digits;
      // Submit as soon as the full code is typed or pasted.
      if (
        digits.length === CODE_LENGTH &&
        !state.busy &&
        signIn.state.mode === "login"
      )
        $("[data-verify]").requestSubmit();
    });
    $("[data-verify]").addEventListener("submit", (e) => {
      e.preventDefault();
      run(async () => {
        const needsPassword = ["register", "reset"].includes(signIn.state.mode);
        if (needsPassword && state.passwordDraft !== state.passwordConfirmDraft)
          throw new Error("两次输入的密码不一致，请重新确认。");
        const result = await signIn.verify(
          codeInput.value,
          needsPassword ? { password: state.passwordDraft } : {},
        );
        if (result) await afterSignIn(result);
      });
    });
    const resend = $("[data-resend]");
    // Count down in place; re-rendering every second would reset the code field.
    resendTimer = setInterval(() => {
      const seconds = signIn.state.secondsUntilResend;
      resend.textContent = resendLabel(seconds);
      resend.disabled = state.busy || seconds > 0;
      if (!seconds) clearInterval(resendTimer);
    }, 1000);
    resend.addEventListener("click", () =>
      run(async () => {
        await signIn.resend();
        state.codeDraft = "";
        state.message = "新的验证码已发送，旧验证码随即失效。";
      }),
    );
    $("[data-change-email]").addEventListener("click", () => {
      signIn.changeEmail();
      state.codeDraft = "";
      state.message = "";
      state.error = "";
      render();
    });
  }
}
const inviteLink = (code) =>
  `${location.origin}/account.html?invite=${encodeURIComponent(code)}`;
function inviteState(code) {
  if (code.uses > 0) return "好友已注册";
  if (code.disabled) return "已撤销";
  if (code.expiresAt && new Date(code.expiresAt) <= new Date()) return "已过期";
  return "未使用";
}
// Invite friends, redeem a code once, and see bonus recognition tasks.
function inviteCard() {
  const inv = state.invites;
  if (!inv) return "";
  const quota = state.quota
    ? `<p class="account-hint">识谱任务：本月剩余 ${state.quota.monthlyRemaining ?? state.quota.remaining} 个${state.quota.credits ? ` · 赠送剩余 ${state.quota.credits} 个` : ""}</p>`
    : "";
  const created = inv.codes.filter((c) => !c.disabled || c.uses > 0).length,
    canCreate = inv.limit > 0 && created < inv.limit;
  const reveal = state.newInvite
    ? `<div class="invite-reveal"><p>新的邀请码（完整码只显示这一次）</p><code class="invite-code">${esc(state.newInvite)}</code><div class="invite-actions"><button type="button" data-copy="${esc(state.newInvite)}">复制邀请码</button><button type="button" data-copy="${esc(inviteLink(state.newInvite))}">复制邀请链接</button></div></div>`
    : "";
  const list = inv.codes.length
    ? `<ul class="invite-list">${inv.codes.map((c) => `<li><code>QB-•••••-•${esc(c.hint)}</code><span class="invite-state">${inviteState(c)}</span><small>${c.expiresAt ? "有效期至 " + esc(new Date(c.expiresAt).toLocaleDateString()) : ""}</small>${inviteState(c) === "未使用" ? `<button type="button" data-invite-revoke="${c.id}">撤销</button>` : ""}</li>`).join("")}</ul>`
    : "";
  const redeem = inv.redemption
    ? `<p class="account-hint">已使用邀请码${inv.redemption.bonusTasks ? `，获赠 ${inv.redemption.bonusTasks} 个识谱任务` : ""}。</p>`
    : '<form data-invite-redeem class="invite-redeem"><label>有邀请码？<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="QB-XXXXX-XXXXX" required></label><button type="submit">兑换</button></form>';
  return `<section class="account-card invite-card"><div class="account-row"><div><h2>邀请好友</h2><p>${inv.limit ? `好友用你的邀请码注册，可获赠 ${inv.bonusTasks} 个识谱任务。每个账号可生成 ${inv.limit} 个，已生成 ${created} 个。` : "好友邀请暂未开放。"}</p></div>${inv.limit ? `<button type="button" data-invite-create ${canCreate ? "" : "disabled"}>生成邀请码</button>` : ""}</div>${reveal}${list}${redeem}${quota}</section>`;
}
function bindInvites() {
  $("[data-invite-create]")?.addEventListener("click", () =>
    run(async () => {
      const created = await account.json("/invites", {
        method: "POST",
        body: {},
      });
      state.newInvite = created.code;
      await load();
      state.message = "邀请码已生成，复制后发给好友即可。";
    }),
  );
  $$("[data-invite-revoke]").forEach((b) =>
    b.addEventListener("click", () =>
      run(async () => {
        await account.json("/invites/" + b.dataset.inviteRevoke, {
          method: "DELETE",
          body: {},
        });
        await load();
        state.message = "邀请码已撤销。";
      }),
    ),
  );
  $$("[data-copy]").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(b.dataset.copy);
        state.message = "已复制。";
      } catch {
        state.message = "无法自动复制，请手动选中复制：" + b.dataset.copy;
      }
      render();
    }),
  );
  $("[data-invite-redeem]")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = new FormData(e.target).get("code");
    run(async () => {
      const raw = normalizeInviteCode(code);
      if (!raw) throw new Error("邀请码格式不正确，应类似 QB-7KX2M-P9QRT。");
      const result = await account.json("/invites/redeem", {
        method: "POST",
        body: { code: formatInviteCode(raw) },
      });
      await load();
      state.message = result.bonusTasks
        ? `兑换成功，获赠 ${result.bonusTasks} 个识谱任务。`
        : "兑换成功。";
    });
  });
}
function dashboard(s) {
  return `<section class="account-card"><div class="account-row"><div><h1>我的私有曲库</h1><p>${esc(s.user.email)} · ${state.records.length} 首${state.trash ? "已回收" : ""}曲目</p></div><button data-logout>退出账号</button></div><div class="account-actions"><label class="account-file">导入数字乐谱<input data-digital type="file" accept=".json,.mid,.midi,.xml,.musicxml,.mxl" hidden></label><label class="account-file">保存原始图片<input data-images type="file" accept="image/png,image/jpeg,image/webp" multiple hidden></label><label class="account-file">保存原始 PDF<input data-pdf type="file" accept="application/pdf,.pdf" hidden></label><button data-export>下载完整备份</button><label class="account-file">恢复备份<input data-backup type="file" accept=".json" hidden></label><button data-local>选择导入本机曲库</button><button data-trash>${state.trash ? "返回曲库" : "回收站"}</button></div>${state.group ? `<p class="account-notice">原始资料已私有保存：${state.group.pages.length} 页，来源组 ${esc(state.group.sourceGroupId)}。本页面不调用识谱模型。</p>` : ""}${!state.records.length ? '<p class="account-empty">暂无曲目。</p>' : state.trash ? `<div class="account-list">${state.records.map((r) => `<article class="account-record"><div><strong>${esc(r.title)}</strong><small>修订 ${r.revision} · ${esc(new Date(r.updatedAt).toLocaleString())}</small></div><button data-restore="${esc(r.entryId)}">恢复</button></article>`).join("")}</div>` : shelf.markup(state.records, (r, name) => `${practiceLink(r, name)}<button data-history="${esc(r.entryId)}" aria-label="历史 ${esc(name)}">历史</button><button data-delete="${esc(r.entryId)}" aria-label="移到回收站 ${esc(name)}">移到回收站</button>`)}${state.nextCursor ? "<button data-more-records>加载更多曲目</button>" : ""}</section>${inviteCard()}${state.pendingImages.length ? imageOrder() : ""}${sourceGroups()}${state.preview ? preview() : ""}${state.localRecords.length ? localSelection() : ""}${accountSecurity({ session: s, state, nativeSubscriptions: !!window.QinbanNative?.manageSubscriptions })}`;
}
function imageOrder() {
  return `<section class="account-card"><h2>核对原图页序</h2><p>原文件保持不变。请按谱面顺序调整后保存。</p>${state.pendingImages.map((f, i) => `<div class="account-row"><span>第 ${i + 1} 页 · ${esc(f.name)} · ${(f.size / 1048576).toFixed(2)} MiB</span><div><button data-image-move="-1" data-index="${i}" ${i === 0 ? "disabled" : ""}>上移</button><button data-image-move="1" data-index="${i}" ${i === state.pendingImages.length - 1 ? "disabled" : ""}>下移</button></div></div>`).join("")}<button data-save-images>按此页序保存到账号</button><button data-cancel-images>取消</button></section>`;
}
function sourceGroups() {
  if (!account.session || !state.groups.length) return "";
  return `<section class="account-card"><h2>已保存的原始资料</h2><p>这些原始资料保存在账号中，尚未附加数字谱时也可重新下载。</p>${state.groups.map((g) => `<article class="account-record"><div><strong>${esc(g.kind)} · ${g.pages.length} 页</strong><small>${esc(g.sourceGroupId)}</small></div><div>${g.kind === "pdf" ? `<button data-source-download="${g.pages[0].originalResourceId}">下载原始 PDF</button>` : g.pages.map((p) => `<button data-source-download="${p.originalResourceId}">下载第 ${p.ordinal} 页</button>`).join("")}<button data-source-delete="${g.sourceGroupId}">删除未使用资料</button></div></article>`).join("")}</section>`;
}
function preview() {
  return `<section class="account-card"><h2>确认导入到 ${esc(state.preview.targetEmail)}</h2><p>本机原数据保留；冲突默认另存副本。</p>${state.preview.items.map((i) => `<div class="account-row"><span>${esc(i.documentId)} · ${esc(i.state)}</span><select data-decision="${esc(i.documentId)}"><option value="copy">导入或另存副本</option><option value="skip">跳过</option>${i.state === "conflict" ? '<option value="replace">覆盖预览中的当前版本</option>' : ""}</select></div>`).join("")}<button data-commit>确认导入所选内容</button><button data-cancel-preview>取消</button></section>`;
}
function localSelection() {
  return `<section class="account-card"><h2>选择本机曲库内容</h2><p>只上传勾选的曲目及其原图和历史，目标账号 ${esc(account.session.user.email)}。</p>${state.localRecords.map((r) => `<label class="account-row"><span>${esc(r.title)} · 修订 ${r.revision}</span><input type="checkbox" data-local-id="${esc(r.id)}"></label>`).join("")}<button data-local-import>上传选中内容并预览</button><button data-local-cancel>取消</button></section>`;
}
function bind() {
  shelf.bind(root, account.renameEntry, (result) => {
    Object.assign(
      state.records.find((r) => r.entryId === result.entryId) || {},
      result,
    );
    state.message = "曲名已保存。";
    render();
  });
  bindSignIn();
  bindInvites();
  $("[data-retry-device-cleanup]")?.addEventListener("click", () =>
    run(async () => {
      const cleanup = await account.clearDeviceSession();
      state.deviceCleanupPending = !cleanup.deviceCleared;
      state.message = cleanup.warning || "本机登录数据已清理。";
      state.context = await account.loginContext();
    }),
  );
  $("[data-recover]")?.addEventListener("click", () =>
    run(async () => {
      await account.json("/account/recover", { method: "POST", body: {} });
      await account.initialize();
      if (next) {
        location.replace(next);
        return;
      }
      await load();
      state.message = "账号已恢复。";
    }),
  );
  $("[data-logout]")?.addEventListener("click", () =>
    run(async () => {
      const cleanup = await account.logout();
      state.deviceCleanupPending = !cleanup.deviceCleared;
      state.records = [];
      state.nextCursor = null;
      state.preview = null;
      state.localRecords = [];
      state.context = await account.loginContext();
      state.message = "已退出当前账号。" + cleanup.warning;
    }),
  );
  $("[data-more-records]")?.addEventListener("click", () =>
    run(() => loadRecords(state.nextCursor)),
  );
  $("[data-trash]")?.addEventListener("click", () =>
    run(async () => {
      state.trash = !state.trash;
      state.records = [];
      state.nextCursor = null;
      await load();
    }),
  );
  $("[data-digital]")?.addEventListener("change", (e) => {
    const f = e.target.files[0];
    const expectedEpoch = account.epoch;
    if (f)
      run(async () => {
        const parsed = await readDigitalScore(f, account, expectedEpoch),
          r = await account.upload(f, { purpose: "digital", expectedEpoch });
        await account.json("/library/entries", {
          expectedEpoch,
          method: "POST",
          body: {
            expectedRevision: 0,
            document: readScoreDocument(parsed.score || parsed),
            sourceNotation: null,
            sourceGroupIds: [],
            assets: [
              {
                resourceId: r.resourceId,
                assetId: "original-file",
                role: "original",
              },
            ],
            warnings: parsed.warnings || [],
          },
        });
        await load();
        state.message = "已保存到账号，可打开练习。";
      });
  });
  $("[data-pdf]")?.addEventListener("change", (e) => {
    const file = e.target.files[0];
    const expectedEpoch = account.epoch;
    if (file)
      run(async () => {
        const r = await account.upload(file, { expectedEpoch });
        state.group = await account.json("/source-groups", {
          expectedEpoch,
          method: "POST",
          body: {
            kind: "pdf",
            pages: Array.from({ length: r.pages }, (_, i) => ({
              ordinal: i + 1,
              originalResourceId: r.resourceId,
              scope: "full_page",
            })),
          },
        });
        await load();
        state.message = "原始 PDF 已私有保存，未发起识谱。";
      });
  });
  $("[data-images]")?.addEventListener("change", (e) => {
    const files = [...e.target.files];
    if (files.length > 6) {
      state.error = "每组最多 6 张图片。";
      render();
      return;
    }
    state.pendingImages = files;
    render();
  });
  $("[data-save-images]")?.addEventListener("click", () =>
    run(async () => {
      const expectedEpoch = account.epoch;
      const pages = [];
      for (const f of state.pendingImages) {
        const r = await account.upload(f, { expectedEpoch });
        pages.push({
          ordinal: pages.length + 1,
          originalResourceId: r.resourceId,
          scope: "unknown",
        });
      }
      state.group = await account.json("/source-groups", {
        expectedEpoch,
        method: "POST",
        body: { kind: "images", pages },
      });
      state.pendingImages = [];
      await load();
      state.message = "原图已保存到账号；未发起识谱。";
    }),
  );
  $("[data-cancel-images]")?.addEventListener("click", () => {
    state.pendingImages = [];
    render();
  });
  $$("[data-image-move]").forEach(
    (b) =>
      (b.onclick = () => {
        const index = Number(b.dataset.index),
          next = index + Number(b.dataset.imageMove);
        if (next >= 0 && next < state.pendingImages.length)
          [state.pendingImages[index], state.pendingImages[next]] = [
            state.pendingImages[next],
            state.pendingImages[index],
          ];
        render();
      }),
  );
  $$("[data-source-download]").forEach(
    (b) =>
      (b.onclick = () => run(() => account.download(b.dataset.sourceDownload))),
  );
  $$("[data-source-delete]").forEach(
    (b) =>
      (b.onclick = () =>
        run(async () => {
          await account.json("/source-groups/" + b.dataset.sourceDelete, {
            method: "DELETE",
            body: {},
          });
          await load();
          state.message = "已删除未关联曲谱的原始资料组。";
        })),
  );
  $("[data-backup]")?.addEventListener("change", (e) => {
    const f = e.target.files[0];
    const expectedEpoch = account.epoch;
    if (f)
      run(async () => {
        const r = await account.upload(f, { purpose: "backup", expectedEpoch });
        state.preview = await account.json("/library/imports/preview", {
          expectedEpoch,
          method: "POST",
          body: { uploadId: r.uploadId },
        });
        state.message = "请核对目标账号和导入内容。";
      });
  });
  $("[data-commit]")?.addEventListener("click", () => {
    const decisions = $$("[data-decision]").map((s) => ({
      documentId: s.dataset.decision,
      decision: s.value,
      expectedRevision: state.preview.items.find(
        (i) => i.documentId === s.dataset.decision,
      ).expectedRevision,
    }));
    run(async () => {
      const r = await account.json(
        "/library/imports/" + state.preview.importId + "/commit",
        {
          method: "POST",
          body: { previewDigest: state.preview.previewDigest, decisions },
        },
      );
      state.message = "导入结果：" + r.items.map((i) => i.state).join("、");
      state.preview = null;
      state.localRecords = [];
      await load();
    });
  });
  $("[data-cancel-preview]")?.addEventListener("click", () => {
    state.preview = null;
    render();
  });
  $("[data-export]")?.addEventListener("click", () =>
    run(async () => {
      const r = await account.json("/library/exports", {
        method: "POST",
        body: { includeHistory: true },
      });
      if (r.state !== "ready") throw Error("备份尚未就绪，请稍后重试。");
      await account.download(r.resourceId, "琴伴私有曲库备份.json");
      state.message = "完整备份已生成。";
    }),
  );
  $("[data-local]")?.addEventListener("click", () =>
    run(async () => {
      state.localRecords = (await account.json("/device-library")).records;
      if (!state.localRecords.length)
        state.message = "本机曲库暂无可导入记录。";
    }),
  );
  $("[data-local-cancel]")?.addEventListener("click", () => {
    state.localRecords = [];
    render();
  });
  $("[data-local-import]")?.addEventListener("click", () => {
    const expectedEpoch = account.epoch;
    const ids = $$("[data-local-id]:checked").map((x) => x.dataset.localId);
    run(async () => {
      if (!ids.length) throw Error("请选择要上传的曲目。");
      const b = await account.json("/device-library/export", {
          expectedEpoch,
          method: "POST",
          body: { ids },
        }),
        r = await account.upload(
          new File([JSON.stringify(b)], "device-library.json", {
            type: "application/json",
          }),
          { purpose: "backup", expectedEpoch },
        );
      state.preview = await account.json("/library/imports/preview", {
        expectedEpoch,
        method: "POST",
        body: { uploadId: r.uploadId },
      });
    });
  });
  $$("[data-delete]").forEach(
    (b) =>
      (b.onclick = () =>
        run(async () => {
          const r = state.records.find((r) => r.entryId === b.dataset.delete);
          await account.json(
            "/library/entries/" + r.entryId + "?expectedRevision=" + r.revision,
            { method: "DELETE", body: {} },
          );
          await load();
          state.message = "已移到回收站，保留 30 天。";
        })),
  );
  $$("[data-restore]").forEach(
    (b) =>
      (b.onclick = () =>
        run(async () => {
          const r = state.records.find((r) => r.entryId === b.dataset.restore);
          await account.json("/library/entries/" + r.entryId + "/restore", {
            method: "POST",
            body: { expectedRevision: r.revision },
          });
          await load();
          state.message = "已恢复为新修订。";
        })),
  );
  $$("[data-history]").forEach(
    (b) =>
      (b.onclick = () =>
        run(async () => {
          const r = state.records.find((r) => r.entryId === b.dataset.history),
            h = await account.json(
              "/library/entries/" + r.entryId + "/revisions",
            );
          const choice = window.prompt(
            "已有修订：" +
              h.revisions.map((r) => r.revision).join("、") +
              "。输入要恢复的编号，取消则只查看。",
          );
          if (choice) {
            await account.json("/library/entries/" + r.entryId + "/restore", {
              method: "POST",
              body: {
                expectedRevision: r.revision,
                targetRevision: Number(choice),
              },
            });
            await load();
            state.message = "历史已恢复为新修订。";
          }
        })),
  );
  $$("[data-revoke]").forEach(
    (b) =>
      (b.onclick = () =>
        run(async () => {
          const own = b.dataset.revoke === account.session.sessionId;
          await account.json("/sessions/" + b.dataset.revoke, {
            method: "DELETE",
            body: {},
          });
          if (own) {
            const cleanup = await account.clearDeviceSession();
            state.deviceCleanupPending = !cleanup.deviceCleared;
            state.records = [];
            state.nextCursor = null;
            state.context = await account.loginContext();
            state.message = "已退出当前设备。" + cleanup.warning;
          } else await load();
        })),
  );
  $("[data-reauth-send]")?.addEventListener("click", () => {
    run(async () => {
      state.reauthChallenge = await account.code({
        email: account.session.user.email,
        purpose: "reauth",
      });
      state.reauthCodeDraft = "";
      state.message = "再次验证的验证码已投递。";
    });
  });
  $("[data-reauth] input[name=code]")?.addEventListener("input", (e) => {
    state.reauthCodeDraft = normalizeCode(e.target.value);
    e.target.value = state.reauthCodeDraft;
  });
  $("[data-reauth]")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!state.reauthChallenge) return;
    const code = normalizeCode($("[data-reauth] input").value);
    run(async () => {
      if (code.length !== CODE_LENGTH)
        throw new Error("请输入邮件中的 8 位验证码。");
      await account.verify({
        challengeId: state.reauthChallenge.challengeId,
        code,
      });
      state.reauthChallenge = null;
      state.reauthCodeDraft = "";
      await load();
      state.message = "再次验证完成。";
    });
  });
  $("[data-logout-all]")?.addEventListener("click", () =>
    run(async () => {
      await account.json("/auth/logout-all", { method: "POST", body: {} });
      const cleanup = await account.clearDeviceSession();
      state.deviceCleanupPending = !cleanup.deviceCleared;
      state.records = [];
      state.nextCursor = null;
      state.context = await account.loginContext();
      state.message = "所有设备均已退出。" + cleanup.warning;
    }),
  );
  $("[data-delete-account]")?.addEventListener("click", () => {
    state.deletionOpen = true;
    render();
    $("#account-deletion")?.scrollIntoView({ behavior: "smooth" });
    $("[name=confirmationEmail]")?.focus();
  });
  $("[data-cancel-deletion]")?.addEventListener("click", () => {
    state.deletionOpen = false;
    state.deletionEmail = "";
    state.deletionAccepted = false;
    render();
    $("[data-delete-account]")?.focus();
  });
  $$("[name=deletionMode]").forEach((input) =>
    input.addEventListener("change", () => {
      state.deletionMode = input.value;
      render();
    }),
  );
  const updateDeleteButton = () => {
    const button = $("[data-delete-account-form] button[type=submit]");
    if (button) button.disabled = !canDeleteAccount(account.session, state);
  };
  $("[name=confirmationEmail]")?.addEventListener("input", (e) => {
    state.deletionEmail = e.target.value;
    updateDeleteButton();
  });
  $("[name=deletionAccepted]")?.addEventListener("change", (e) => {
    state.deletionAccepted = e.target.checked;
    updateDeleteButton();
  });
  $("[data-manage-apple-subscriptions]")?.addEventListener("click", () =>
    run(() => window.QinbanNative.manageSubscriptions()),
  );
  $("[data-delete-account-form]")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!canDeleteAccount(account.session, state)) return;
    const mode = state.deletionMode,
      confirmationEmail = state.deletionEmail;
    run(async () => {
      const result = await account.json("/account", {
        method: "DELETE",
        body: { mode, confirmationEmail },
      });
      const cleanup = await account.clearDeviceSession();
      state.deviceCleanupPending = !cleanup.deviceCleared;
      state.context = await account.loginContext();
      state.message =
        (result.state === "deleting"
          ? "永久删除已开始，所有设备已退出。账号和私有资料正在清理，无法恢复。"
          : `已申请删除，所有设备已退出。${new Date(result.recoverUntil).toLocaleDateString()}前可用原邮箱恢复；期满永久删除。`) +
        cleanup.warning;
    });
  });
}
account.subscribe(() => {
  shelf.reset();
  state.invites = null;
  state.quota = null;
  state.newInvite = null;
  state.records = [];
  state.nextCursor = null;
  state.devices = [];
  state.preview = null;
  state.localRecords = [];
  state.group = null;
  state.groups = [];
  state.pendingImages = [];
  state.reauthChallenge = null;
  state.reauthCodeDraft = "";
  state.deletionOpen = false;
  state.deletionMode = "immediate";
  state.deletionEmail = "";
  state.deletionAccepted = false;
  state.passwordDraft = "";
  state.passwordConfirmDraft = "";
  state.passwordVisible = false;
  render();
});
run(async () => {
  state.context = await account.loginContext();
  // Registration policy (open or invite-only); the form works without it.
  state.product = await account.json("/product").catch(() => null);
  await account.initialize();
  // Already signed in (for example in another tab): go straight on.
  if (
    next &&
    account.session &&
    account.session.user.state !== "deletion_pending"
  ) {
    location.replace(next);
    return;
  }
  await load();
});
// Returning to the window refreshes the data of a signed-in account. On the sign-in
// card it only checks quietly whether another tab signed in, so typed input stays.
window.addEventListener("focus", () => {
  if (state.busy) return;
  void account
    .initialize()
    .then(() => (account.session && !$(".shelf-edit") ? run(load) : undefined))
    .catch(() => {});
});
window.addEventListener("pagehide", () => account.clearLocal());
window.addEventListener("pageshow", (event) => {
  if (event.persisted && !state.busy)
    void run(async () => {
      await account.initialize();
      await load();
    });
});
