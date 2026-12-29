import { esc, icon, refreshIcons } from "./ui.js";
import { signInHref } from "./accounts/sign-in.js";
import { isPublicScoreId } from "../lib/discovery-catalog.mjs";
import "./score-discussion.css";

const labels = {
  pending: "待审核，仅自己可见",
  rejected: "未通过审核，仅自己可见",
  approved: "已公开",
};
const date = (v) =>
  new Date(v).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
// Keep unsent text only while this page and this identity are active.
const draftsByClient = new WeakMap();
function sessionDrafts(client) {
  if (!draftsByClient.has(client)) {
    const drafts = new Map();
    draftsByClient.set(client, drafts);
    client.subscribe(() => drafts.clear());
    window.addEventListener("pagehide", () => drafts.clear());
  }
  return draftsByClient.get(client);
}

export function showScoreDiscussion({ client, item, trigger }) {
  if (
    !client ||
    !isPublicScoreId(item?.id) ||
    document.querySelector(".discussion-sheet")
  )
    return;
  const signed = !!client.session,
    epoch = client.epoch;
  const dialog = document.createElement("dialog");
  dialog.className = "discussion-sheet";
  dialog.setAttribute("aria-label", item.title + "的评论");
  const next = `/practice.html?score=${encodeURIComponent(item.id)}&comments=1`;
  dialog.innerHTML = `<header><div><h2 tabindex="-1">乐谱评论</h2><p>${esc(item.title)}</p></div>
      ${signed ? '<button type="button" data-block-list>已屏蔽</button>' : ""}
      <button type="button" data-close aria-label="关闭评论">${icon("x")}</button></header>
      <div class="discussion-scroll" tabindex="0" aria-label="评论列表"><div data-items></div></div>
      <div class="discussion-hint" role="status"></div><div class="discussion-confirm" hidden></div>
      ${
        signed
          ? `<form><label><textarea required rows="2" maxlength="500" aria-label="写评论" placeholder="分享练习方法，或说说哪一小节比较难"></textarea></label>
        <div><small>审核通过后公开，请勿留下联系方式。</small><button class="primary" type="submit">发布</button></div></form>`
          : `<footer><a href="${esc(signInHref(next))}">登录后发表评论 ${icon("chevron-right")}</a></footer>`
      }
      <a class="discussion-support" href="/#support">联系与反馈</a>`;
  document.body.append(dialog);
  const viewport = window.visualViewport;
  const fitViewport = () => {
    if (!viewport) return;
    dialog.classList.toggle("short-viewport", viewport.height < 520);
    dialog.style.setProperty("--discussion-top", viewport.offsetTop + "px");
    dialog.style.setProperty("--discussion-height", viewport.height + "px");
    dialog.style.setProperty(
      "--discussion-lift",
      Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) +
        "px",
    );
  };
  fitViewport();
  viewport?.addEventListener("resize", fitViewport);
  viewport?.addEventListener("scroll", fitViewport);
  const $ = (s) => dialog.querySelector(s);
  const form = $("form"),
    hint = $(".discussion-hint"),
    confirm = $(".discussion-confirm");
  const drafts = signed ? sessionDrafts(client) : null;
  if (form) {
    const input = $("textarea");
    input.value = drafts.get(item.id)?.text || "";
    input.oninput = () => {
      if (client.epoch !== epoch) return;
      if (!input.value.trim()) drafts.delete(item.id);
      else drafts.set(item.id, { text: input.value });
    };
  }
  let version = 0,
    busy = false,
    rows = [],
    blocks = false,
    cursor,
    muted = false,
    approval,
    readController,
    stamp,
    key;
  const unsubscribe = client.subscribe(() => dialog.close());
  const leave = () => dialog.close();
  window.addEventListener("pagehide", leave, { once: true });
  dialog.addEventListener(
    "close",
    () => {
      version++;
      readController?.abort();
      viewport?.removeEventListener("resize", fitViewport);
      viewport?.removeEventListener("scroll", fitViewport);
      unsubscribe();
      window.removeEventListener("pagehide", leave);
      dialog.remove();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  const valid = () => dialog.open && client.epoch === epoch;
  function updateTab() {
    if (form) form.hidden = blocks || muted;
    if (signed)
      $("[data-block-list]").textContent = blocks ? "返回评论" : "已屏蔽";
  }
  function paint() {
    updateTab();
    const content = rows
      .map((r, i) => {
        if (blocks)
          return `<article><div class="discussion-author"><strong>${esc(r.authorName)}</strong><button type="button" data-action="unblock" data-index="${i}">解除屏蔽</button></div></article>`;
        return `<article><div class="discussion-author"><strong>${esc(r.mine ? "我" : r.authorName)}</strong><time>${date(r.createdAt)}</time></div>
        <p>${esc(r.text)}</p>
        <div class="discussion-tools">
          ${
            r.mine
              ? `<small>${esc(labels[r.status])}</small><button type="button" data-action="delete" data-index="${i}">删除</button>`
              : signed
                ? `<button type="button" data-action="report" data-index="${i}" ${r.reported ? "disabled" : ""}>${r.reported ? "已举报" : "举报"}</button><button type="button" data-action="block" data-index="${i}">屏蔽作者</button>`
                : `<a href="${esc(signInHref(next))}">登录后举报或屏蔽</a>`
          }
        </div></article>`;
      })
      .join("");
    $("[data-items]").innerHTML =
      (content ||
        `<div class="discussion-empty">${icon(blocks ? "ban" : "message-circle")}<p>${blocks ? "还没有屏蔽任何人" : "这份乐谱还没有公开评论"}</p></div>`) +
      (cursor ? '<button type="button" data-next>查看更多评论</button>' : "") +
      (!blocks && muted
        ? "<p>当前账号已被禁言。如有疑问，请联系运营人员。</p>"
        : "");
    refreshIcons();
  }
  async function load(more = false, notice = "") {
    const current = ++version;
    updateTab();
    confirm.hidden = true;
    approval = null;
    readController?.abort();
    const ctrl = (readController = new AbortController());
    const timeout = setTimeout(() => ctrl.abort(), 12000);
    hint.textContent = notice;
    const container = $("[data-items]");
    container.setAttribute("aria-busy", "true");
    if (!more) container.innerHTML = '<p role="status">正在加载…</p>';
    try {
      const path = blocks
        ? "/score-comment-blocks"
        : `/score-comments?scoreId=${encodeURIComponent(item.id)}${more && cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`;
      const data = await client.json(path, {
        signal: ctrl.signal,
        expectedEpoch: epoch,
      });
      if (!valid() || current !== version) return;
      rows = more ? [...rows, ...data.items] : data.items;
      cursor = data.nextCursor;
      if (!blocks) muted = data.muted;
      paint();
      if (!more) $(".discussion-scroll").scrollTop = 0;
    } catch {
      if (!valid() || current !== version) return;
      if (!more) container.innerHTML = "";
      hint.textContent =
        (notice ? notice + " " : "") + "暂时无法读取，请检查网络。";
      const retry = document.createElement("button");
      retry.textContent = "重新加载";
      retry.onclick = () => void load(more);
      hint.append(retry);
    } finally {
      clearTimeout(timeout);
      if (current === version) container.removeAttribute("aria-busy");
    }
  }
  async function send(path, method, body, message, submitted = false) {
    if (busy || !valid()) return;
    const value = JSON.stringify([path, method, body]);
    if (submitted) {
      const draft = drafts.get(item.id);
      const text = $("textarea").value;
      key = (draft?.text === text && draft.key) || crypto.randomUUID();
      drafts.set(item.id, { text, key });
      stamp = value;
    } else if (stamp !== value) {
      key = crypto.randomUUID();
      stamp = value;
    }
    busy = true;
    if (form) {
      form.querySelector("button").disabled = true;
      form.querySelector("textarea").readOnly = true;
    }
    confirm.hidden = true;
    hint.textContent = "正在提交…";
    try {
      await client.json(path, {
        method,
        body,
        key,
        expectedEpoch: epoch,
        signal: AbortSignal.timeout(15000),
      });
      if (submitted && drafts.get(item.id)?.key === key) drafts.delete(item.id);
      if (!valid()) return;
      if (submitted) form.reset();
      stamp = null;
      await load(false, message);
    } catch (error) {
      if (valid())
        hint.textContent =
          error.name === "TimeoutError"
            ? "连接超时，请重试。"
            : error.message || "提交失败，请重试。";
    } finally {
      busy = false;
      if (form) {
        form.querySelector("button").disabled = false;
        form.querySelector("textarea").readOnly = false;
      }
    }
  }
  if (form)
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = $("textarea").value.trim();
      if (!text) {
        hint.textContent = "请输入评论内容。";
        $("textarea").focus();
        return;
      }
      void send(
        "/score-comments",
        "POST",
        { scoreId: item.id, text },
        "已提交，审核通过后会公开显示。",
        true,
      );
    };
  dialog.addEventListener("click", (e) => {
    const button = e.target.closest("button,a");
    if (!button) return;
    const d = button.dataset;
    if ("close" in d || button.matches(".discussion-support")) {
      dialog.close();
      return;
    }
    if (busy) return;
    if ("blockList" in d) {
      blocks = !blocks;
      confirm.hidden = true;
      void load();
    }
    if ("next" in d) void load(true);
    if ("cancel" in d) {
      confirm.hidden = true;
      approval?.button.focus();
      return;
    }
    if ("confirm" in d && approval) {
      const { row, action } = approval;
      const comment = `/score-comments/${row.id}`;
      const block = `/score-comment-blocks/${row.authorId}`;
      if (action === "report")
        void send(
          comment + "/report",
          "POST",
          { reason: $("[name=reason]").value },
          "已举报，运营人员会核查这条评论。",
        );
      if (action === "delete")
        void send(comment, "DELETE", undefined, "评论已删除。");
      if (action === "block") void send(block, "PUT", {}, "已屏蔽该作者。");
      if (action === "unblock")
        void send(block, "DELETE", undefined, "已解除屏蔽。");
      return;
    }
    if (d.action) {
      const row = rows[Number(d.index)];
      if (!row) return;
      approval = { row, action: d.action, button };
      const copy = {
        delete: "删除这条评论后将无法恢复。",
        block: "屏蔽后，在所有乐谱中隐藏这位琴友的评论。",
        unblock: "重新显示这位琴友的公开评论？",
        report: "请选择举报原因。",
      };
      confirm.innerHTML = `<p>${copy[d.action]}</p>${d.action === "report" ? '<select name="reason" aria-label="举报原因"><option value="spam">垃圾信息或推广</option><option value="abuse">辱骂或骚扰</option><option value="privacy">泄露个人信息</option><option value="other">其他不当内容</option></select>' : ""}<div><button data-cancel>取消</button><button data-confirm class="primary">${d.action === "report" ? "提交举报" : "确认" + button.textContent}</button></div>`;
      confirm.hidden = false;
      confirm.querySelector("select,button").focus();
    }
  });
  dialog.addEventListener("keydown", (e) => e.stopPropagation());
  refreshIcons();
  dialog.showModal();
  $("h2").focus();
  void load();
}
