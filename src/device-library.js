import { $, $$, esc, icon, refreshIcons } from "./ui.js";
import { createScorePreview } from "./score-preview.js";
import { sameTitleLabels } from "./score-shelf.js";
import { tonalityLabel } from "../lib/score-arrangement.mjs";

function coverPosition(id) {
  let code = 0;
  for (const letter of id) code = (code * 31 + letter.charCodeAt(0)) >>> 0;
  const tile = code % 9;
  return `${(tile % 3) * 50}% ${Math.floor(tile / 3) * 50}%`;
}

function sourceLabel(score) {
  const source = score.source;
  if (source?.kind === "audio-transcription") return "音频转谱 · 待校对";
  if (source?.kind === "full-score-agent-approved")
    return "已审核 · AI 逐谱校对";
  if (source?.kind === "full-score-model-reviewed")
    return "AI 全谱校对版 · 待人工确认";
  if (source?.reviewRequired || source?.kind === "full-score-ai-draft")
    return "数字谱 · 待校对";
  if (source?.kind === "full-pdf-reviewed") return "完整 PDF 钢琴谱";
  if (source?.kind === "pdf-transcription-checked")
    return "PDF 钢琴谱 · 已核对";
  return "";
}

export function deviceScoreCards(
  scores,
  { keyName, publish, busy, records = [] },
) {
  const modified = new Map(records.map((row) => [row.id, row.updatedAt]));
  const labels = sameTitleLabels(scores, (s) => modified.get(s.id));
  return scores
    .map((s) => {
      const id = esc(s.id),
        title = esc(s.title),
        source = sourceLabel(s),
        stamp = labels.get(s),
        song = stamp ? title + "，" + esc(stamp) : title;
      const composer = s.composer && s.composer !== "未知" ? s.composer : "";
      const key = Number.isInteger(s.keySignature)
        ? s.mode
          ? tonalityLabel(s)
          : keyName(s.keySignature) + " 调"
        : "";
      const details = [
        composer,
        key,
        s.timeSignature?.join("/"),
        s.tempo > 0 ? s.tempo + " BPM" : "",
      ]
        .filter(Boolean)
        .map(esc)
        .join(" · ");
      return `<article class="device-score" data-card="${id}" data-match="${esc([s.title, composer, source].join(" "))}">
      <div class="device-heading">
        <button type="button" class="device-open" data-open="${id}" aria-label="打开练习 ${song}">
          <span class="device-cover" aria-hidden="true" style="background-position:${coverPosition(s.id)}"></span>
          <span><strong>${title}</strong><small>${details}</small>${source || stamp ? `<small>${esc([source, stamp].filter(Boolean).join(" · "))}</small>` : ""}</span>
        </button>
        <button type="button" class="device-listen" data-library-listen="${id}" data-song="${song}" aria-label="试听${song}">${icon("play")}</button>
      </div>
      <div class="device-progress" hidden><progress max="1" value="0" aria-label="试听进度"></progress><output></output></div>
      <div class="device-manage">
        <button type="button" data-open="${id}" aria-label="打开练习 ${song}">打开练习</button>
        <button type="button" data-revisions="${id}" aria-label="修订历史 ${song}">修订历史</button>
        ${publish ? `<button type="button" data-cloud-upload="${id}" aria-label="公开发布 ${song}" ${busy ? "disabled" : ""}>公开发布</button>` : ""}
        <button type="button" data-delete="${id}" aria-label="删除本地乐谱 ${song}">${icon("trash-2")}</button>
      </div>
    </article>`;
    })
    .join("");
}

// Opening a score and listening to it are independent operations. A preview
// reads only the practice data, never the attached original or revision list.
export function createLibraryPreview({ client, state, cancelOpen, toast }) {
  let transport, progress;
  const stop = () => transport?.pause(true);
  function paint({ id, state: status, message }) {
    progress = null;
    for (const control of $$("[data-library-listen]")) {
      const current = control.dataset.libraryListen === id;
      const playing = current && status === "playing";
      const loading = current && status === "loading";
      const paused = current && status === "paused";
      const caption = playing
        ? "暂停"
        : loading
          ? "取消加载"
          : paused
            ? "继续试听"
            : "试听";
      control.innerHTML = icon(
        loading ? "loader-circle" : playing ? "pause" : "play",
        loading ? "spin" : "",
      );
      control.setAttribute("aria-label", caption + control.dataset.song);
      control.setAttribute("aria-pressed", String(playing));
      const row = control.closest("[data-card]");
      const bar = $(".device-progress", row);
      bar.hidden = !(playing || paused);
      if (!bar.hidden) progress = bar;
    }
    refreshIcons();
    if (message) toast(message, status === "error");
  }
  function frame(elapsed, total) {
    if (!progress || !(total > 0)) return;
    $("progress", progress).value = elapsed / total;
    const mmss = (t) =>
      Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
    const label = mmss(elapsed) + " / " + mmss(total);
    const output = $("output", progress);
    if (output.textContent !== label) output.textContent = label;
  }
  function bind() {
    for (const button of $$("[data-library-listen]")) {
      button.onclick = () => {
        cancelOpen();
        if (!transport) {
          transport = createScorePreview({
            isGuitar: () => state.section === "guitar",
            async read(id) {
              const cached = client.records.find((r) => r.id === id)?.score;
              return cached || (await client.loadPractice(id)).score;
            },
            change: paint,
            frame,
          });
          document.addEventListener("visibilitychange", () => {
            if (document.hidden) transport.pause();
          });
        }
        void transport.toggle(button.dataset.libraryListen);
      };
    }
  }
  return { bind, stop };
}
