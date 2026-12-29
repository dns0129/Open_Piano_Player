import { midiName, scoreMeasureIndex } from "../lib/score.mjs";
import { createTranscriptionCorrections } from "../lib/transcription-corrections.mjs";
import { $, esc } from "./ui.js";

export function proofTools(a) {
  const analysis = a.result.analysis;
  const note = analysis.mode === "melody" ? "已提取单旋律" : "左右手按音区划分";
  const reduced = analysis.reducedOvertones + analysis.reducedPreAttacks;
  const hint = reduced ? `，已略去 ${reduced} 个疑似误音` : "";
  return `<div class="proof-helper"><p class="transcribe-hint">${a.proofOpen ? "点谱面选音，和弦可逐音校对。" : note + hint + "。请对照原声核对。"}</p>
      ${a.saved ? "" : `<button type="button" class="button ${a.proofOpen ? "primary" : "secondary"}" aria-expanded="${!!a.proofOpen}" aria-controls="proof-panel" data-proof-toggle ${a.saving ? "disabled" : ""}>${a.proofOpen ? "完成校对" : "校对音符"}</button>`}</div>
    <div id="proof-panel" ${a.proofOpen ? "" : "hidden"}></div>`;
}
export function bindProofTools(a, { listen, redraw, focusAt }) {
  const root = $("[data-proof]");
  if (!root || !a.result) return;
  const result = a.result;
  const review = (a.review ??= createTranscriptionCorrections(result));
  const current = () => review.byId(a.proofId);
  const selected = () =>
    result.score.notes.filter((n) => a.proofNotes?.includes(n.id));
  function choose(id, ids, reveal = false) {
    a.proofId = id;
    const note = current();
    a.proofNotes =
      ids ||
      result.score.notes.filter((n) => n.beat === note?.beat).map((n) => n.id);
    if (note) focusAt(note.beat, reveal);
    paint();
  }
  function nearest() {
    const notes = result.score.notes;
    return (
      notes.find((n) => n.beat + n.duration > (a.position || 0)) || notes.at(-1)
    );
  }
  function paint() {
    root.innerHTML = proofTools(a);
    const panel = $("#proof-panel", root);
    if (!a.proofOpen) return;
    const note = current();
    if (!note) return;
    const cue = review.weakCue(note.id);
    const navigation = cue
      ? `<button type="button" data-proof-weak
          ${cue.next === note.id ? "disabled" : ""}
          aria-label="${cue.current ? `第 ${cue.current} 个弱音，共 ${cue.count} 个${cue.count > 1 ? "，定位下一个" : ""}` : `定位弱音，共 ${cue.count} 个`}">
          ${cue.current ? `弱音 ${cue.current}/${cue.count}` : `定位弱音 · ${cue.count}`}${cue.next !== note.id ? ' <span aria-hidden="true">›</span>' : ""}
        </button>`
      : "";
    panel.innerHTML = `<div class="proof-row">
      <span>第 ${scoreMeasureIndex(result.score, note.beat) + 1} 小节</span>
      <button type="button" data-proof-original aria-pressed="false">对照原声</button>
      <button type="button" data-proof-action="undo" ${review.changed ? "" : "disabled"}>撤销</button></div>
      <div class="proof-pitches" role="group" aria-label="选中的音符">${selected()
        .map(
          (n) =>
            `<button type="button" data-proof-id="${esc(n.id)}" aria-pressed="${n.id === note.id}">${esc(midiName(n.midi, result.score.keySignature < 0))}</button>`,
        )
        .join("")}${navigation}</div>
      <div class="proof-steps">${[
        [-12, "降八度"],
        [-1, "降半音"],
        [1, "升半音"],
        [12, "升八度"],
        ["remove", "删除"],
      ]
        .map(
          ([delta, label]) =>
            `<button type="button" data-proof-action="${delta}">${label}</button>`,
        )
        .join("")}</div>
      <p role="alert"></p>`;
  }
  root.onclick = (event) => {
    const b = event.target.closest("button");
    if (!b || a.saving || a.saved || !root.isConnected) return;
    const data = b.dataset;
    if ("proofOriginal" in data) {
      void listen.original(
        a.info.buffer,
        review.recordingAt(a.proofId),
        "excerpt",
      );
      return;
    }
    listen.pause();
    if ("proofToggle" in data) {
      a.proofOpen = !a.proofOpen;
      if (a.proofOpen) choose(nearest().id);
      else paint();
      void redraw();
      $("[data-proof-toggle]", root)?.focus({ preventScroll: true });
      if (a.proofOpen)
        $("#proof-panel", root).scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (data.proofId) {
      choose(data.proofId, a.proofNotes);
      root
        .querySelector('[data-proof-id][aria-pressed="true"]')
        ?.focus({ preventScroll: true });
      return;
    }
    if ("proofWeak" in data) {
      const cue = review.weakCue(a.proofId);
      if (!cue) return;
      choose(cue.next, undefined, true);
      (
        root.querySelector("[data-proof-weak]:enabled") ??
        root.querySelector('[data-proof-id][aria-pressed="true"]')
      )?.focus({ preventScroll: true });
      return;
    }
    const action = data.proofAction;
    if (!action) return;
    try {
      let next;
      if (action === "undo") next = review.undo();
      else {
        review.correct(
          a.proofId,
          action === "remove" ? action : Number(action),
        );
        next = current()?.id || selected()[0]?.id || nearest().id;
      }
      choose(next);
      $("[data-audio-count]").textContent = String(result.analysis.noteCount);
      void redraw();
      root
        .querySelector(`[data-proof-action="${action}"]:enabled`)
        ?.focus({ preventScroll: true });
    } catch (error) {
      $('[role="alert"]', root).textContent = error.message;
    }
  };
  paint();
  return {
    refresh: paint,
    select(ids) {
      if (a.saving || a.saved || !a.proofOpen) return;
      listen.pause();
      choose(ids[0], ids);
    },
  };
}
