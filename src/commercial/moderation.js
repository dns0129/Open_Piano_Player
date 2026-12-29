import { escapeHTML as esc } from "../html.js";
import { loadCatalogue } from "../public-scores.js";

const states = {
  pending: "待审核",
  reported: "收到举报",
  approved: "已通过",
  rejected: "未通过",
  muted: "禁言名单",
};
const reports = {
  spam: "推广",
  abuse: "辱骂或骚扰",
  privacy: "侵犯隐私",
  other: "其他",
};
const actions = {
  approve: ["通过", "允许这条评论公开显示。"],
  reject: ["不予展示", "其他用户将看不到这条评论，相关举报也将标记为已处理。"],
  dismiss: ["驳回举报", "保留评论并结束当前举报处理。"],
  mute: ["禁言", "这个账号在所有曲目的评论将被隐藏，也无法再发布新评论。"],
  unmute: ["解除禁言", "恢复发言权限，并重新显示已通过审核的评论。"],
};

export function mountModeration(node, client) {
  const epoch = client.epoch;
  let status = "pending",
    rows = [],
    cursor,
    request,
    revision = 0,
    busy = false;
  const valid = () => node.isConnected && client.epoch === epoch;
  let titles;
  const buttons = (row) => {
    if (row.mine) return "<p>自己的评论需由其他运营人员审核。</p>";
    const possible = [];
    if (row.id) {
      if (row.status !== "approved" && !row.muted) possible.push("approve");
      if (row.status !== "rejected") possible.push("reject");
      if (row.reports.length) possible.push("dismiss");
    }
    possible.push(row.muted ? "unmute" : "mute");
    return possible
      .map(
        (action) =>
          `<button type="button" data-moderate="${action}">${actions[action][0]}</button>`,
      )
      .join("");
  };
  node.innerHTML = `<details><summary>乐谱评论审核</summary>
    <div class="commerce-actions"><label>查看<select data-review-status>${Object.entries(
      states,
    )
      .map(([key, label]) => `<option value="${key}">${label}</option>`)
      .join("")}</select></label>
    <button type="button" data-review-reload>刷新列表</button></div>
    <p role="status"></p><div data-queue></div>
    <button type="button" data-review-more hidden>继续加载</button>
    </details>`;
  const $ = (selector) => node.querySelector(selector);
  const notice = $("[role=status]"),
    list = $("[data-queue]"),
    more = $("[data-review-more]");
  function renderList() {
    list.innerHTML = rows.length
      ? rows
          .map(
            (row, index) =>
              `<article class="commerce-feedback" data-review-row="${index}">
        <strong>${esc(row.authorName)}${row.muted ? " · 已禁言" : ""}</strong>
        ${
          row.id
            ? `<span class="commerce-muted"> · ${esc(new Date(row.createdAt).toLocaleString("zh-CN"))}</span>
          <p><a href="/practice.html?score=${encodeURIComponent(row.scoreId)}">${esc(titles?.get(row.scoreId) || row.scoreId)}</a> · ${states[row.status]}</p>
          <p class="review-body">${esc(row.text)}</p>
          ${row.reports.length ? `<p>收到举报　${row.reports.map((r) => `${reports[r.reason]} × ${Number(r.count)}`).join("、")}</p>` : ""}`
            : ""
        }
        <div class="commerce-actions">${buttons(row)}</div>
        <div data-review-confirm hidden></div>
      </article>`,
          )
          .join("")
      : "<p>当前列表为空。</p>";
    more.hidden = !cursor;
  }
  async function load(append = false, success = "") {
    const version = ++revision;
    notice.textContent = success || "正在读取评论…";
    request?.abort();
    const controller = (request = new AbortController());
    const timer = setTimeout(() => controller.abort(), 15000);
    more.disabled = true;
    if (!append) {
      rows = [];
      list.replaceChildren();
      more.hidden = true;
    }
    const query = new URLSearchParams({ status });
    if (append && cursor) query.set("cursor", cursor);
    try {
      const result = await client.json("/operator/score-comments?" + query, {
        expectedEpoch: epoch,
        signal: controller.signal,
      });
      if (!valid() || revision !== version) return;
      cursor = result.nextCursor;
      rows = append ? rows.concat(result.items) : result.items;
      renderList();
      notice.textContent = success;
      if (!titles && rows.some((r) => r.scoreId)) {
        const entries = await loadCatalogue(controller.signal).catch(() => []);
        if (!valid() || revision !== version) return;
        titles = new Map(entries.map((r) => [r.id, r.title]));
        for (const [index, row] of rows.entries()) {
          const link = $(`[data-review-row="${index}"] a`);
          if (link && titles.has(row.scoreId))
            link.textContent = titles.get(row.scoreId);
        }
      }
    } catch (error) {
      if (valid() && revision === version)
        notice.textContent =
          success +
          (controller.signal.aborted
            ? "加载超时，请刷新列表。"
            : error.message);
    } finally {
      clearTimeout(timer);
      if (revision === version) more.disabled = false;
    }
  }
  async function apply(row, action, key) {
    if (busy || !valid()) return;
    const author = ["mute", "unmute"].includes(action);
    const path = author
      ? "score-comment-authors/" + row.authorId
      : "score-comments/" + row.id;
    busy = true;
    const lock = (disabled) => {
      for (const field of node.querySelectorAll("select,button"))
        field.disabled = disabled;
    };
    lock(true);
    notice.textContent = "正在处理…";
    try {
      await client.json("/operator/" + path, {
        method: "PUT",
        key,
        expectedEpoch: epoch,
        signal: AbortSignal.timeout(15000),
        body: author
          ? { muted: action === "mute" }
          : action === "dismiss"
            ? { action, reportVersion: row.reportVersion }
            : { action },
      });
      if (valid()) await load(false, `已处理 · ${actions[action][0]}`);
    } catch (error) {
      if (valid() && error.code === "REPORTS_CHANGED")
        await load(false, "举报已更新，请核对最新记录后再处理。");
      else if (valid())
        notice.textContent =
          error.name === "TimeoutError"
            ? "连接超时，请刷新列表确认处理结果。"
            : error.message;
    } finally {
      busy = false;
      lock(false);
    }
  }
  $("details").ontoggle = () => {
    if ($("details").open && !busy) void load();
  };
  $("[data-review-status]").onchange = (event) => {
    status = event.target.value;
    void load();
  };
  more.onclick = () => void load(true);
  $("[data-review-reload]").onclick = () => void load();
  list.onclick = (event) => {
    const button = event.target.closest("[data-moderate]");
    if (!button || busy) return;
    const container = button.closest("[data-review-row]");
    const row = rows[Number(container.dataset.reviewRow)];
    const action = button.dataset.moderate;
    const panel = container.querySelector("[data-review-confirm]");
    for (const previous of list.querySelectorAll("[data-review-confirm]"))
      previous.hidden = true;
    panel.innerHTML = `<p>${actions[action][1]}</p><div class="commerce-actions">
      <button type="button" data-review-cancel>取消</button>
      <button type="button" class="primary" data-review-accept>确认${actions[action][0]}</button></div>`;
    panel.hidden = false;
    const key = crypto.randomUUID();
    panel.querySelector("[data-review-accept]").onclick = () =>
      void apply(row, action, key);
    const cancel = panel.querySelector("[data-review-cancel]");
    cancel.onclick = () => {
      panel.hidden = true;
      button.focus();
    };
    cancel.focus();
  };
}
