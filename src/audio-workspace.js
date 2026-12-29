import { $, $$, esc, icon, read, refreshIcons, savePreference } from "./ui.js";
import { createPracticeRenderer } from "./notation.js";
import { createAudioListening } from "./audio-listening.js";
import { bindProofTools, proofTools } from "./audio-proof.js";
import { createAudioSourceCheck } from "./audio-source-check.js";
import { createScoreOutput } from "./score-output.js";
import { bindTapTempo } from "./tap-tempo.js";

const seconds = (value) => Number(value.toFixed(3));
const fileSize = (bytes) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const durationText = (duration) => {
  const rounded = Math.round(duration);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
};
const options = (values, selected) =>
  values
    .map(
      ([value, text]) =>
        `<option value="${value}" ${String(value) === String(selected) ? "selected" : ""}>${text}</option>`,
    )
    .join("");
const meters = ["4/4", "3/4", "2/4", "6/8"].map((value) => [value, value]);
const keys = [
  ["", "自动判断"],
  [0, "无升降号"],
  ...Array.from({ length: 7 }, (_, i) => [
    [i + 1, `${i + 1} 个升号`],
    [-i - 1, `${i + 1} 个降号`],
  ]).flat(),
];
const newDraft = () => ({
  notation: read("qinban-mode", "numbered") === "staff" ? "staff" : "numbered",
  mode: "piano",
  tempo: "",
  meter: "4/4",
  keySignature: "",
  grid: "1/16",
  overtones: "reduce",
  start: 0,
  status: "idle",
  error: "",
  file: null,
  info: null,
  result: null,
});
const playLabel = (source, playing) =>
  `${icon(playing ? "pause" : "play")}${playing ? "暂停" : "试听"}${source === "score" ? "乐谱" : "原声"}`;
const modes = (
  a,
) => `<div class="transcribe-switch" role="group" aria-label="谱式">
  ${[
    ["numbered", "简谱"],
    ["staff", "五线谱"],
  ]
    .map(
      ([value, label]) =>
        `<button type="button" data-audio-notation="${value}" aria-pressed="${a.notation === value}">${label}</button>`,
    )
    .join("")}</div>`;

function sourceView(a) {
  if (!a.file)
    return `<button type="button" id="choose-audio" class="transcribe-drop">
    <span class="transcribe-illustration">${icon("audio-lines")}</span>
    <strong>选择音频文件</strong><span>支持 WAV、MP3、M4A 等格式</span>
    <span>最长 10 分钟，文件不超过 100 MB</span>
  </button>`;
  const info = a.info;
  return `<div class="transcribe-file">
    ${icon("file-audio")}<div><strong>${esc(a.file.name)}</strong>
    <small>${info ? durationText(info.duration) + " · " : ""}${fileSize(a.file.size)}</small></div>
    <button type="button" id="choose-audio" class="button quiet">更换</button>
    <button type="button" class="icon-button" data-audio-clear aria-label="移除音频">${icon("x")}</button></div>
    ${
      !info
        ? ""
        : `<div class="transcribe-wave" aria-hidden="true">
      ${info.waveform.map((level) => `<i style="height:${Math.max(4, Math.round(100 * level))}%"></i>`).join("")}
      <span></span><b hidden></b></div>
      <div class="transcribe-interval">
        <label>起点（秒）<input data-clip="start" type="number" inputmode="decimal" min="0" max="${seconds(info.duration)}" step="any" required value="${esc(a.start)}"></label>
        <label>终点（秒）<input data-clip="end" type="number" inputmode="decimal" min="0" max="${seconds(info.duration)}" step="any" required value="${esc(a.end)}"></label>
        <button class="button secondary" type="button" data-listen="original">${playLabel("original", false)}</button>
      </div><p class="transcribe-hint" data-clip-hint aria-live="polite"></p>`
    }`;
}

function settingsView(a) {
  return `<div class="transcribe-settings">
    <div class="transcribe-option"><strong>提取方式</strong><div class="transcribe-switch" role="group" aria-label="提取方式">
      <button type="button" data-extract="piano" aria-pressed="${a.mode === "piano"}">双手钢琴</button>
      <button type="button" data-extract="melody" aria-pressed="${a.mode === "melody"}">单旋律</button></div></div>
    ${a.result ? "" : `<div class="transcribe-option"><strong>谱式</strong>${modes(a)}</div>`}
    <details class="transcribe-advanced" ${a.result || a.advanced ? "open" : ""}>
      <summary>节拍、调号与弱音</summary>
      <div>
        <div class="transcribe-speed">
          <label>速度（BPM）<input name="tempo" type="number" placeholder="${a.result?.analysis.tempoEstimated ? `估计 ${a.result.analysis.tempo}` : "自动判断"}" inputmode="numeric" min="20" max="240" step="1" value="${esc(a.tempo)}"></label>
          <button type="button" class="button secondary" data-tap-tempo aria-live="polite">跟拍测速</button>
          <button type="button" class="button secondary" data-auto-tempo aria-pressed="${a.tempo === ""}">自动</button>
        </div>
        <label>拍号<select name="meter">${options(meters, a.meter)}</select></label>
        <label>最短时值<select name="grid">${options(
          [
            ["1/8", "八分音符"],
            ["1/16", "十六分音符"],
          ],
          a.grid,
        )}</select></label>
        <label>调号<select name="keySignature">${options(keys, a.keySignature)}</select></label>
        <label>弱音处理<select name="overtones">${options(
          [
            ["reduce", "略去疑似误音"],
            ["all", "全部保留"],
          ],
          a.overtones,
        )}</select></label>
      </div>
    </details>
  </div>`;
}

function readout(a, guest) {
  const { score, analysis } = a.result;
  return `<div class="transcribe-result">
    <div class="transcribe-caption">
      <div><div class="transcribe-title"><h2 data-audio-title tabindex="-1">${esc(score.title)}</h2>
      ${a.saved ? "" : `<button type="button" class="icon-button" data-rename-audio aria-label="修改曲名" ${a.saving ? "disabled" : ""}>${icon("pencil")}</button>`}</div>
      <p><span data-audio-count>${analysis.noteCount}</span> 个音符 · ${analysis.meter} · ${analysis.tempo} BPM${analysis.tempoEstimated ? "（估计）" : ""}</p></div>
      ${modes(a)}
    </div>
    <div class="transcribe-tools">
      <button type="button" class="button primary" data-listen="score">${playLabel("score", false)}</button>
      <button type="button" class="button secondary" data-listen="recording">${playLabel("recording", false)}</button>
      <button type="button" class="button quiet" data-open-score>去练习${icon("arrow-right")}</button>
    </div>
    <div data-score-result class="transcribe-sheet" aria-label="转谱预览" tabindex="0"></div>
    <div class="transcribe-review">
    <div data-proof>${proofTools(a)}</div>
    <div class="transcribe-actions">
      ${guest ? "" : `<button type="button" class="button primary" data-audio-save ${a.saving || a.saved ? "disabled" : ""}>${icon(a.saved ? "check" : "library")}${a.saved ? "已保存到曲库" : a.saving ? "保存中…" : "保存到我的曲库"}</button>`}
      <button type="button" class="button secondary" data-audio-export>${icon("download")}导出乐谱</button>
    </div>
    <p class="transcribe-hint">${guest ? "可导出 PDF、MusicXML 或 MIDI。离开前请保存。" : "只保存曲谱和校对提示，原录音留在设备上。"}</p>
    <p class="transcribe-error" data-audio-message role="alert"></p>
    </div>
  </div>`;
}

export function createAudioWorkspace({
  state,
  player,
  render,
  toast,
  api,
  capabilities,
  remember,
  setScore,
  accountClient,
  modal,
  closeModal,
}) {
  let a = newDraft();
  const hasAudioDraft = () => !!a.file && !a.saved;
  const syncDraft = () =>
    document.documentElement.toggleAttribute(
      "data-qinban-draft",
      hasAudioDraft(),
    );
  let renderer, transcription, proofControls;
  const extra = capabilities.localServer ? createAudioSourceCheck(api) : null;
  const active = () => state.view === "audio" && $(".audio-page");
  const message = (text) => {
    const target = $("[data-audio-message]") || $("#transcription-error");
    if (target) target.textContent = text;
  };
  const listening = createAudioListening({
    onError: message,
    onBeat: (beat) => {
      a.position = beat;
      renderer?.setBeat(beat);
    },
    onChange: (current) => {
      if (!active()) return;
      $$("[data-listen]").forEach((button) => {
        const type = button.dataset.listen;
        const playing = type === current;
        if (button.getAttribute("aria-pressed") === String(playing)) return;
        button.setAttribute("aria-pressed", String(playing));
        button.innerHTML = playLabel(type, playing);
      });
      const excerpt = $("[data-proof-original]");
      if (excerpt) {
        excerpt.setAttribute("aria-pressed", String(current === "excerpt"));
        excerpt.textContent = current === "excerpt" ? "暂停原声" : "对照原声";
      }
      refreshIcons();
    },
    onPosition: (fraction, source) => {
      if (
        fraction != null &&
        a.result &&
        (source === "recording" || source === "excerpt")
      ) {
        const {
          startSeconds,
          tempo,
          onsetOffsetSeconds = 0,
        } = a.result.analysis;
        renderer?.setBeat(
          Math.max(
            0,
            ((fraction * a.info.duration - startSeconds - onsetOffsetSeconds) *
              tempo) /
              60,
          ),
        );
      }
      const marker = $(".transcribe-wave b");
      if (!marker) return;
      marker.hidden = fraction == null;
      if (!marker.hidden)
        marker.style.left = `${Math.min(100, fraction * 100)}%`;
    },
  });
  function isAudioFile(file) {
    return (
      !!file &&
      (/^(audio|video)\//.test(file.type) ||
        /\.(wav|mp3|m4a|aac|ogg|flac|webm|mp4|mov|m4v|mkv)$/i.test(file.name))
    );
  }
  function audioView() {
    const busy = ["reading", "working"].includes(a.status);
    const guest = accountClient && !accountClient.session;
    return `<section class="audio-page transcribe" aria-labelledby="transcribe-heading">
      <div class="transcribe-heading"><h1 id="transcribe-heading">音频转谱</h1>
      <span>${icon("shield-check")}原声仅在本机处理</span></div>
      <div class="transcribe-body">
      ${a.result && !busy ? readout(a, guest) : ""}
      <form id="transcribe-form" novalidate>
        ${a.result && !busy ? `<button class="transcribe-edit" type="button" aria-expanded="${!!a.edit}" aria-controls="transcribe-options">${icon("sliders-horizontal")}调整片段与节拍${icon("chevron-down")}</button>` : ""}
        <fieldset id="transcribe-options" ${busy || (a.result && !a.edit) ? "hidden" : ""} ${busy || a.saving ? "disabled" : ""}>
          <div class="transcribe-source">${sourceView(a)}</div>
          <div class="transcribe-preferences">
          ${settingsView(a)}
          ${!a.file ? '<p class="transcribe-hint">建议使用清晰的独奏录音。人声和复杂伴奏可能影响准确度。</p>' : ""}
          ${a.info && !busy ? `<button type="submit" class="button primary" id="start-transcription">${icon("audio-lines")}<span>${a.result ? "重新排谱" : "开始转谱"}</span></button>` : ""}
          </div>
        </fieldset>
        ${
          busy
            ? `<div class="transcribe-progress" role="status"><span data-step-message>${a.status === "reading" ? "正在读取录音…" : "正在准备转谱…"}</span>
          <progress max="1" aria-label="转谱进度"></progress>
          <button type="button" class="text-button" id="cancel-transcription">取消</button></div>`
            : ""
        }
        <div id="transcription-error" class="transcribe-error" role="alert">${esc(a.error)}</div>
      </form></div>
      ${extra?.view(a.file) || ""}
    </section>`;
  }
  function stopWork() {
    a.controller?.abort();
    a.controller = null;
    if (a.status === "reading") a = a.previous || newDraft();
    if (a.status === "working") a.status = "ready";
  }
  function leaveAudio(clear = false) {
    renderer?.destroy();
    renderer = null;
    proofControls = null;
    if (clear || state.view !== "audio") {
      stopWork();
      listening.release();
      extra?.cancel();
    } else listening.pause();
    if (clear) {
      extra?.reset();
      a = newDraft();
    }
    syncDraft();
  }
  function cancel() {
    stopWork();
    if (active()) render();
    toast("已取消。");
  }
  async function receiveAudio(file) {
    if (!isAudioFile(file)) return toast("请选择音频文件。", true);
    if (a.saving) return toast("请等乐谱保存完成后再更换录音。");
    if (
      a.result &&
      !a.saved &&
      !window.confirm("更换录音将清除尚未保存的转谱结果。继续更换吗？")
    )
      return;
    player.pause();
    stopWork();
    extra?.reset();
    listening.release();
    const previous = a;
    const draft = (a = {
      ...newDraft(),
      mode: a.mode,
      notation: a.notation,
      status: "reading",
      file,
      previous,
      controller: new AbortController(),
    });
    state.view = "audio";
    render();
    try {
      transcription ??= await import("./audio-transcription.js");
      if (a !== draft) return;
      const info = await transcription.analyzeAudio(file);
      if (a !== draft) return;
      draft.info = info;
      draft.end = Math.min(
        transcription.MAX_TRANSCRIPTION_SECONDS,
        seconds(info.duration),
      );
      draft.status = "ready";
      draft.controller = draft.previous = null;
    } catch (error) {
      if (a !== draft) return;
      a = previous;
      a.error =
        error.name === "TypeError"
          ? "读取录音失败，请检查网络后重试。"
          : error.message;
    }
    if (active()) render();
  }

  function range() {
    if (a.start === "" || a.end === "")
      throw new Error("请填写片段的起点和终点。");
    return transcription.resolveAudioSegment(a.info.duration, a.start, a.end);
  }
  function sameClip(segment) {
    const last = a.result?.analysis;
    return (
      last &&
      a.result.events?.length &&
      last.startSeconds === segment.start &&
      Math.abs(last.duration - segment.duration) < 0.001
    );
  }
  function markClip() {
    if (!a.info) return;
    const hint = $("[data-clip-hint]");
    const button = $("#start-transcription");
    try {
      const segment = range();
      hint.textContent = `已选 ${seconds(segment.duration)} 秒 · 拖动两端选段，每次最多 120 秒`;
      const indicator = $(".transcribe-wave span");
      indicator.style.left = `${(segment.start / a.info.duration) * 100}%`;
      indicator.style.right = `${100 - (segment.end / a.info.duration) * 100}%`;
      indicator.hidden = false;
      hint.classList.remove("is-invalid");
      if (button) {
        button.disabled = false;
        $("span", button).textContent = sameClip(segment)
          ? "重新排谱"
          : "开始转谱";
      }
      $$(".transcribe-wave i").forEach((bar, i) => {
        const scale = a.info.duration / a.info.waveform.length;
        bar.classList.toggle(
          "selected",
          (i + 1) * scale > segment.start && i * scale < segment.end,
        );
      });
    } catch (error) {
      hint.textContent = error.message;
      hint.classList.add("is-invalid");
      $(".transcribe-wave span").hidden = true;
      if (button) button.disabled = true;
    }
  }
  function bindWave() {
    const track = $(".transcribe-wave");
    if (!track) return;
    let drag;
    track.onpointerdown = (event) => {
      if (
        event.button !== 0 ||
        !event.isPrimary ||
        $("#transcribe-options").disabled
      )
        return;
      const box = track.getBoundingClientRect();
      const point = (event.clientX - box.left) / box.width;
      const duration = a.info.duration;
      const clipLength = Math.min(
        duration,
        transcription.MAX_TRANSCRIPTION_SECONDS,
      );
      const { start, end } = (() => {
        try {
          return range();
        } catch {
          return { start: 0, end: clipLength };
        }
      })();
      const from = start / duration,
        to = end / duration;
      const handle = Math.min(24 / box.width, (to - from) / 3);
      const type =
        point > from + handle &&
        point < to - handle &&
        end - start < duration - 0.001
          ? "move"
          : point < (from + to) / 2
            ? "start"
            : "end";
      drag = {
        box,
        type,
        start,
        end,
        anchor: event.clientX,
        duration,
        clipLength,
      };
      track.setPointerCapture(event.pointerId);
      listening.pause();
    };
    track.onpointermove = (event) => {
      if (!drag || !track.hasPointerCapture(event.pointerId)) return;
      const { box, type, duration, anchor, start, end, clipLength } = drag;
      const change = ((event.clientX - anchor) / box.width) * duration;
      const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
      const delta = clamp(change, -start, duration - end);
      a.start = seconds(
        type === "start"
          ? clamp(start + change, Math.max(0, end - clipLength), end - 0.25)
          : type === "move"
            ? start + delta
            : start,
      );
      a.end = seconds(
        type === "end"
          ? clamp(
              end + change,
              start + 0.25,
              Math.min(duration, start + clipLength),
            )
          : type === "move"
            ? end + delta
            : end,
      );
      for (const input of $$("[data-clip]"))
        input.value = a[input.dataset.clip];
      markClip();
    };
    track.onlostpointercapture = () => {
      drag = null;
    };
  }
  function step({ stage, message: status, progress }) {
    const label = $("[data-step-message]");
    if (!label) return;
    label.textContent =
      stage === "inference"
        ? `正在识别音符… ${Math.round(progress * 100)}%`
        : status;
    $("progress", label.parentElement).value = progress;
  }
  async function convert() {
    if (a.status !== "ready" || !a.info || a.saving) return;
    const draft = a;
    const controller = (a.controller = new AbortController());
    try {
      const segment = range();
      const tempo = Number(a.tempo);
      if (
        a.tempo !== "" &&
        (!Number.isInteger(tempo) || tempo < 20 || tempo > 240)
      )
        throw new Error("请填写 20 到 240 之间的整数速度，或留空自动判断。");
      if (
        a.review?.changed &&
        !a.saved &&
        !window.confirm("重新排谱会清除手动校对的音符。确定继续吗？")
      )
        return;
      const title =
        a.result?.score.title ||
        a.file.name
          .replace(/\.[^.]+$/, "")
          .trim()
          .slice(0, 80) ||
        "我的录音";
      const settings = {
        title,
        mode: a.mode,
        meter: a.meter,
        grid: a.grid,
        tempo,
        returnEvents: true,
        keySignature:
          a.keySignature === "" ? undefined : Number(a.keySignature),
        reduceOvertones: a.overtones === "reduce",
        startSeconds: segment.start,
        endSeconds: segment.end,
      };
      a.status = "working";
      a.error = "";
      render();
      const result = sameClip(segment)
        ? transcription.noteEventsToScore(a.result.events, {
            ...settings,
            duration: segment.duration,
            engine: a.result.analysis.engine,
          })
        : await transcription.transcribeAudio(a.file, {
            ...settings,
            signal: controller.signal,
            onProgress: (value) => {
              if (!controller.signal.aborted) step(value);
            },
          });
      if (a !== draft || controller.signal.aborted) return;
      a.result = result;
      a.review = null;
      a.position = 0;
      a.proofOpen = false;
      a.proofId = a.proofNotes = null;
      a.edit = a.saved = false;
      a.status = "ready";
      render();
      $("[data-audio-title]")?.focus({ preventScroll: true });
      $(".transcribe-heading")?.scrollIntoView?.({ block: "start" });
    } catch (error) {
      if (a !== draft || controller.signal.aborted) return;
      a.status = "ready";
      a.error = error.message || "未能完成转谱，请缩短片段后重试。";
      render();
    } finally {
      if (a.controller === controller) a.controller = null;
    }
  }
  function showScore() {
    const node = $("[data-score-result]");
    if (!node) return;
    const mode = a.notation;
    const renderScore = createPracticeRenderer(a.result.score);
    try {
      renderer?.destroy();
      renderer = renderScore(node, {
        mode,
        showFingering: false,
        overflow: "scroll",
        showHelp: false,
        autoScroll: true,
        onSelectNotes: a.proofOpen
          ? (ids) => proofControls?.select(ids)
          : undefined,
        onSeek: (beat) => listening.seek(a.result.score, beat),
      });
      if (a.position) renderer.setBeat(a.position);
    } catch {
      if (node.isConnected)
        node.textContent = "谱面加载失败，请切换谱式或到练习室查看。";
    }
  }
  async function save() {
    if (a.saving || a.saved || a.status !== "ready") return;
    const draft = a;
    a.saving = true;
    if (a.proofOpen) {
      a.proofOpen = false;
      listening.pause();
      void showScore();
    }
    proofControls?.refresh();
    const button = $("[data-audio-save]");
    button.disabled = true;
    button.textContent = "保存中…";
    message("");
    if ($("[data-rename-audio]")) $("[data-rename-audio]").disabled = true;
    $("#transcribe-options").disabled = true;
    try {
      await remember(a.result.score, undefined, undefined, {
        expectedRevision: 0,
        warnings: a.result.warnings,
      });
      draft.saved = true;
      syncDraft();
      if (draft === a) {
        savePreference("qinban-mode", a.notation);
        toast("乐谱已保存到我的曲库。");
      }
    } catch (error) {
      if (draft === a) {
        const reason = error.message || "暂时无法保存，请重试。";
        if (active()) message(reason);
        else toast(reason, true);
      }
    } finally {
      draft.saving = false;
      if (draft === a && active()) {
        proofControls?.refresh();
        const rename = $("[data-rename-audio]");
        if (rename) {
          if (a.saved) rename.remove();
          else rename.disabled = false;
        }
        const current = $("[data-audio-save]");
        if (current) {
          current.disabled = !!a.saved;
          current.textContent = a.saved ? "已保存到曲库" : "重试保存";
        }
        $("#transcribe-options").disabled = false;
      }
    }
  }
  function editTitle() {
    if (!a.result || a.saving || a.saved) return;
    const draft = a;
    listening.pause();
    modal(
      "修改曲名",
      `<form data-title-form>
      <input maxlength="80" type="text" aria-label="曲名" placeholder="请输入曲名" autocomplete="off" value="${esc(a.result.score.title)}">
      <p role="alert"></p><button type="submit" class="button primary">完成</button></form>`,
    );
    const form = $("[data-title-form]"),
      input = $("input", form);
    input.oninput = () => {
      $('[role="alert"]', form).textContent = "";
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (draft !== a || a.saving || a.saved) return;
      const title = input.value.trim();
      if (!title) {
        $('[role="alert"]', form).textContent = "请输入曲名。";
        input.focus();
        return;
      }
      a.result.score.title = title;
      $("[data-audio-title]").textContent = title;
      closeModal();
      $("[data-rename-audio]")?.focus({ preventScroll: true });
    };
    input.focus();
    input.select();
  }
  function bindAudio() {
    syncDraft();
    $("#choose-audio").onclick = () => $("#audio-input").click();
    $("[data-audio-clear]")?.addEventListener("click", () => {
      if (
        a.result &&
        !a.saved &&
        !window.confirm("移除录音将同时清除未保存的转谱结果。确定移除吗？")
      )
        return;
      leaveAudio(true);
      render();
      $("#choose-audio").focus();
    });
    extra?.bind(a.file);
    bindWave();
    $(".transcribe-advanced").ontoggle = (event) => {
      if (event.target.isConnected) a.advanced = event.target.open;
    };
    $(".transcribe-edit")?.addEventListener("click", (event) => {
      a.edit = !a.edit;
      event.currentTarget.setAttribute("aria-expanded", String(a.edit));
      $("#transcribe-options").hidden = !a.edit;
      if (a.edit) event.currentTarget.scrollIntoView?.({ block: "nearest" });
    });
    $$("[data-clip]").forEach((input) => {
      input.oninput = () => {
        listening.pause();
        a[input.dataset.clip] = input.value;
        markClip();
      };
    });
    bindTapTempo($(".transcribe-advanced"), a);
    $$(".transcribe-advanced select[name]").forEach((input) => {
      input.oninput = () => {
        a[input.name] = input.value;
      };
    });
    $$("[data-extract]").forEach((button) => {
      button.onclick = () => {
        a.mode = button.dataset.extract;
        $$("[data-extract]").forEach((option) =>
          option.setAttribute("aria-pressed", String(button === option)),
        );
      };
    });
    $$("[data-audio-notation]").forEach((button) => {
      button.onclick = () => {
        a.notation = button.dataset.audioNotation;
        savePreference("qinban-mode", a.notation);
        $$("[data-audio-notation]").forEach((option) =>
          option.setAttribute("aria-pressed", String(button === option)),
        );
        if (a.result) void showScore();
      };
    });
    $$("[data-listen]").forEach((button) => {
      button.onclick = () => {
        try {
          if (button.dataset.listen === "score")
            return void listening.play(a.result.score);
          const { startSeconds: start, duration } = a.result?.analysis || {};
          const segment =
            button.dataset.listen === "recording"
              ? { start, duration }
              : range();
          void listening.original(
            a.info.buffer,
            segment,
            button.dataset.listen,
          );
        } catch (error) {
          message(error.message);
        }
      };
    });
    $("#transcribe-form").onsubmit = (event) => {
      event.preventDefault();
      void convert();
    };
    $("#cancel-transcription")?.addEventListener("click", cancel);
    $("[data-audio-save]")?.addEventListener("click", () => void save());
    $("[data-rename-audio]")?.addEventListener("click", editTitle);
    $("[data-audio-export]")?.addEventListener("click", () => {
      listening.pause();
      createScoreOutput({
        state: {
          score: a.result.score,
          section: "piano",
          mode: a.notation,
          showFingering: false,
        },
        modal,
        closeModal,
        originalNotation: () => null,
        toast,
      }).openExport();
    });
    $("[data-open-score]")?.addEventListener("click", () => {
      setScore(a.result.score, a.result.warnings, null, {
        mode: a.notation,
        rememberActive: false,
      });
    });
    markClip();
    if (a.result && a.status === "ready") {
      proofControls = bindProofTools(a, {
        listen: listening,
        redraw: showScore,
        focusAt(beat, reveal) {
          listening.seek(a.result.score, beat);
          a.position = beat;
          renderer?.setBeat(beat, { reveal });
        },
      });
      void showScore();
    }
    if (a.error)
      $("#transcription-error")?.scrollIntoView?.({ block: "nearest" });
  }
  return {
    isAudioFile,
    audioView,
    receiveAudio,
    bindAudio,
    leaveAudio,
    hasAudioDraft,
  };
}
