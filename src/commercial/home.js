import { createScoreShelf, practiceLink } from "../score-shelf.js";
import "../score-shelf.css";
import {
  esc,
  date,
  stateLabels,
  createPage,
  currentSignInHref,
} from "./shared.js";
import { signInHref } from "../accounts/sign-in.js";
import { mountDiscovery } from "../discovery.js";
import { showScoreDiscussion } from "../score-discussion.js";

const root = document.querySelector("#commercial-app");
const shelf = createScoreShelf();
let personal,
  home,
  query = "",
  version = 0,
  pending,
  searchTimer,
  loadingSession = true;
let records = [],
  nextCursor,
  policy,
  loading = false,
  listError = "",
  auxiliary = false,
  deferredPaint = false;
const { client } = createPage(() => {
  version++;
  pending?.abort();
  clearTimeout(searchTimer);
  shelf.reset();
  query = "";
  records = [];
  nextCursor = null;
  listError = "";
  loading = false;
  auxiliary = false;
  deferredPaint = false;
  loadingSession = false;
  home?.updateIdentity();
  render();
  home?.showPane();
  showAuxiliary();
});
const $ = (s) => personal.querySelector(s);
home = mountDiscovery(root, {
  client,
  signIn: currentSignInHref,
  privateArea: (el) => {
    personal = el;
  },
  privateRecord: (entryId) => records.find((r) => r.entryId === entryId),
  showComments: (item, trigger) =>
    showScoreDiscussion({ client, item, trigger }),
});
const support =
  () => `<section id="support" class="commerce-section commerce-card">
  <h2>帮助与反馈</h2>
  <p data-support-contact ${policy?.supportContact ? "" : "hidden"}>${policy?.supportContact ? "联系方式　" + esc(policy.supportContact) : ""}</p>
  <details><summary>如何核对音频转谱？</summary><p>先对照原音试听，再调整速度、拍号或每拍的节奏划分。录音里的踏板延音、混响和人声可能影响识别。</p></details>
  <details><summary>怎样保存和找回乐谱？</summary><p>在「账号与资料」中能下载备份、恢复历史版本或从回收站找回曲目。登录不会自动上传设备上的文件。</p></details>
  <details><summary>如何查看图片识谱进度？</summary><p>已提交的图片识谱任务会在服务器继续处理。在图片识谱页可查看结果或仅重试未完成的部分。对结果有疑问，可在这里提交反馈。</p></details>
  ${
    client.session
      ? `<form data-feedback>
  <label>问题类别<select name="category"><option value="recognition">识谱结果</option><option value="practice">练习体验</option><option value="account">账号与曲库</option><option value="other">其他</option></select></label>
  <label>问题描述<textarea name="message" maxlength="4000" required placeholder="请说明出现问题的步骤，不要填写密码或验证码"></textarea></label>
  <button type="submit" class="primary">提交反馈</button><div role="status"></div></form><div data-history></div>`
      : `<a class="commerce-button" href="${esc(signInHref("/#support"))}">登录后提交反馈</a>`
  }
</section>`;
function render() {
  if (!personal) return;
  personal.classList.add("commerce-shell", "private-area");
  if (loadingSession && !client.session) {
    personal.innerHTML = '<p role="status">正在确认登录状态…</p>';
    return;
  }
  personal.innerHTML = client.session
    ? `<header class="private-head">
    <div><h1>我的曲库</h1><p>${esc(client.session.user.email)}</p></div>
    <div class="commerce-actions"><a class="commerce-button primary" href="/account.html">导入与管理</a>
     <a class="commerce-button" href="/recognition.html">图片识谱</a>${client.session.user.role === "operator" ? '<a class="commerce-button" href="/operations.html">运营管理</a>' : ""}
    </div></header>
    ${shelf.frame("<div data-library></div>", `<label class="private-query"><input type="search" id="score-search" aria-label="搜索我的曲库" placeholder="搜索我的曲库" value="${esc(query)}" maxlength="100"></label>`)}
    <div data-recent-jobs></div>${support()}`
    : `<div class="commerce-card commerce-empty"><h1>我的曲库</h1><p>登录后就能在不同设备上打开保存的私人乐谱。</p><div class="commerce-actions"><a class="commerce-button primary" href="${esc(signInHref("/#library"))}">登录</a><a class="commerce-button" href="${esc(signInHref("/#library", { mode: "register" }))}">注册账号</a><a class="commerce-button" href="/">浏览公开乐谱</a></div></div>${support()}`;
  if (!client.session) return;
  paintLibrary();
  const search = $("#score-search");
  shelf.bind(
    personal,
    client.renameEntry,
    (result) => {
      Object.assign(
        records.find((r) => r.entryId === result.entryId) || {},
        result,
      );
      home.notice("曲名已保存");
      paintLibrary(true);
      if (query.trim()) void loadList();
    },
    {
      onEditing(editing) {
        search.disabled = editing;
        if (!editing && deferredPaint) {
          const id =
            document.activeElement?.closest("[data-entry]")?.dataset.entry;
          paintLibrary();
          if (id)
            Array.from(personal.querySelectorAll("[data-entry]"))
              .find((row) => row.dataset.entry === id)
              ?.querySelector("[data-rename]")
              ?.focus({ preventScroll: true });
        }
      },
    },
  );
  search.oninput = search.oncompositionend = (e) => {
    if (e.target.disabled || e.isComposing) return;
    query = e.target.value;
    version++;
    pending?.abort();
    records = [];
    nextCursor = null;
    listError = "";
    loading = true;
    paintLibrary();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void loadList(), 220);
  };
  const form = $("[data-feedback]");
  let stamp, key;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const jobId = new URL(location.href).searchParams.get("feedbackJob");
    if (jobId) data.jobId = jobId;
    const payload = JSON.stringify(data);
    if (payload !== stamp) {
      key = crypto.randomUUID();
      stamp = payload;
    }
    const submit = form.querySelector("button"),
      result = form.querySelector('[role="status"]');
    if (submit.disabled) return;
    submit.disabled = true;
    result.textContent = "正在提交…";
    try {
      await client.json("/feedback", { method: "POST", body: data, key });
      if (!form.isConnected) return;
      form.reset();
      stamp = null;
      result.textContent = "反馈已收到，可在这里查看处理结果。";
      void loadHistory();
    } catch (err) {
      result.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };
}
function paintLibrary(force = false) {
  const node = $("[data-library]");
  if (!node) return;
  if (!force && $(".shelf-edit")) {
    deferredPaint = true;
    return;
  }
  deferredPaint = false;
  node.setAttribute("aria-busy", String(loading));
  node.innerHTML =
    (records.length
      ? shelf.items(records, practiceLink, home.shelfOptions)
      : "") +
    (loading
      ? '<p role="status">正在加载乐谱…</p>'
      : listError
        ? `<p class="commerce-alert" role="alert">${esc(listError)} <button type="button" data-retry>重新加载</button></p>`
        : !records.length
          ? `<div class="commerce-empty">${query.trim() ? "没有找到匹配的乐谱。" : '曲库里还没有乐谱。<a href="/practice.html?view=audio">试试音频转谱</a>'}</div>`
          : nextCursor
            ? '<button type="button" data-more>继续加载</button>'
            : "");
  home.controls();
  node
    .querySelector("[data-more]")
    ?.addEventListener("click", () => void loadList(true));
  node
    .querySelector("[data-retry]")
    ?.addEventListener("click", () => void loadList(!!nextCursor));
}
async function loadList(append = false) {
  if (!client.session) return;
  const current = ++version;
  pending?.abort();
  const controller = (pending = new AbortController());
  const timer = setTimeout(() => controller.abort(), 15000);
  const params = new URLSearchParams({ limit: "30", order: "recent" });
  if (query.trim()) params.set("q", query.trim());
  if (append && nextCursor) params.set("cursor", nextCursor);
  loading = true;
  listError = "";
  paintLibrary();
  try {
    const result = await client.json("/library/entries?" + params, {
      signal: controller.signal,
    });
    if (current !== version) return;
    records = append ? [...records, ...result.records] : result.records;
    nextCursor = result.nextCursor;
  } catch (err) {
    if (current === version)
      listError = controller.signal.aborted
        ? "加载超时，请检查网络。"
        : err.message;
  } finally {
    clearTimeout(timer);
    if (current === version) {
      loading = false;
      paintLibrary();
    }
  }
}
async function loadHistory() {
  const history = $("[data-history]");
  if (!history) return;
  try {
    const { feedback } = await client.json("/feedback", {
      signal: AbortSignal.timeout(14000),
    });
    history.innerHTML = feedback
      .map(
        (f) =>
          `<article class="commerce-feedback"><span class="commerce-tag">${esc(stateLabels[f.state] || f.state)}</span><p>${esc(f.message)}</p>${f.reply ? `<blockquote>${esc(f.reply)}</blockquote>` : ""}<small>${date(f.createdAt)}</small></article>`,
      )
      .join("");
  } catch {
    history.innerHTML = "<p>反馈记录加载失败。</p><button>重试</button>";
    history.querySelector("button").onclick = loadHistory;
  }
}
async function loadJobs() {
  const target = $("[data-recent-jobs]");
  if (!target) return;
  try {
    const { jobs } = await client.json("/recognition/jobs?view=recent", {
      signal: AbortSignal.timeout(14000),
    });
    target.innerHTML = jobs.length
      ? `<section class="commerce-section commerce-card"><h2>最近的识谱任务</h2>${jobs
          .slice(0, 4)
          .map(
            (j) =>
              `<article class="commerce-task-row"><div><strong>${esc(j.title)}</strong><span class="commerce-muted">${esc(stateLabels[j.state] || j.state)} · ${j.progress.complete}/${j.progress.total} 行</span></div><a class="commerce-button" href="/recognition.html?job=${encodeURIComponent(j.jobId)}">查看任务</a></article>`,
          )
          .join("")}</section>`
      : "";
  } catch {
    target.innerHTML = "<p>识谱任务加载失败。<button>重试</button></p>";
    target.querySelector("button").onclick = loadJobs;
  }
}
function showAuxiliary() {
  if (personal.hidden || !client.session || auxiliary) return;
  auxiliary = true;
  void loadList();
  void loadHistory();
  void loadJobs();
}
async function load() {
  const before = client.epoch;
  try {
    await client.initialize({ signal: AbortSignal.timeout(12000) });
    if (before !== client.epoch) return;
    if (loadingSession) {
      loadingSession = false;
      render();
      home.updateIdentity();
      home.showPane();
    }
    if (
      client.session &&
      auxiliary &&
      !personal.hidden &&
      !$(".shelf-edit") &&
      !$("[data-library]")?.contains(document.activeElement) &&
      !loading
    )
      void loadList();
    showAuxiliary();
  } catch (error) {
    if (error.code === "IDENTITY_CHANGED") return;
    if (!client.session) {
      personal.innerHTML =
        '<p role="alert">暂时无法确认登录状态，公开乐谱仍可使用。</p><button>重试</button>';
      personal.querySelector("button").onclick = load;
    } else home.notice("私有曲库暂时无法刷新，请检查网络。");
  }
}
render();
void load();
void fetch("/api/v1/product", {
  credentials: "omit",
  cache: "no-store",
  signal: AbortSignal.timeout(12000),
})
  .then((r) => (r.ok ? r.json() : null))
  .then((info) => {
    if (!info) return;
    policy = info;
    root.querySelector("[data-discover-notice]").textContent =
      info.announcement || "";
    const contact = $("[data-support-contact]");
    if (contact && info.supportContact) {
      contact.hidden = false;
      contact.textContent = "联系方式　" + info.supportContact;
    }
  })
  .catch(() => {});
window.addEventListener("hashchange", showAuxiliary);
window.addEventListener("pageshow", (e) => {
  if (e.persisted) void load();
});
window.addEventListener("focus", () => {
  if (!loadingSession) void load();
});
