import { scrollBehavior } from "./ui.js";
import {
  createDisplayRepresentation,
  createPerformanceTimeline,
} from "../lib/score-representations.ts";
import { suggestPianoFingering } from "../lib/piano-fingering.mjs";
import { loadMusicFonts } from "./notation-fonts.js";
import {
  beatsPerMeasure,
  KEY_NAMES,
  midiName,
  scoreMeasureBounds,
  scoreMeasureIndex,
  scoreKeySignature,
} from "../lib/score.mjs";
import {
  spellMidi,
  numberedPitch,
  numberedColumns,
  numberedDuration,
  planSystems,
  spaceSystem,
} from "../lib/notation-layout.mjs";
import { tonalityLabel } from "../lib/score-arrangement.mjs";
import {
  tieChains,
  effectLabels,
  ornamentAccidental,
} from "../lib/note-effects.mjs";

const NS = "http://www.w3.org/2000/svg";
// Score size presets. 1 keeps VexFlow's 10 px staff space, close to printed size.
export const NOTATION_ZOOM_STEPS = [0.7, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2];
const ZOOM_MIN = 0.6,
  ZOOM_MAX = 2.4;
// A system may shrink this far to fit its row. Past that it keeps its size and
// the row scrolls sideways, so a dense bar never becomes too small to read.
const MIN_FIT = 0.8;
const SYSTEMS_PER_PAGE = 4;
const PAGE_GAP = 4;
export function isTabletScoreWindow(viewport) {
  return (
    viewport.innerWidth >= 500 &&
    viewport.innerWidth <= 1400 &&
    viewport.innerHeight >= 500
  );
}
export const clampNotationZoom = (value) =>
  Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number(value) || 1));
// Keep the awaitable interface used by renderers, tests and print. A visit
// to numbered notation, the roll or a guitar tab never starts this work.
let staff, pendingStaff;
export const fontsReady = {
  then(resolve, reject) {
    pendingStaff ??= Promise.all([
      import("./notation-staff.js"),
      loadMusicFonts(),
    ])
      .then(([engine]) => {
        engine.configureStaffFonts();
        staff = engine;
      })
      .catch((error) => {
        pendingStaff = undefined;
        throw error;
      });
    return pendingStaff.then(resolve, reject);
  },
};
const symbol = (accidental) =>
  ({ "-2": "𝄫", "-1": "♭", 0: "", 1: "♯", 2: "𝄪" })[accidental] || "";
import {
  notationDuration,
  notationTupletPlans,
  descriptorTuplets,
  dotFactor,
  RHYTHM_EPSILON,
  closeRhythm as closeTo,
} from "../lib/notation-rhythm.mjs";
export {
  notationDuration,
  notationTupletGroups,
} from "../lib/notation-rhythm.mjs";
import { createSegmentReader } from "../lib/notation-segments.mjs";
export { notationMeasureSegments } from "../lib/notation-segments.mjs";

function hasMergedVoices(score) {
  for (const hand of ["right", "left"]) {
    let previousBeat = -1,
      previousEnd = -1;
    for (const note of score.notes
      .filter(
        (note) =>
          (note.staff || (note.hand === "left" ? 2 : 1)) ===
          (hand === "left" ? 2 : 1),
      )
      .sort((a, b) => a.beat - b.beat)) {
      if (
        note.beat > previousBeat + RHYTHM_EPSILON &&
        note.beat < previousEnd - RHYTHM_EPSILON
      )
        return true;
      previousBeat = note.beat;
      previousEnd = Math.max(previousEnd, note.beat + note.duration);
    }
  }
  return false;
}
function svgElement(name, attrs = {}, content) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, String(value));
  if (content !== undefined) node.textContent = content;
  return node;
}
const css = `
.notation-root{width:100%;min-width:0;color:#273235;--score-accent:#2b796b;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.notation-systems{display:flex;flex-direction:column;gap:16px;width:100%;min-width:0}
.notation-system{position:relative;width:100%;min-width:0;margin:0;background:transparent}
.notation-system>svg{display:block;width:100%;height:auto;overflow:visible}
.notation-row{width:100%;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;touch-action:pan-x pan-y;scrollbar-width:thin;scrollbar-color:#cfdcc6 transparent;background:linear-gradient(to right,#fffefb 40%,#fffefb00) left center/26px 100% no-repeat local,linear-gradient(to left,#fffefb 40%,#fffefb00) right center/26px 100% no-repeat local,linear-gradient(to right,#2d4a3a24,#2d4a3a00) left center/11px 100% no-repeat scroll,linear-gradient(to left,#2d4a3a24,#2d4a3a00) right center/11px 100% no-repeat scroll}
.notation-row>.notation-system{max-width:none}
.notation-row>.notation-system>svg{max-width:none}
.notation-systems.is-pinching{will-change:transform}
.notation-measure{cursor:pointer}
.notation-measure-shade{fill:transparent;stroke:none;pointer-events:all;transition:fill .12s}
.notation-measure.is-current>.notation-measure-shade{fill:#e5f1e9;fill-opacity:.65}
.notation-measure-label{font:500 12px var(--font-mono,monospace);fill:#536c60;pointer-events:none}
.notation-hit{fill:transparent;cursor:pointer;outline:none;stroke:none;pointer-events:all;-webkit-tap-highlight-color:transparent}
.notation-hit:focus-visible{fill:#dbeee6;fill-opacity:.7;stroke:#659c89;stroke-width:1}
@media (hover:hover){.notation-hit:hover{fill:#dbeee6;fill-opacity:.7;stroke:#659c89;stroke-width:1}}
.notation-hit.is-active{fill:#7bc8a4;fill-opacity:.54;mix-blend-mode:multiply}
.notation-measure.is-current>.notation-measure-label{fill:#1e674a;font-weight:700}
.notation-root[data-mode=numbered] .notation-hit.is-active{fill:transparent}
.notation-root[data-mode=staff] .notation-hit.is-active[data-hand=left]{fill:#9cc4e3}
@media print{.notation-note-glow{display:none}}
.notation-note-glow{fill:#b6e1c8;pointer-events:none}
.notation-note-glow[data-hand=left]{fill:#c6dcea}
.notation-row-label{font:600 12px var(--font-ui,system-ui);fill:#35694f;pointer-events:none}
.notation-row-label[data-hand=left]{fill:#426782}
.notation-key-label{font:500 11px var(--font-ui,system-ui);fill:#52665b;pointer-events:none}
.notation-root[data-mode=numbered] .notation-fingering{font:500 11px var(--font-ui,system-ui);fill:#527063;paint-order:stroke;stroke:#fffefb;stroke-width:1.6}
.notation-root[data-mode=staff] .notation-fingering text{fill:#315746;stroke:#fffefb;stroke-width:2;paint-order:stroke}
@media(prefers-reduced-motion:reduce){.notation-measure-shade{transition:none}}
.notation-roll-note.is-active{stroke:#244e3b;stroke-width:2;filter:brightness(1.12)}
.notation-cursor{stroke:#2b796b;stroke-width:1.65;pointer-events:none;opacity:0}
.notation-pitch{pointer-events:none;fill:#192f28;font-family:var(--font-ui,system-ui);font-weight:600;font-variant-numeric:lining-nums tabular-nums}
.notation-fingering{pointer-events:none;fill:#263b35;font:10px Arial,sans-serif}
.notation-rest{fill:#67786e;font-weight:400}.notation-barline{stroke:#657064;stroke-width:1;pointer-events:none}
.notation-help{font:11px/1.6 system-ui;color:#87918b;margin:8px 0 17px}
.notation-help-toggle>summary{display:inline-flex;align-items:center;gap:4px;min-height:32px;padding:0 2px;font:11px/1.6 system-ui;color:#87918b;cursor:pointer;list-style:none}
.notation-help-toggle>summary::-webkit-details-marker{display:none}
.notation-help-toggle>summary::before{content:"ⓘ";font-size:12px}
.notation-help-toggle[open]>summary{color:#52714e}
.notation-help-toggle>.notation-help{margin-top:0}
.notation-error{padding:24px;color:#96563d;font:13px/1.6 system-ui}
@media print{.notation-row{overflow:visible;background:none}.notation-row>.notation-system{width:100%!important}.notation-help-toggle>summary{display:none}.notation-system{break-inside:avoid;page-break-inside:avoid}.notation-measure-shade,.notation-hit{fill:transparent!important;stroke:none!important}.notation-cursor{display:none!important}.notation-help{color:#666}.notation-systems{gap:14px}}
`;
function installStyles() {
  let style = document.getElementById("pianola-notation-styles");
  if (!style) {
    style = document.createElement("style");
    style.id = "pianola-notation-styles";
    document.head.append(style);
  }
  if (style.textContent !== css) style.textContent = css;
}

/** One SVG per continuous system. Adjacent bars share staff-line coordinates and barlines. */
export function renderNotation(container, score, options = {}) {
  return createPracticeRenderer(createDisplayRepresentation(score).score)(
    container,
    options,
  );
}

// The practice room already owns a validated projection. Keep derived data
// only for that score's lifetime, never for mutable editor or print inputs.
export function createPracticeRenderer(score) {
  const derived = { chains: tieChains(score.notes) };
  return (container, options = {}) =>
    renderSystems(container, score, options, derived);
}
function renderSystems(container, score, options, derived) {
  installStyles();
  const { mode = "staff", onSeek = () => {}, showNoteNames = false } = options;
  // "scroll": keep notes at a readable size and let a too-wide system scroll
  // sideways. "fit" (previews, editors, print): always shrink to the host width.
  const scrollable = options.overflow === "scroll";
  let zoom = scrollable ? clampNotationZoom(options.zoom ?? 1) : 1;
  const chains = derived.chains,
    chain = (n) => chains.get(n.id);
  const showFingering =
    options.showFingering !== false &&
    score.instrument !== "guitar" &&
    (mode === "staff" || mode === "numbered");
  const fingerings = showFingering
    ? options.fingerings ||
      (derived.fingerings ??= suggestPianoFingering(score))
    : new Map();
  const fingerAt = (note, beat) => {
    const entry = fingerings.get(note.id);
    return entry &&
      closeTo(note.beat, beat) &&
      (entry.source === "written" || chain(note)?.head.id === note.id)
      ? entry
      : null;
  };
  const sameTie = (a, b) =>
    a.id === b.id ||
    (chain(a)?.head.id === chain(b)?.head.id &&
      a.midi === b.midi &&
      !!chain(a));
  const sounding =
    mode === "roll" ? createPerformanceTimeline(score).notes : null;
  const hasEffects = (derived.hasEffects ??= score.notes.some(
    (n) => effectLabels(n).length,
  ));
  const barLength = beatsPerMeasure(score),
    measureCount =
      score.measureMap?.length ||
      Math.max(1, Math.ceil(score.durationBeats / barLength));
  const root = document.createElement("div");
  const numberedHands = ["right", "left"].filter(
    (hand) =>
      mode !== "numbered" ||
      score.source?.kind !== "audio-transcription" ||
      score.notes.some(
        (note) =>
          (note.staff ? note.staff === 2 : note.hand === "left") ===
          (hand === "left"),
      ),
  );
  if (!numberedHands.length) numberedHands.push("right");
  const singleMelody =
    numberedHands.length === 1 &&
    numberedHands[0] === "right" &&
    new Set(score.notes.map((n) => n.beat)).size === score.notes.length;
  const handLabel = (hand) =>
    singleMelody ? "旋律" : hand === "right" ? "右手" : "左手";
  root.className = "notation-root";
  root.dataset.mode = mode;
  const systemsHost = document.createElement("div");
  systemsHost.className = "notation-systems";
  if (options.showHelp === false) root.append(systemsHost);
  else {
    const help = document.createElement("p");
    help.className = "notation-help";
    help.textContent =
      mode === "roll"
        ? score.instrument === "guitar"
          ? "吉他音高卷帘 · 横向为时间，纵向为实际音高。条带长度保留精确时值，点击音符定位。"
          : "钢琴卷帘 · 横向为时间，纵向为实际音高；绿色为右手，蓝色为左手。条带长度保留精确时值，点击音符定位。"
        : mode === "numbered"
          ? `固定唱名 1 = C · ${tonalityLabel(score)} · ${score.timeSignature.join("/")}。升降号逐音标注，上下点表示八度，下划线表示短时值。点击音符定位。`
          : "高音谱表为右手，低音谱表为左手。点击音符定位，播放位置会沿连续谱面前进。";
    if (options.onSelectNotes)
      help.textContent = "点击谱面选择音符；和弦内的单音也可在下方逐个选择。";
    if (showFingering)
      help.textContent +=
        " 小数字为钢琴指法：1 拇指、2 食指、3 中指、4 无名指、5 小指；未标注处为自动建议，请按手型调整。";
    if (mode !== "roll" && hasMergedVoices(score))
      help.textContent +=
        " 复声部合并为和弦及延音线；精确起止可切换钢琴卷帘查看。";
    // Explain tuplets and MIDI clean-up only for scores that actually have them.
    if (
      mode !== "roll" &&
      score.notes.some(
        (note) =>
          descriptorTuplets(notationDuration(note.duration, note.rhythm))
            .length,
      )
    )
      help.textContent += " 三连音等连音用括号里的数字标出。";
    if (mode !== "roll" && score.source?.kind === "midi")
      help.textContent +=
        " MIDI 里细小的松键间隙在谱面上已合并，播放仍按原始演奏。";
    if (score.tempoMap?.length)
      help.textContent +=
        " 速度变化：" +
        score.tempoMap
          .map(
            (e) =>
              `第${e.beat}拍 ♩=${e.bpm}${e.curve === "linear" ? " 渐变至下一点" : ""}`,
          )
          .join("；") +
        "。";
    if (score.fermatas?.length)
      help.textContent +=
        " 停留：" +
        score.fermatas
          .map((e) => `第${e.beat}拍额外${e.holdBeats}拍`)
          .join("；") +
        "。";
    if (scrollable) {
      // On a phone the explanation would push the first system off screen.
      const toggle = document.createElement("details");
      toggle.className = "notation-help-toggle";
      toggle.open = (container.clientWidth || 800) >= 700;
      const summary = document.createElement("summary");
      summary.textContent = "读谱提示";
      toggle.append(summary, help);
      root.append(toggle, systemsHost);
    } else root.append(help, systemsHost);
  }
  container.replaceChildren(root);
  let systems = [],
    measures = [],
    pageSize = 0,
    pageCount = 0,
    pageIndex = 0,
    turningPage = false,
    magnifiedAnchor = null,
    beatNow = 0,
    currentIndex = -1,
    destroyed = false,
    layoutWidth = 0,
    measuredWidth = 0,
    measuredHeight = 0,
    resizeTimer = 0,
    scrollFrame = 0,
    paintFrame = 0,
    followIndex = -1,
    followHold = 0,
    readingPosition = null,
    pinch = null,
    visibilityObserver;
  const paintQueue = new Set();
  // Opt in only from the practice room. Editors, audio previews, phone-sized
  // windows and print layouts keep their own line breaks. A manual magnification
  // beyond 100% opens the continuous, larger-note view.
  function tabletLineCount() {
    if (
      !scrollable ||
      !options.onPageChange ||
      zoom > 1 ||
      !["numbered", "staff"].includes(mode) ||
      !isTabletScoreWindow(window)
    )
      return 0;
    return Math.round(4 / zoom);
  }
  // Grid tracks follow the live keyboard height immediately. measuredHeight
  // is intentionally older until the expensive engraving pass runs.
  function pageHeight() {
    return container.clientHeight || measuredHeight;
  }
  function syncPageHeight() {
    if (destroyed || !pageSize) return;
    const height = pageHeight();
    if (
      !height ||
      systemsHost.style.getPropertyValue("--notation-page-height") ===
        height + "px"
    )
      return;
    systemsHost.style.setProperty("--notation-page-height", height + "px");
    container.scrollTop = pageIndex * height;
  }
  function visiblePage() {
    return Math.max(
      0,
      Math.min(
        pageCount - 1,
        Math.round(container.scrollTop / Math.max(1, pageHeight())),
      ),
    );
  }
  // A resize discards the old SVGs. Replace the entire visible page in
  // that same layout pass, even if WebKit delays IntersectionObserver.
  // Neighbouring pages still use the one-system-per-frame prefetch queue.
  function paintPage(index) {
    const first = index * SYSTEMS_PER_PAGE;
    for (let line = 0; line < SYSTEMS_PER_PAGE; line++)
      paint(systems[first + line]);
  }
  function showPage(index, animate = false) {
    const target = Math.max(0, Math.min(pageCount - 1, index));
    paintPage(target);
    syncPageHeight();
    const top = target * pageHeight();
    if (target !== pageIndex) {
      pageIndex = target;
      options.onPageChange(target, pageCount);
    }
    // A rotation may arrive before the first scroll event of a page turn.
    // Anchor immediately and leave playback at its own position.
    readingPosition = pageAnchor(target);
    const interrupted = turningPage;
    turningPage = false;
    if (!interrupted && Math.abs(container.scrollTop - top) < 0.5) return;
    // A native smooth scroll targets a fixed pixel offset. When the keyboard
    // is folding, let its animation carry the page instead of racing it.
    if (
      animate &&
      pageHeight() === measuredHeight &&
      scrollBehavior() === "smooth"
    ) {
      turningPage = true;
      container.scrollTo({ top, behavior: "smooth" });
    } else container.scrollTop = top;
  }
  function settlePage() {
    if (destroyed || !pageSize || pinch || pageHeight() !== measuredHeight)
      return;
    const target = turningPage ? pageIndex : visiblePage();
    turningPage = false;
    // A native snap interrupted by a panel resize can finish a few pixels
    // off the grid. Correct only after scrolling ends, never during a swipe.
    if (Math.abs(container.scrollTop - target * measuredHeight) > 1)
      showPage(target);
  }
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  // A reader who scrolls by hand keeps their place for a moment, instead of
  // being pulled back to the playing bar.
  const holdFollow = (ms) => {
    followHold = Math.max(followHold, now() + ms);
  };
  const followHeld = () => now() < followHold;
  const segments =
    mode === "roll" ? null : (derived.segments ??= createSegmentReader(score));

  function columns(index, compact = false) {
    const columnCache = compact
      ? (derived.compactColumns ??= new Map())
      : (derived.columns ??= new Map());
    if (!columnCache.has(index))
      columnCache.set(
        index,
        numberedColumns(
          numberedHands.flatMap((hand) => segments(index, hand)),
          scoreKeySignature(score, index),
          { compact },
        ),
      );
    return columnCache.get(index);
  }
  const sortedPitches = (segment) =>
    [...new Map(segment.notes.map((n) => [n.midi, n])).values()].sort(
      (a, b) => a.midi - b.midi,
    );
  const strokes = (engraving) =>
    Math.max(
      0,
      Math.round(Math.log2(dotFactor(engraving.dots) / engraving.printedBeats)),
    );
  // Use one spacing per hand so neighbouring short chords can share beams.
  // Reserve the actual marks between adjacent digits, including low dots
  // below subdivisions, high dots, fingerings and ties across measures.
  function chordSpacing(segment, key) {
    const pitches = sortedPitches(segment);
    if (pitches.length < 2) return 0;
    const lines = strokes(notationDuration(segment.duration, segment.rhythm));
    let spacing = 30;
    for (let j = 1; j < pitches.length; j++) {
      const lower = pitches[j - 1],
        upper = pitches[j];
      const above = Math.max(
        0,
        numberedPitch(lower.midi, key, lower.pitch).octave,
      );
      const below = Math.max(
        0,
        -numberedPitch(upper.midi, key, upper.pitch).octave,
      );
      const span = chain(lower);
      const tie =
        (span?.start ?? lower.beat) < segment.beat - 0.001 ||
        (span?.end ?? lower.beat + lower.duration) >
          segment.beat + segment.duration + 0.001;
      const top = Math.max(
        20 + 5 * above,
        fingerAt(lower, segment.beat) ? 32 : 0,
        tie ? 42 : 0,
      );
      const bottom = showNoteNames
        ? 40
        : lines * 4 + (below ? 4 + 5 * below : 2);
      spacing = Math.max(spacing, top + bottom + 5);
    }
    return spacing;
  }
  // A held note should stay on its row when a lower finger lifts or
  // joins a chord. Shift whole stacks within the existing system height,
  // stopping at a rest, a new attack or conflicting row requirements.
  function numberedLifts(events, maxChord) {
    const lifts = new Map();
    if (maxChord < 2) return lifts;
    let run = [],
      previous = [],
      offset = 0,
      bottom = 0,
      top = 0;
    function finish() {
      for (const [segment, start] of run)
        if (start > bottom) lifts.set(segment, start - bottom);
      run = [];
      offset = bottom = top = 0;
    }
    for (const event of events) {
      const pitches = sortedPitches(event);
      const shifts = new Set();
      pitches.forEach((note, i) => {
        const j = previous.findIndex((before) => sameTie(before, note));
        if (j >= 0) shifts.add(j - i);
      });
      const start = offset + (shifts.values().next().value ?? 0);
      if (
        shifts.size !== 1 ||
        Math.max(top, start + pitches.length) - Math.min(bottom, start) >
          maxChord
      )
        finish();
      else offset = start;
      bottom = Math.min(bottom, offset);
      top = Math.max(top, offset + pitches.length);
      run.push([event, offset]);
      previous = pitches;
    }
    finish();
    return lifts;
  }
  function staffDistance(system, minimum) {
    // In staff spaces, the treble's bottom line is E4 and the bass's top
    // line is A3. Allow for ledger lines and for rests near either centre.
    // Work per bar: extremes in different measures cannot meet.
    let distance = minimum;
    for (const { index } of system.bars) {
      const key = scoreKeySignature(score, index);
      const extension = (hand, direction) => {
        let extent = -15;
        for (const event of segments(index, hand))
          for (const note of event.notes) {
            const pitch = numberedPitch(note.midi, key, note.pitch);
            const stepsFromC = pitch.octave * 7 + pitch.degree - 1;
            extent = Math.max(extent, 5 * (2 + direction * stepsFromC));
          }
        return extent;
      };
      // Each stave spans 40 units. Two note centres need 43 units of
      // separation for their hit rectangles and a small gap between them.
      distance = Math.max(
        distance,
        40 + extension("right", -1) + extension("left", 1) + 45,
      );
    }
    return distance;
  }
  function systemDimensions(system) {
    if (mode === "roll") {
      const start = system.bars[0].start,
        end = system.bars.at(-1).end;
      const notes = sounding.filter(
        (n) => n.beat < end && n.beat + n.duration > start,
      );
      const low = Math.max(21, Math.min(60, ...notes.map((n) => n.midi)) - 2),
        high = Math.min(108, Math.max(72, ...notes.map((n) => n.midi)) + 2);
      return { low, high, height: (high - low + 1) * 9 + 50 };
    }
    if (mode === "numbered") {
      const rows = numberedHands.map((hand) => {
        const events = system.bars.flatMap((bar) => segments(bar.index, hand));
        const chordStep = Math.max(
          30,
          ...system.bars.flatMap((bar) => {
            const key = scoreKeySignature(score, bar.index);
            return segments(bar.index, hand).map((event) =>
              chordSpacing(event, key),
            );
          }),
        );
        const maxChord = Math.max(
          1,
          ...events.map(
            (event) => new Set(event.notes.map((n) => n.midi)).size,
          ),
        );
        const tupletLevels = Math.max(
          0,
          ...events.map(
            (event) =>
              descriptorTuplets(notationDuration(event.duration, event.rhythm))
                .length,
          ),
        );
        return {
          chordStep,
          lifts: numberedLifts(events, maxChord),
          chordHeight: (maxChord - 1) * chordStep,
          clearance: tupletLevels * 17 + (hasEffects ? 20 : 0),
        };
      });
      const baselines = [];
      let y = 58;
      for (const row of rows) {
        y += row.chordHeight + row.clearance;
        baselines.push(y);
        y += showNoteNames ? 85 : 69;
      }
      return {
        rows,
        baselines,
        height: baselines.at(-1) + (showNoteNames ? 52 : 42),
      };
    }
    const upper = system.bars.flatMap((i) =>
        segments(i.index, "right").flatMap((s) => s.notes),
      ),
      lower = system.bars.flatMap((i) =>
        segments(i.index, "left").flatMap((s) => s.notes),
      );
    const topExtra = Math.max(
        0,
        Math.ceil((Math.max(77, ...upper.map((n) => n.midi)) - 77) / 12) * 36,
      ),
      bottomExtra = Math.max(
        0,
        Math.ceil((43 - Math.min(43, ...lower.map((n) => n.midi))) / 12) * 36,
      );
    const effectExtra = hasEffects ? 22 : 0;
    if (pageSize) {
      // VexFlow includes four staff spaces above each stave. In a fixed
      // four-system page keep those spaces, trim outer margins and reserve
      // the actual ledger-line distance rather than rounding up an octave.
      const above =
        Math.max(0, Math.max(77, ...upper.map((n) => n.midi)) - 77) * 3 +
        effectExtra;
      const below =
        Math.max(0, 43 - Math.min(43, ...lower.map((n) => n.midi))) * 3;
      const distance = staffDistance(system, 97);
      return {
        topY: 15 + above,
        bottomY: 15 + above + distance,
        height: 122 + distance + above + below,
      };
    }
    const distance =
      scrollable && !options.editGrid ? staffDistance(system, 109) : 109;
    return {
      topY: 28 + topExtra + effectExtra,
      bottomY: 28 + distance + topExtra + effectExtra,
      height: 134 + distance + topExtra + bottomExtra + effectExtra,
    };
  }

  function seekable(rect, segment) {
    const { beat, duration, notes } = segment;
    rect.classList.add("notation-hit");
    rect.setAttribute("tabindex", "0");
    rect.setAttribute("role", "button");
    rect.dataset.beat = beat;
    rect.dataset.duration = duration;
    rect.dataset.noteIds = notes.map((n) => n.id).join(" ");
    rect.setAttribute(
      "aria-label",
      `定位第 ${scoreMeasureIndex(score, beat) + 1} 小节，${
        notes.length
          ? notes
              .map((n) => {
                const finger = fingerAt(n, beat);
                return `${midiName(n.midi)}${finger ? `，${finger.source === "suggested" ? "建议" : ""}${finger.finger}指` : ""}`;
              })
              .join("、")
          : "休止"
      }，第 ${(beat - scoreMeasureBounds(score, scoreMeasureIndex(score, beat)).start + 1).toFixed(2).replace(/\.00$/, "")} 拍`,
    );
    const select = () => {
      if (options.onSelectNotes && notes.length)
        options.onSelectNotes(notes.map((n) => n.id));
      else onSeek(beat);
    };
    rect.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      select();
    });
    rect.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        select();
      }
    });
    return { rect, beat, end: beat + duration, notes };
  }
  function prepareMeasure(info, group, height) {
    group.classList.add("notation-measure");
    group.dataset.measure = info.index;
    group.dataset.keySignature = scoreKeySignature(score, info.index);
    group.dataset.x = info.x;
    group.dataset.width = info.width;
    group.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.target?.closest?.(".notation-hit"))
        return;
      onSeek(info.start);
    });
    info.group = group;
    group.insertBefore(
      svgElement("rect", {
        x: info.x,
        y: 19,
        width: info.width,
        rx: 8,
        height: height - 32,
        class: "notation-measure-shade",
      }),
      group.firstChild,
    );
    group.append(
      svgElement(
        "text",
        { x: info.x + 5, y: 14, class: "notation-measure-label" },
        String(info.index + 1),
      ),
    );
    const directions = (score.directions || []).filter(
      (mark) => mark.beat >= info.start && mark.beat < info.end,
    );
    if (directions.length) {
      const revised = score.measureMap?.[info.index]?.revision;
      const x = info.x + (revised ? 100 : 32);
      const width = Math.max(16, info.width - (x - info.x) - 8);
      const fullText = directions.map((mark) => mark.text).join(" · ");
      const chars = Math.max(1, Math.floor(width / 11));
      const text =
        fullText.length > chars ? fullText.slice(0, chars - 1) + "…" : fullText;
      const label = svgElement(
        "text",
        {
          x,
          y: 14,
          class: "notation-direction",
          "font-size": 11,
          "aria-label": fullText,
          "data-beat": directions[0].beat,
        },
        text,
      );
      label.append(svgElement("title", {}, fullText));
      group.append(label);
    }
    const revision = score.measureMap?.[info.index]?.revision;
    if (
      options.showReviewMarks !== false &&
      revision &&
      (revision.changed === true || revision.uncertain === true)
    ) {
      const label = [
        revision.missingSource === true ? "缺谱" : "",
        revision.changed === true ? "修订" : "",
        revision.uncertain === true ? "待核" : "",
      ]
        .filter(Boolean)
        .join("·");
      group.classList.add("notation-revision");
      group.dataset.revision = label;
      const mark = svgElement(
        "text",
        {
          x: info.x + 35,
          y: 14,
          class: "notation-revision-mark",
          ...(revision.missingSource === true
            ? { style: "fill: #b43030" }
            : {}),
          "aria-label": `第${info.index + 1}小节：${label}。${typeof revision.summary === "string" ? revision.summary : ""}`,
        },
        label,
      );
      mark.append(
        svgElement(
          "title",
          {},
          typeof revision.summary === "string" ? revision.summary : label,
        ),
      );
      group.append(mark);
    }
  }
  function makeVoice(info, hand, stave) {
    const {
      StaveNote,
      Dot,
      Annotation,
      PianoFingerMark,
      GraceNote,
      Accidental,
      GraceNoteGroup,
      Articulation,
      Modifier,
      Ornament,
      Tuplet,
      Voice,
      Beam,
      Fraction,
    } = staff;
    const clef = hand === "right" ? "treble" : "bass",
      keySignature = scoreKeySignature(score, info.index);
    const objects = segments(info.index, hand).map((segment) => {
      const { glyph: duration, dots } = notationDuration(
          segment.duration,
          segment.rhythm,
        ),
        pitches = [...new Map(segment.notes.map((n) => [n.midi, n])).values()];
      const keys = pitches.length
        ? pitches.map((n) => {
            const p = n.pitch
              ? {
                  letter: n.pitch.step,
                  accidental: n.pitch.alter,
                  octave: n.pitch.octave,
                }
              : spellMidi(n.midi, keySignature);
            return `${p.letter.toLowerCase()}${["bb", "b", "", "#", "##"][p.accidental + 2]}/${p.octave}`;
          })
        : [clef === "treble" ? "b/4" : "d/3"];
      const note = new StaveNote({
        clef,
        keys,
        duration: duration + (pitches.length ? "" : "r"),
        dots,
        autoStem: true,
      }).setStave(stave);
      for (let i = 0; i < dots; i++) Dot.buildAndAttach([note], { all: true });
      if (showNoteNames && pitches.length)
        note.addModifier(
          new Annotation(
            pitches.map((n) => midiName(n.midi, keySignature < 0)).join(" "),
          )
            .setFont("Arial", 8)
            .setVerticalJustification("top"),
        );
      const chordMarks = new Set();
      pitches.forEach((n, index) => {
        const finger = fingerAt(n, segment.beat);
        if (finger) note.addModifier(new PianoFingerMark(n.id, finger), index);
        if (
          !closeTo(n.beat, segment.beat) ||
          (chain(n) && chain(n).head.id !== n.id)
        )
          return;
        if (n.grace) {
          const graces = n.grace.notes.map((g) => {
            const p = g.pitch
              ? {
                  letter: g.pitch.step,
                  accidental: g.pitch.alter,
                  octave: g.pitch.octave,
                }
              : spellMidi(g.midi, keySignature);
            const grace = new GraceNote({
              clef,
              keys: [
                `${p.letter.toLowerCase()}${["bb", "b", "", "#", "##"][p.accidental + 2]}/${p.octave}`,
              ],
              duration: "16",
              slash: n.grace.slash,
            });
            if (p.accidental)
              grace.addModifier(
                new Accidental(["bb", "b", "", "#", "##"][p.accidental + 2]),
                0,
              );
            return grace;
          });
          note.addModifier(new GraceNoteGroup(graces, true).beamNotes(), index);
        }
        if (n.fermata)
          note.addModifier(
            new Annotation(`𝄐 +${n.fermata.holdBeats}拍`)
              .setFont("Arial", 10)
              .setVerticalJustification("top"),
          );
        if (n.accent && !chordMarks.has(n.accent)) {
          note.addModifier(
            new Articulation(n.accent === "accent" ? "a>" : "a^").setPosition(
              Modifier.Position.ABOVE,
            ),
            index,
          );
          chordMarks.add(n.accent);
        }
        if (n.articulation && !chordMarks.has(n.articulation)) {
          note.addModifier(
            new Articulation(
              n.articulation === "staccato" ? "a." : "a-",
            ).setPosition(Modifier.Position.ABOVE),
            index,
          );
          chordMarks.add(n.articulation);
        }
        if (n.ornament) {
          const ornament = new Ornament(
              {
                trill: "tr",
                "mordent-upper": "mordent",
                "mordent-lower": "mordentInverted",
              }[n.ornament],
            ),
            accidental = ornamentAccidental(n, keySignature);
          if (accidental)
            n.ornament === "mordent-lower"
              ? ornament.setLowerAccidental(accidental)
              : ornament.setUpperAccidental(accidental);
          note.addModifier(ornament, index);
        }
      });
      return { ...segment, pitches, note, stave, info, hand };
    });
    // Attach each ratio before adding tickables, so VexFlow formats the
    // actual fractional durations, including nested and partial groups.
    const tuplets = notationTupletPlans(objects).map(
      (plan) =>
        new Tuplet(
          plan.indices.map((index) => objects[index].note),
          {
            numNotes: plan.actual,
            notesOccupied: plan.normal,
            bracketed: true,
            ratioed: plan.actual !== 3 || plan.normal !== 2,
          },
        ),
    );
    const voice = new Voice({
      numBeats: info.timeSignature[0],
      beatValue: info.timeSignature[1],
    })
      .setMode(Voice.Mode.SOFT)
      .addTickables(objects.map((n) => n.note));
    Accidental.applyAccidentals([voice], KEY_NAMES[keySignature + 7]);
    let beams = [];
    try {
      beams = Beam.generateBeams(
        objects.map((n) => n.note),
        {
          groups: [
            new Fraction(
              info.timeSignature[1] === 8 && info.timeSignature[0] % 3 === 0
                ? 3
                : 1,
              info.timeSignature[1],
            ),
          ],
        },
      );
    } catch {
      /* Isolated flagged notes remain valid. */
    }
    return { voice, objects, beams, tuplets, stave };
  }
  function drawStaffTies(objects, context, system) {
    const { StaveTie } = staff;
    for (let i = 1; i < objects.length; i++) {
      const a = objects[i - 1],
        b = objects[i],
        common = b.pitches.filter((n) => a.pitches.some((p) => sameTie(p, n)));
      if (common.length)
        new StaveTie({
          firstNote: a.note,
          lastNote: b.note,
          firstIndexes: common.map((n) =>
            a.pitches.findIndex((p) => p.midi === n.midi),
          ),
          lastIndexes: common.map((n) =>
            b.pitches.findIndex((p) => p.midi === n.midi),
          ),
        })
          .setContext(context)
          .draw();
    }
    const first = objects[0],
      last = objects.at(-1);
    const before =
      first?.pitches.filter(
        (n) =>
          (chain(n)?.start ?? n.beat) <
          scoreMeasureBounds(score, system.firstMeasure).start - 0.001,
      ) || [];
    const after =
      last?.pitches.filter(
        (n) =>
          (chain(n)?.end ?? n.beat + n.duration) >
          scoreMeasureBounds(score, system.lastMeasure).end + 0.001,
      ) || [];
    if (before.length) {
      const indexes = before.map((n) =>
        first.pitches.findIndex((p) => p.midi === n.midi),
      );
      new StaveTie({
        lastNote: first.note,
        firstIndexes: indexes,
        lastIndexes: indexes,
      })
        .setContext(context)
        .draw();
    }
    if (after.length) {
      const indexes = after.map((n) =>
        last.pitches.findIndex((p) => p.midi === n.midi),
      );
      new StaveTie({
        firstNote: last.note,
        firstIndexes: indexes,
        lastIndexes: indexes,
      })
        .setContext(context)
        .draw();
    }
  }
  function fitStaffToPage(system) {
    const slotHeight = system.host.clientHeight;
    if (!slotHeight) return;
    if (derived.musicFontPadding === undefined) {
      // Some WebKit versions include Bravura's entire font ascent and
      // descent in text bounds. Measure the 30pt clef in the actual engine.
      const probe = svgElement("svg", { "aria-hidden": true });
      const clef = svgElement(
        "text",
        { "font-family": "Bravura", "font-size": "30pt" },
        "\uE050",
      );
      probe.append(clef);
      system.host.append(probe);
      try {
        // 30pt = 40 CSS px, with 90% ascent and descent in our font face.
        const normal = 40 * 1.8;
        derived.musicFontPadding = Math.max(
          0,
          (clef.getBBox?.().height ?? normal) - normal,
        );
      } finally {
        probe.remove();
      }
    }
    if (!derived.musicFontPadding) return;
    const width =
      (system.viewWidth *
        (system.dimensions.height + derived.musicFontPadding)) /
      slotHeight;
    const count = pageSize / SYSTEMS_PER_PAGE;
    const prefix = system.bars[0].prefix + 32;
    const required = prefix + ((width - prefix) * system.bars.length) / count;
    if (required > system.width) spaceSystem(system, required, 16);
  }
  function drawStaff(system) {
    const { Renderer, Stave, Barline, Formatter, StaveConnector } = staff;
    const { topY, bottomY, height } = system.dimensions;
    if (pageSize) fitStaffToPage(system);
    const renderer = new Renderer(system.host, Renderer.Backends.SVG);
    const context = renderer.getContext();
    // SVGContext.resize also writes absolute dimensions onto the host and
    // the SVG. A paged stave must fit the grid even during its first paint.
    if (pageSize) context.setViewBox(0, 0, system.width, height);
    else renderer.resize(system.width, height);
    context.setFillStyle("#283b34");
    context.setStrokeStyle("#46534b");
    system.editBars = [];
    system.editNotes = [];
    const allRight = [],
      allLeft = [],
      rendered = [];
    let addedWidth = 0;
    for (let position = 0; position < system.bars.length; position++) {
      const info = system.bars[position],
        group = context.openGroup("notation-measure", `measure-${info.index}`);
      info.x += addedWidth;
      info.endX += addedWidth;
      const top = new Stave(info.x, topY, info.width)
          .setBegBarType(Barline.type.NONE)
          .setEndBarType(Barline.type.NONE),
        bottom = new Stave(info.x, bottomY, info.width)
          .setBegBarType(Barline.type.NONE)
          .setEndBarType(Barline.type.NONE);
      const key = scoreKeySignature(score, info.index),
        previousKey = info.index
          ? scoreKeySignature(score, info.index - 1)
          : key;
      if (position === 0) {
        top.addClef("treble");
        bottom.addClef("bass");
      }
      if (position === 0 || key !== previousKey) {
        const cancel =
          key !== previousKey ? KEY_NAMES[previousKey + 7] : undefined;
        top.addKeySignature(KEY_NAMES[key + 7], cancel);
        bottom.addKeySignature(KEY_NAMES[key + 7], cancel);
      }
      if (
        info.index === 0 ||
        info.timeSignature.join("/") !==
          scoreMeasureBounds(score, info.index - 1).timeSignature.join("/")
      ) {
        top.addTimeSignature(info.timeSignature.join("/"));
        bottom.addTimeSignature(info.timeSignature.join("/"));
      }
      const noteStartX =
        Math.max(top.getNoteStartX(), bottom.getNoteStartX()) +
        (position ? 8 : 0);
      top.setNoteStartX(noteStartX).setContext(context);
      bottom.setNoteStartX(noteStartX).setContext(context);
      const right = makeVoice(info, "right", top),
        left = makeVoice(info, "left", bottom);
      // Tick contexts are local. StaveNote adds its stave's absolute noteStartX exactly once.
      new Formatter()
        .joinVoices([right.voice])
        .joinVoices([left.voice])
        .formatToStave([right.voice, left.voice], top);
      // VexFlow may need more than the estimated width for accidentals,
      // displaced chord heads, rests or fingering. Keep its tick spacing.
      // Widen the stave before drawing, then move any later bars with it.
      if (!options.editGrid) {
        let end = info.endX;
        for (const { note } of [...right.objects, ...left.objects]) {
          const metrics = note.getMetrics();
          end = Math.max(
            end,
            note.getNoteHeadEndX() +
              metrics.rightDisplacedHeadPx +
              metrics.modRightPx +
              8,
          );
        }
        const extra = Math.ceil(end - info.endX);
        if (extra > 0) {
          info.width += extra;
          info.endX += extra;
          addedWidth += extra;
          top.setWidth(info.width).setNoteStartX(noteStartX);
          bottom.setWidth(info.width).setNoteStartX(noteStartX);
        }
      }
      top.draw();
      bottom.draw();
      if (position === 0) {
        new StaveConnector(top, bottom)
          .setType("brace")
          .setContext(context)
          .draw();
        new StaveConnector(top, bottom)
          .setType("singleLeft")
          .setContext(context)
          .draw();
      }
      const gridLeft = noteStartX + 14,
        gridRight = info.endX - 18;
      if (options.editGrid) {
        for (const item of [...right.objects, ...left.objects])
          item.note
            .getTickContext()
            .setX(
              14 +
                ((item.beat - info.start) / info.length) *
                  Math.max(24, gridRight - gridLeft),
            );
      }
      const gridSample = right.objects[0] || left.objects[0];
      const gridOffset =
        options.editGrid && gridSample
          ? gridSample.note.getAbsoluteX() -
            (gridLeft +
              ((gridSample.beat - info.start) / info.length) *
                Math.max(24, gridRight - gridLeft))
          : 0;
      system.editBars.push({
        index: info.index,
        start: info.start,
        end: info.end,
        left: gridLeft + gridOffset + 5,
        right: gridRight + gridOffset + 5,
        keySignature: key,
        staffs: [
          {
            hand: "right",
            bottomY: top.getYForLine(4),
            bottomStep: 30,
            spacing: top.getSpacingBetweenLines(),
          },
          {
            hand: "left",
            bottomY: bottom.getYForLine(4),
            bottomStep: 18,
            spacing: bottom.getSpacingBetweenLines(),
          },
        ],
      });
      for (const v of [right, left]) {
        v.voice.draw(context, v.stave);
        v.beams.forEach((b) => b.setContext(context).draw());
        v.tuplets.forEach((tuplet) => tuplet.setContext(context).draw());
      }
      allRight.push(...right.objects);
      allLeft.push(...left.objects);
      rendered.push(...right.objects, ...left.objects);
      context.closeGroup();
      prepareMeasure(info, group, height);
      group.append(
        svgElement("line", {
          x1: info.endX,
          x2: info.endX,
          y1: top.getYForLine(0),
          y2: bottom.getYForLine(4),
          class: "notation-barline",
        }),
      );
      if (info.index === measureCount - 1)
        group.append(
          svgElement("line", {
            x1: info.endX - 4,
            x2: info.endX - 4,
            y1: top.getYForLine(0),
            y2: bottom.getYForLine(4),
            class: "notation-barline",
            "stroke-width": 2,
          }),
        );
      info.anchors = [];
    }
    drawStaffTies(allRight, context, system);
    drawStaffTies(allLeft, context, system);
    if (addedWidth) {
      system.width += addedWidth;
      sizeSystem(system);
    }
    const svg = system.host.querySelector("svg");
    system.svg = svg;
    svg.setAttribute("viewBox", `0 0 ${system.width} ${height}`);
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    svg.style.removeProperty("width");
    svg.style.removeProperty("height");
    svg.setAttribute(
      "aria-label",
      `第 ${system.firstMeasure + 1} 至 ${system.lastMeasure + 1} 小节连续钢琴五线谱`,
    );
    // VexFlow's beams and tuplet brackets are outside the individual note SVG
    // groups. Keep every seek target above the entire printed score so those
    // glyphs cannot intercept a note click and redirect it to its bar's start.
    const hitLayer = svgElement("g", { class: "notation-hit-layer" });
    svg.append(hitLayer);
    // Partition each hand at the midpoint between neighbouring heads.
    // A later transparent button must never cover the preceding note.
    for (const hand of [allRight, allLeft]) {
      const centers = hand.map(
        ({ note }) => (note.getNoteHeadBeginX() + note.getNoteHeadEndX()) / 2,
      );
      const radius = scrollable && layoutWidth < 560 ? 22 : 15;
      hand.forEach((item, i) => {
        const x = centers[i];
        item.center = x;
        item.left = Math.max(
          item.info.x,
          x - radius,
          i ? (centers[i - 1] + x) / 2 : -Infinity,
        );
        item.right = Math.min(
          item.info.endX,
          x + radius,
          i + 1 < centers.length ? (x + centers[i + 1]) / 2 : Infinity,
        );
      });
    }
    for (const item of rendered) {
      const ys = item.note.getYs(),
        x = item.note.getAbsoluteX(),
        y = Math.min(...ys) - 17;
      const attacks = item.pitches.filter((n) => closeTo(n.beat, item.beat));
      item.pitches.forEach((n, index) => {
        if (closeTo(n.beat, item.beat))
          system.editNotes.push({
            noteId: n.id,
            beat: n.beat,
            x,
            y: ys[index],
            hand: item.hand,
            barIndex: item.info.index,
          });
      });
      const marks = svgElement("g", {
        class: "notation-effects",
        "pointer-events": "none",
        "aria-label": attacks.flatMap(effectLabels).join("、"),
      });
      const dynamics = [
        ...new Set(attacks.map((n) => n.dynamic).filter(Boolean)),
      ];
      if (dynamics.length)
        marks.append(
          svgElement(
            "text",
            {
              x,
              y: item.stave.getYForLine(4) + 30,
              "font-family": "Georgia,serif",
              "font-style": "italic",
              "font-weight": "bold",
              "font-size": 15,
              "text-anchor": "middle",
              class: "notation-dynamic",
            },
            dynamics.join("/"),
          ),
        );
      const arp = attacks.find((n) => n.arpeggio);
      if (arp) {
        const arpYs = item.pitches
            .map((n, i) =>
              n.arpeggio && closeTo(n.beat, item.beat) ? ys[i] : null,
            )
            .filter((v) => v !== null),
          top = Math.min(...arpYs) - 9,
          bottom = Math.max(...arpYs) + 9,
          ax = x - 22;
        let d = `M ${ax} ${top}`;
        for (let yy = top; yy < bottom; yy += 8) d += ` q -5 2 0 4 q 5 2 0 4`;
        marks.append(
          svgElement("path", {
            d,
            fill: "none",
            stroke: "#46534b",
            "stroke-width": 1.2,
            class: "notation-arpeggio",
          }),
        );
        const ay = arp.arpeggio === "up" ? top - 2 : bottom + 2;
        marks.append(
          svgElement("path", {
            d: `M ${ax - 3} ${ay + (arp.arpeggio === "up" ? 4 : -4)} L ${ax} ${ay} L ${ax + 3} ${ay + (arp.arpeggio === "up" ? 4 : -4)}`,
            fill: "none",
            stroke: "#46534b",
            "stroke-width": 1.2,
          }),
        );
      }
      if (attacks.some((n) => effectLabels(n).length)) svg.append(marks);
      const hit = svgElement("rect", {
        "data-hand": item.hand,
        x: item.left,
        y,
        width: Math.max(1, item.right - item.left),
        height: Math.max(43, Math.max(...ys) - y + 20),
        rx: 4,
      });
      hitLayer.append(hit);
      item.info.hits.push(seekable(hit, item));
      const noteGroup = item.note.getSVGElement();
      if (noteGroup) noteGroup.style.pointerEvents = "none";
      item.info.anchors.push({
        beat: item.beat,
        x: item.center,
        priority: item.pitches.length ? (item.hand === "right" ? 2 : 1) : 0,
      });
    }
    for (const info of system.bars) {
      info.anchors = [
        ...new Map(
          info.anchors
            .sort((a, b) => a.priority - b.priority)
            .map((anchor) => [anchor.beat, anchor]),
        ).values(),
      ].sort((a, b) => a.beat - b.beat);
      info.anchors.push({ beat: info.end, x: info.endX - 3 });
    }
    system.cursor = svgElement("line", {
      x1: 0,
      x2: 0,
      y1: topY + 17,
      y2: bottomY + 93,
      class: "notation-cursor",
    });
    svg.insertBefore(system.cursor, svg.firstChild);
    if (pageSize && typeof svg.getBBox === "function") {
      // Stems, slurs, accidentals and music-font metrics can extend past
      // the planned stave. Fit the engraved ink, not just its nominal box.
      const ink = svg.getBBox();
      const left = Math.min(0, Math.floor(ink.x) - 1);
      const top = Math.min(0, Math.floor(ink.y) - 1);
      const right = Math.max(system.width, Math.ceil(ink.x + ink.width) + 1);
      const bottom = Math.max(height, Math.ceil(ink.y + ink.height) + 1);
      svg.setAttribute(
        "viewBox",
        `${left} ${top} ${right - left} ${bottom - top}`,
      );
    }
    if (options.editGrid)
      options.onEditLayout?.({
        svg,
        width: system.width,
        height,
        bars: system.editBars,
        notes: system.editNotes,
      });
  }
  function drawNumberedTies(events, svg, system) {
    const arc = (x1, y1, x2, y2) =>
      svg.append(
        svgElement("path", {
          d: `M ${x1} ${y1 - 35} Q ${(x1 + x2) / 2} ${Math.min(y1, y2) - 49} ${x2} ${y2 - 35}`,
          fill: "none",
          stroke: "#637c68",
          "stroke-width": 1.1,
          "pointer-events": "none",
          class: "notation-tie",
        }),
      );
    for (let i = 1; i < events.length; i++) {
      const a = events[i - 1],
        b = events[i];
      for (const p of b.pitches) {
        const prev = a.pitches.find((n) => sameTie(n, p));
        if (prev) arc(a.x + 8, prev.y, b.x - 8, p.y);
      }
    }
    const first = events[0],
      last = events.at(-1);
    if (first)
      for (const p of first.pitches)
        if (
          (chain(p)?.start ?? p.beat) <
          scoreMeasureBounds(score, system.firstMeasure).start - 0.001
        )
          arc(system.bars[0].x + 33, p.y, first.x - 8, p.y);
    if (last)
      for (const p of last.pitches)
        if (
          (chain(p)?.end ?? p.beat + p.duration) >
          scoreMeasureBounds(score, system.lastMeasure).end + 0.001
        )
          arc(last.x + 8, p.y, system.bars.at(-1).endX, p.y);
  }
  function drawNumbered(system) {
    const { rows, baselines, height } = system.dimensions;
    const rise = system.tallDigits ? 8 : 0;
    // Fast runs need a narrow face. In short windows with ordinary columns
    // we can use both the side bearings and the clearance above each digit.
    // Keep the original tie, beam and touch positions across keyboard folds.
    const enlarged = system.enlargeDigits;
    const digitRise = enlarged ? 3 : rise;
    const digitStyle = system.tallDigits
      ? { "font-size": 33, textLength: 16, lengthAdjust: "spacingAndGlyphs" }
      : enlarged
        ? { "font-size": 32, textLength: 18, lengthAdjust: "spacingAndGlyphs" }
        : { "font-size": 25 };
    const svg = svgElement("svg", {
      viewBox: `0 0 ${system.width} ${height}`,
      "aria-label": `第 ${system.firstMeasure + 1} 至 ${system.lastMeasure + 1} 小节${numberedHands.length === 1 ? handLabel(numberedHands[0]) : "双手"}简谱`,
    });
    system.host.append(svg);
    const events = { right: [], left: [] };
    for (let position = 0; position < system.bars.length; position++) {
      const info = system.bars[position],
        group = svgElement("g");
      svg.append(group);
      prepareMeasure(info, group, height);
      const key = scoreKeySignature(score, info.index),
        keyChange =
          info.index > 0 && key !== scoreKeySignature(score, info.index - 1);
      if (info.index === 0 || keyChange)
        group.append(
          svgElement(
            "text",
            {
              x: info.x + (position ? 36 : 5),
              y: position ? 14 : 34,
              "font-size": 11,
              class: "notation-key-label",
            },
            "1 = C",
          ),
        );
      const spacing = columns(info.index, system.compactColumns);
      const xAtBeat = (beat) => spacing.position(beat, info);
      const anchors = new Map([[info.start, xAtBeat(info.start)]]);
      for (const [row, hand] of numberedHands.entries()) {
        const baseline = baselines[row],
          { chordHeight, chordStep, lifts } = rows[row];
        group.append(
          svgElement("line", {
            x1: info.endX,
            x2: info.endX,
            y1: baseline - chordHeight - 30 - rise,
            y2: baseline + 19,
            class: "notation-barline",
          }),
        );
        const measureEvents = [];
        const unit = 4 / info.timeSignature[1];
        const beatGroup =
          unit *
          (info.timeSignature[1] === 8 &&
          info.timeSignature[0] % 3 === 0 &&
          info.timeSignature[0] > 3
            ? 3
            : 1);
        const groupAt = (beat) =>
          Math.floor((beat - info.start + RHYTHM_EPSILON) / beatGroup);
        let previous;
        const parts = segments(info.index, hand);
        // Adjacent notes share a boundary, even in a run of short values.
        const edge = (i) => {
          if (i === 0) return info.x + info.prefix;
          if (i === parts.length) return info.endX;
          const next = xAtBeat(parts[i].beat);
          return next - Math.min(18, (next - xAtBeat(parts[i - 1].beat)) / 2);
        };
        for (const [partIndex, segment] of parts.entries()) {
          const engraving = notationDuration(segment.duration, segment.rhythm);
          const written = numberedDuration(engraving);
          const x = xAtBeat(segment.beat);
          const pitches = sortedPitches(segment);
          const lift = (lifts.get(segment) ?? 0) * chordStep;
          const baseY = baseline - lift;
          const labels = [
            ...new Set(
              pitches
                .filter((n) => closeTo(n.beat, segment.beat))
                .flatMap(effectLabels)
                .filter((l) => l !== "延音线"),
            ),
          ];
          if (labels.length)
            group.append(
              svgElement(
                "text",
                {
                  x,
                  y:
                    baseY -
                    (pitches.length - 1) * chordStep -
                    42 -
                    descriptorTuplets(engraving).length * 17,
                  "font-size": 11,
                  "text-anchor": "middle",
                  fill: "#52714e",
                  class: "notation-effects",
                  "pointer-events": "none",
                },
                labels.join(" "),
              ),
            );
          // The transport reaches each glyph at its onset, including tuplets.
          anchors.set(segment.beat, x);
          const stack = Math.max(0, pitches.length - 1) * chordStep;
          const glow = pitches.length
            ? svgElement("rect", {
                class: "notation-note-glow",
                "data-hand": hand,
                x: x - 14,
                y: baseY - stack - 28 - rise,
                width: 28,
                height: stack + 42 + rise,
                rx: 10,
                visibility: "hidden",
              })
            : null;
          if (glow) group.append(glow);
          const hit = svgElement("rect", {
            x: edge(partIndex),
            y: baseY - stack - 32 - rise,
            width: edge(partIndex + 1) - edge(partIndex),
            height: stack + lift + 57 + rise,
            rx: 4,
          });
          group.append(hit);
          info.hits.push({ ...seekable(hit, segment), glow });
          const event = {
            x,
            pitches: [],
            beat: segment.beat,
            duration: segment.duration,
            rhythm: segment.rhythm,
          };
          // Join adjacent short values within a beat without bridging a rest,
          // tuplets, or chords whose pitch stacks differ.
          const beams = [];
          const join =
            previous &&
            pitches.length &&
            pitches.length === previous.size &&
            lift === previous.lift &&
            groupAt(segment.beat) === groupAt(previous.beat) &&
            !descriptorTuplets(engraving).length &&
            !previous.tuplet;
          events[hand].push(event);
          measureEvents.push(event);
          (pitches.length ? pitches : [null]).forEach((note, j) => {
            const y = baseY - j * chordStep,
              p = note ? numberedPitch(note.midi, key, note.pitch) : null;
            group.append(
              svgElement(
                "text",
                {
                  x,
                  y: enlarged ? y + 1 : y,
                  class: `notation-pitch${note ? "" : " notation-rest"}`,
                  ...digitStyle,
                  "text-anchor": "middle",
                },
                p ? String(p.degree) : "0",
              ),
            );
            const finger = note && fingerAt(note, segment.beat);
            if (finger)
              group.append(
                svgElement(
                  "text",
                  {
                    x: x + (enlarged ? 12 : 10),
                    y: y - 23 - digitRise,
                    "text-anchor": "middle",
                    class: "notation-fingering",
                    "font-family": "Arial,sans-serif",
                    "font-size": 10,
                    fill: "#263b35",
                    "data-note-id": note.id,
                    "data-finger": finger.finger,
                    "data-source": finger.source,
                    "aria-hidden": "true",
                    "pointer-events": "none",
                  },
                  String(finger.finger),
                ),
              );
            if (p?.accidental)
              group.append(
                svgElement(
                  "text",
                  {
                    x: x - (enlarged ? 10 : 8),
                    y: y - 6 - digitRise / 2,
                    "text-anchor": "end",
                    "font-size": enlarged ? 19 : 16,
                    class: "notation-pitch",
                  },
                  symbol(p.accidental),
                ),
              );
            const underlineCount = strokes(engraving);
            if (p?.octave)
              for (let k = 0; k < Math.min(4, Math.abs(p.octave)); k++)
                group.append(
                  svgElement("circle", {
                    cx: x,
                    cy:
                      p.octave > 0
                        ? y - 24 - digitRise - k * 5
                        : y + 7 + underlineCount * 4 + k * 5,
                    r: digitRise ? 1.95 : 1.45,
                    fill: "#263b35",
                    "pointer-events": "none",
                  }),
                );
            beams[j] = [];
            for (let k = 0; k < underlineCount; k++) {
              const prior = join && previous.beams[j]?.[k];
              if (prior) prior.setAttribute("x2", x - 8);
              const line = svgElement("line", {
                class: "notation-underline",
                x1: x - 8,
                x2: x + 8,
                y1: y + 4 + k * 4,
                y2: y + 4 + k * 4,
                stroke: "#263b35",
                "stroke-width": digitRise ? 2 : 1.5,
                "pointer-events": "none",
              });
              beams[j].push(line);
              group.append(line);
            }
            for (let dot = 0; dot < written.dots; dot++)
              group.append(
                svgElement("circle", {
                  cx:
                    xAtBeat(
                      segment.beat +
                        ((written.length - 1) * segment.duration) /
                          engraving.printedBeats,
                    ) +
                    (enlarged ? 14 : 13) +
                    dot * 5,
                  cy: y - 8,
                  r: 1.8,
                  fill: "#263b35",
                  "pointer-events": "none",
                  class: "notation-duration-dot",
                }),
              );
            for (let k = 1; k < written.length; k++)
              group.append(
                svgElement(
                  "text",
                  {
                    x: xAtBeat(
                      segment.beat +
                        (k * segment.duration) / engraving.printedBeats,
                    ),
                    y,
                    class: note
                      ? "notation-pitch"
                      : "notation-pitch notation-rest",
                    ...(note ? { "font-size": 18 } : digitStyle),
                    "text-anchor": "middle",
                  },
                  note ? "—" : "0",
                ),
              );
            if (showNoteNames && note)
              group.append(
                svgElement(
                  "text",
                  {
                    x,
                    y: y + 37,
                    "font-size": 9,
                    "text-anchor": "middle",
                    fill: "#536c60",
                    "pointer-events": "none",
                  },
                  midiName(note.midi, key < 0),
                ),
              );
            if (note) event.pitches.push({ ...note, y: y - rise });
          });
          previous = {
            beat: segment.beat,
            size: pitches.length,
            lift,
            beams,
            tuplet: descriptorTuplets(engraving).length,
          };
        }
        for (const plan of notationTupletPlans(measureEvents)) {
          const { indices, actual, normal, level } = plan;
          const label =
            actual === 3 && normal === 2 ? "3" : `${actual}:${normal}`;
          const first = measureEvents[indices[0]],
            last = measureEvents[indices.at(-1)],
            y = baseline - chordHeight - 39 - rise - level * 17;
          const bracket = svgElement("g", {
            class: "notation-tuplet",
            "aria-label": `${actual}比${normal}连音，可含音符与休止符`,
            "pointer-events": "none",
          });
          bracket.append(
            svgElement("path", {
              d: `M ${first.x - 9} ${y + 5} V ${y} H ${last.x + 9} V ${y + 5}`,
              fill: "none",
              stroke: "#637c68",
              "stroke-width": 1,
            }),
          );
          bracket.append(
            svgElement("rect", {
              x: (first.x + last.x) / 2 - label.length * 4,
              y: y - 7,
              width: label.length * 8,
              height: 13,
              fill: "#fff",
            }),
          );
          bracket.append(
            svgElement(
              "text",
              {
                x: (first.x + last.x) / 2,
                y: y + 4,
                "text-anchor": "middle",
                "font-size": 13,
                fill: "#46644f",
              },
              label,
            ),
          );
          group.append(bracket);
        }
      }
      info.anchors = [...anchors]
        .sort(([a], [b]) => a - b)
        .map(([beat, x]) => ({ beat, x }));
      info.anchors.push({ beat: info.end, x: info.endX - 2 });
    }
    for (const [row, hand] of numberedHands.entries())
      svg.append(
        svgElement(
          "text",
          {
            x: system.bars[0].x + 4,
            y: baselines[row] - 5,
            "data-hand": hand,
            "font-size": 11,
            fill: "#8c978d",
            class: "notation-row-label",
          },
          handLabel(hand),
        ),
      );
    drawNumberedTies(events.right, svg, system);
    drawNumberedTies(events.left, svg, system);
    system.cursor = svgElement("line", {
      x1: 0,
      x2: 0,
      y1: 22,
      y2: height - 15,
      class: "notation-cursor",
    });
    svg.insertBefore(system.cursor, svg.firstChild);
  }
  function drawRoll(system) {
    const { low, high, height } = system.dimensions;
    const svg = svgElement("svg", {
      viewBox: `0 0 ${system.width} ${height}`,
      "aria-label": `第 ${system.firstMeasure + 1} 至 ${system.lastMeasure + 1} 小节钢琴卷帘`,
    });
    system.host.append(svg);
    const top = 26,
      row = 9;
    for (const info of system.bars) {
      const group = svgElement("g");
      svg.append(group);
      prepareMeasure(info, group, height);
      const x0 = info.x + (info === system.bars[0] ? 43 : 8),
        x1 = info.endX - 5,
        span = x1 - x0;
      info.anchors = [
        { beat: info.start, x: x0 },
        { beat: info.end, x: x1 },
      ];
      for (let midi = low; midi <= high; midi++) {
        const y = top + (high - midi) * row;
        group.append(
          svgElement("rect", {
            x: x0,
            y,
            width: span,
            height: row,
            fill: [1, 3, 6, 8, 10].includes(midi % 12) ? "#edf1ed" : "#fafbf7",
            "pointer-events": "none",
          }),
        );
        if (midi % 12 === 0 && info === system.bars[0])
          group.append(
            svgElement(
              "text",
              {
                x: info.x + 3,
                y: y + 8,
                "font-size": 8,
                fill: "#7d8a80",
                "pointer-events": "none",
              },
              midiName(midi),
            ),
          );
      }
      for (let beat = 0; beat < info.length - 1e-7; beat++)
        group.append(
          svgElement("line", {
            x1: x0 + (beat / info.length) * span,
            x2: x0 + (beat / info.length) * span,
            y1: top,
            y2: height - 23,
            stroke: "#d7dfd6",
            "stroke-width": 0.7,
            "pointer-events": "none",
          }),
        );
      group.append(
        svgElement("line", {
          x1: info.endX,
          x2: info.endX,
          y1: top,
          y2: height - 23,
          class: "notation-barline",
        }),
      );
      for (const n of sounding.filter(
        (n) =>
          n.beat < info.end - 1e-7 && n.beat + n.duration > info.start + 1e-7,
      )) {
        const start = Math.max(n.beat, info.start),
          end = Math.min(n.beat + n.duration, info.end);
        const rect = svgElement("rect", {
          x: x0 + ((start - info.start) / info.length) * span,
          y: top + (high - n.midi) * row + 0.8,
          width: Math.max(1, ((end - start) / info.length) * span),
          height: 7.4,
          rx: 1.8,
          class: "notation-roll-note",
          "data-note-id": n.id,
          "data-midi": n.midi,
          "data-hand": n.hand,
          "data-start": n.beat,
          "data-duration": n.duration,
          style: `fill:${n.hand === "right" ? "#549b77" : "#6594ba"};fill-opacity:.9`,
        });
        group.append(rect);
        info.hits.push(
          seekable(rect, {
            beat: n.beat,
            duration: n.duration,
            notes: n.sourceIds.map(
              (id) => score.notes.find((p) => p.id === id) || n,
            ),
          }),
        );
      }
    }
    system.cursor = svgElement("line", {
      x1: 0,
      x2: 0,
      y1: top,
      y2: height - 22,
      class: "notation-cursor",
    });
    svg.append(system.cursor);
  }
  function update(system) {
    if (!system?.drawn) return;
    const activeIndex = Math.min(
      measureCount - 1,
      scoreMeasureIndex(score, beatNow),
    );
    let activeInfo;
    for (const info of system.bars) {
      const active =
        info.index === activeIndex && beatNow < score.durationBeats;
      info.group?.classList.toggle("is-current", active);
      for (const hit of info.hits) {
        const playing =
          active &&
          hit.notes.length > 0 &&
          beatNow >= hit.beat - 0.0001 &&
          beatNow < hit.end - 0.0001;
        if (hit.active === playing) continue;
        hit.active = playing;
        hit.rect.classList.toggle("is-active", playing);
        hit.glow?.setAttribute("visibility", playing ? "visible" : "hidden");
      }
      if (active) activeInfo = info;
    }
    if (system.cursor) {
      system.cursor.style.opacity = activeInfo ? "1" : "0";
      if (activeInfo?.anchors.length) {
        const anchors = activeInfo.anchors;
        let a = anchors[0],
          b = anchors.at(-1);
        for (let i = 0; i < anchors.length - 1; i++)
          if (beatNow >= anchors[i].beat && beatNow < anchors[i + 1].beat) {
            a = anchors[i];
            b = anchors[i + 1];
            break;
          }
        const ratio = Math.max(
            0,
            Math.min(1, (beatNow - a.beat) / (b.beat - a.beat || 1)),
          ),
          x = a.x + (b.x - a.x) * ratio;
        system.cursor.setAttribute("x1", x);
        system.cursor.setAttribute("x2", x);
        if (system.row && options.autoScroll !== false) followRow(system, x);
      }
    }
    if (system.row && !activeInfo && system.rowTarget && !followHeld()) {
      // Left behind by playback: start from the first beat on the next reading.
      system.rowTarget = 0;
      system.row.scrollTo({ left: 0, behavior: "auto" });
    }
  }
  function followRow(system, x) {
    if (followHeld()) return;
    const view = system.viewWidth,
      px = (x / system.width) * system.displayWidth,
      left = system.row.scrollLeft;
    if (px <= left + view * 0.72 && px >= left + view * 0.06) return;
    const target = Math.max(
      0,
      Math.min(system.displayWidth - view, px - view * 0.22),
    );
    // A smooth scroll is still on its way; only a clearly new target restarts it.
    if (Math.abs(target - (system.rowTarget ?? -1e9)) < view * 0.2) return;
    system.rowTarget = target;
    system.row.scrollTo({ left: target, behavior: scrollBehavior() });
  }
  // Engrave at most one system per frame, so a fast swipe never waits on a
  // batch of systems entering the viewport together.
  function queuePaint(system) {
    if (!system || system.drawn) return;
    if (typeof requestAnimationFrame !== "function") return paint(system);
    paintQueue.add(system);
    if (!paintFrame) paintFrame = requestAnimationFrame(drainPaint);
  }
  function drainPaint() {
    paintFrame = 0;
    if (destroyed) return;
    const next = paintQueue.values().next().value;
    if (!next) return;
    paintQueue.delete(next);
    paint(next);
    if (paintQueue.size) paintFrame = requestAnimationFrame(drainPaint);
  }
  function contentWidth() {
    let padding = 0;
    try {
      const style = getComputedStyle(container);
      padding =
        (parseFloat(style.paddingLeft) || 0) +
        (parseFloat(style.paddingRight) || 0);
    } catch {
      /* Without computed styles the host width is the content width. */
    }
    return Math.max(240, Math.floor((container.clientWidth || 800) - padding));
  }
  // Remember the reader's place *before* the width changes. By the time the
  // resize observer fires, SVGs have already stretched to the new paper, and
  // the old scroll offset may now point at a completely different measure.
  function pageAnchor(page) {
    if (currentIndex >= 0 && Math.floor(currentIndex / pageSize) === page)
      return currentIndex === 0
        ? { start: true }
        : { measure: currentIndex, center: 0.5 };
    return page === 0
      ? { start: true }
      : { measure: page * pageSize, ratio: 0 };
  }
  function captureAnchor() {
    if (!systems.length || !container.getBoundingClientRect) return null;
    if (pageSize) return pageAnchor(turningPage ? pageIndex : visiblePage());
    const atStart = container.scrollTop <= 0;
    if (atStart && currentIndex <= 0) return { start: true };
    const { top, bottom, height } = container.getBoundingClientRect();
    const cursor = measures[currentIndex]?.system.host.getBoundingClientRect();
    if (cursor && height && options.autoScroll !== false) {
      const center = (cursor.top + cursor.bottom) / 2;
      if (center >= top && center <= bottom)
        return {
          measure: currentIndex,
          center: (center - top) / height,
          atStart,
        };
    }
    if (atStart) return { start: true };
    // A manual page turn must survive rotation even if playback is elsewhere.
    let low = 0,
      high = systems.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (systems[mid].host.getBoundingClientRect().bottom > top + 1)
        high = mid;
      else low = mid + 1;
    }
    const system = systems[low];
    const box = system.host.getBoundingClientRect();
    return {
      measure: system.firstMeasure,
      ratio: box.height ? (top - box.top) / box.height : 0,
    };
  }
  function rememberPosition() {
    if (
      destroyed ||
      pinch ||
      measuredWidth !== container.clientWidth ||
      (pageSize && measuredHeight !== container.clientHeight)
    )
      return;
    // Keep the destination through intermediate scroll events. On WebKit
    // the first event can precede the keyboard's first resize notification.
    if (pageSize && turningPage) {
      if (Math.abs(container.scrollTop - pageIndex * measuredHeight) > 1)
        return;
      turningPage = false;
    }
    if (pageSize && pageIndex !== visiblePage()) {
      pageIndex = visiblePage();
      options.onPageChange(pageIndex, pageCount);
    }
    readingPosition = captureAnchor();
  }
  function restoreAnchor(anchor) {
    if (pageSize) {
      showPage(Math.floor((anchor?.measure ?? 0) / pageSize));
      return;
    }
    if (anchor?.start) {
      container.scrollTop = 0;
      return;
    }
    const system = anchor && measures[anchor.measure]?.system;
    if (!system) return;
    if (anchor.atStart) container.scrollTop = 0;
    const box = system.host.getBoundingClientRect(),
      paper = container.getBoundingClientRect();
    if (anchor.atStart && box.top >= paper.top && box.bottom <= paper.bottom)
      return;
    const space = paper.height - box.height;
    const offset =
      anchor.center === undefined
        ? -anchor.ratio * box.height
        : space < 24
          ? space / 2
          : Math.min(
              space - 12,
              Math.max(12, anchor.center * paper.height - box.height / 2),
            );
    container.scrollTop += box.top - paper.top - offset;
    paint(system);
  }
  function paint(system) {
    if (!system || system.drawn || destroyed) return;
    if (mode === "staff" && !staff) {
      system.pending = true;
      return;
    }
    visibilityObserver?.unobserve?.(system.host);
    paintQueue.delete(system);
    system.drawn = true;
    try {
      if (system.layoutError) throw system.layoutError;
      mode === "roll"
        ? drawRoll(system)
        : mode === "numbered"
          ? drawNumbered(system)
          : drawStaff(system);
    } catch (error) {
      system.host.replaceChildren();
      const message = document.createElement("p");
      message.className = "notation-error";
      message.textContent = `此行暂不能准确排版，可切换钢琴卷帘查看全部音符和精确时值。${error.message}`;
      system.host.append(message);
      console.error("Score engraving failed:", error);
    }
    system.host.style.minHeight = "0";
    update(system);
  }
  function sizeSystem(system) {
    const { host } = system;
    if (pageSize) return;
    host.style.aspectRatio = `${system.width} / ${system.dimensions.height}`;
    if (!scrollable || layoutWidth / system.width >= MIN_FIT) return;
    system.displayWidth = Math.ceil(system.width * MIN_FIT * zoom);
    host.style.width = `${system.displayWidth}px`;
    if (!system.row) {
      const row = document.createElement("div");
      row.className = "notation-row";
      host.replaceWith(row);
      row.append(host);
      system.row = row;
    }
  }
  function rebuild() {
    if (destroyed) return;
    visibilityObserver?.disconnect();
    paintQueue.clear();
    const perLine = tabletLineCount();
    turningPage = false;
    pageSize = perLine * SYSTEMS_PER_PAGE;
    pageCount = pageSize ? Math.ceil(measureCount / pageSize) : 0;
    pageIndex = Math.max(0, Math.min(pageIndex, pageCount - 1));
    options.onPageChange?.(pageIndex, pageCount);
    measuredWidth = container.clientWidth || 0;
    measuredHeight = container.clientHeight || 0;
    if (pageSize)
      systemsHost.style.setProperty(
        "--notation-page-height",
        measuredHeight + "px",
      );
    const available = scrollable
      ? contentWidth()
      : Math.max(240, Math.floor(container.clientWidth || 800));
    // Zoom changes how much music fits a row, not only how large it is drawn.
    layoutWidth = scrollable
      ? Math.max(240, Math.floor(available / zoom))
      : available;
    systems = planSystems(score, layoutWidth, mode, {
      compact: scrollable && (layoutWidth < 560 || !!pageSize),
      numberedWidth: (index) => columns(index).width,
      measuresPerLine: perLine,
    });
    measures = [];
    systemsHost.replaceChildren();
    visibilityObserver =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const system = systems[Number(entry.target.dataset.system)];
                if (system?.host !== entry.target) continue;
                if (entry.isIntersecting) queuePaint(system);
                else paintQueue.delete(system);
              }
            },
            // The paper scrolls inside a clipped column. Expanding only the
            // page viewport cannot preload the systems just below that clip.
            scrollable
              ? { root: container, rootMargin: "420px 0px 720px" }
              : { rootMargin: "700px" },
          )
        : null;
    for (const system of systems) {
      try {
        system.dimensions = systemDimensions(system);
      } catch (error) {
        system.dimensions = { height: mode === "staff" ? 243 : 230 };
        system.layoutError = error;
      }
    }
    let page, pageWidth;
    for (const system of systems) {
      // Reserve the real SVG ratio before lazy drawing. Otherwise ledger lines
      // and chords change earlier systems' heights after following a later bar.
      const host = document.createElement("div");
      host.className = "notation-system";
      host.dataset.system = system.index;
      host.dataset.firstMeasure = system.firstMeasure;
      host.dataset.lastMeasure = system.lastMeasure;
      system.host = host;
      system.drawn = false;
      system.cursor = null;
      system.row = null;
      system.rowTarget = 0;
      system.viewWidth = available;
      if (pageSize) {
        if (system.index % SYSTEMS_PER_PAGE === 0) {
          const number = Math.floor(system.index / SYSTEMS_PER_PAGE);
          page = document.createElement("div");
          page.className = "notation-page";
          page.dataset.page = number;
          page.setAttribute("role", "group");
          page.setAttribute(
            "aria-label",
            `第 ${number + 1} 页，第 ${number * pageSize + 1} 至 ${Math.min(measureCount, (number + 1) * pageSize)} 小节`,
          );
          page.style.gap = page.style.paddingBlock = PAGE_GAP + "px";
          // Extra chord voices and ledger lines need vertical room. Share a
          // single scale across the page so a tall system keeps its note size.
          const heights = Array.from(
            { length: SYSTEMS_PER_PAGE },
            (_, offset) =>
              systems[system.index + offset]?.dimensions.height ??
              (mode === "staff" ? 219 : numberedHands.length > 1 ? 169 : 100),
          );
          const musicHeight = Math.max(
            1,
            measuredHeight - PAGE_GAP * (SYSTEMS_PER_PAGE + 1),
          );
          pageWidth = Math.max(
            layoutWidth,
            Math.ceil(
              (available * heights.reduce((a, b) => a + b, 0)) / musicHeight,
            ),
          );
          page.style.gridTemplateRows = heights
            .map((h) => `minmax(0, ${h}fr)`)
            .join(" ");
          systemsHost.append(page);
        }
        // Keep a short closing line left aligned, with the same allowance
        // for its clef / hand labels as a full line.
        const margin = mode === "numbered" ? 8 : 16;
        const prefix = system.bars[0].prefix + 2 * margin;
        const width =
          prefix + ((pageWidth - prefix) * system.bars.length) / perLine;
        if (mode === "numbered" && system.width > pageWidth) {
          system.compactColumns = true;
          for (const bar of system.bars)
            bar.weight = columns(bar.index, true).width;
        }
        spaceSystem(system, width, margin);
        // At less than half scale the 25-unit digits would drop below
        // 12.5 CSS px. Only use wider glyphs with the full inter-note gap.
        if (
          mode === "numbered" &&
          !system.compactColumns &&
          pageWidth > available * 2
        ) {
          system.enlargeDigits = true;
          host.classList.add("large-digits");
        }
        // The tightest single-note runs can have more than 90 onsets per
        // line. Use spare vertical room, retaining the original x positions.
        if (
          system.compactColumns &&
          system.width > Math.max(pageWidth * 1.4, available * 1.75) &&
          !hasEffects &&
          !showNoteNames &&
          system.dimensions.rows.every((row) => !row.chordHeight)
        ) {
          system.tallDigits = true;
          host.classList.add("tall-digits");
          const dimensions = system.dimensions;
          dimensions.baselines = dimensions.baselines.map(
            (y, i) => y + 16 + i * 32,
          );
          dimensions.height += 24 + (dimensions.rows.length - 1) * 32;
        }
        if (system.width < pageWidth)
          host.style.width = `${(100 * system.width) / pageWidth}%`;
        page.append(host);
      } else systemsHost.append(host);
      sizeSystem(system);
      for (const info of system.bars) {
        info.system = system;
        info.group = null;
        info.hits = [];
        info.anchors = [];
        measures[info.index] = info;
      }
      if (
        options.renderAll ||
        (!pageSize && system.index < (scrollable ? 1 : 3)) ||
        !visibilityObserver
      )
        paint(system);
      else visibilityObserver.observe(host);
    }
    if (pageSize) paintPage(pageIndex);
    const index = Math.min(measureCount - 1, scoreMeasureIndex(score, beatNow));
    paint(measures[index]?.system);
    update(measures[index]?.system);
    // A scrollbar or window resize can rebuild the layout after the first seek.
    // Follow the new system, rather than retaining a target in the removed DOM.
    // A readable-size layout restores the reader's own place instead.
    if (!scrollable && currentIndex >= 0 && options.autoScroll !== false)
      follow(measures[index]);
  }
  function relayout() {
    const anchor = scrollable ? (readingPosition ?? captureAnchor()) : null;
    if (
      Math.abs(container.clientWidth - measuredWidth) >= 8 ||
      tabletLineCount() * SYSTEMS_PER_PAGE !== pageSize ||
      (pageSize && measuredHeight !== container.clientHeight)
    ) {
      rebuild();
      restoreAnchor(anchor);
    } else {
      // Unfolding the piano keyboard can hide the active row even though
      // the width and line breaks are unchanged. Never engrave again for it.
      const height = container.clientHeight;
      if (height < measuredHeight && anchor?.center !== undefined) {
        const paper = container.getBoundingClientRect();
        const row =
          measures[anchor.measure]?.system.host.getBoundingClientRect();
        if (row && row.bottom > paper.bottom) restoreAnchor(anchor);
      }
      measuredHeight = height;
    }
    if (scrollable) rememberPosition();
  }
  function follow(info) {
    cancelAnimationFrame(scrollFrame);
    followIndex = info.index;
    scrollFrame = requestAnimationFrame(() => {
      // Look the bar up again: a rebuild may have replaced its system.
      const info = measures[followIndex];
      if (destroyed || !info || followHeld()) return;
      if (pageSize) {
        const next = Math.floor(info.index / pageSize);
        if (pageIndex !== next || next !== visiblePage()) showPage(next);
        return;
      }
      const bounds = info.system.host.getBoundingClientRect(),
        viewport = container.getBoundingClientRect();
      if (
        bounds.top < viewport.top + 14 ||
        bounds.bottom > viewport.bottom - 14
      )
        container.scrollTo({
          top: Math.max(
            0,
            container.scrollTop +
              bounds.top -
              viewport.top -
              Math.max(12, (container.clientHeight - bounds.height) / 2),
          ),
          behavior: scrollBehavior(),
        });
    });
  }
  rebuild();
  function waitForStaff() {
    const status = document.createElement("div");
    status.className = "staff-pending";
    status.setAttribute("role", "status");
    status.textContent = "正在加载五线谱…";
    systemsHost.before(status);
    root.setAttribute("aria-busy", "true");
    fontsReady
      .then(() => {
        status.remove();
        root.removeAttribute("aria-busy");
        if (!destroyed && pageSize) paintPage(pageIndex);
        if (!destroyed)
          for (const system of systems)
            if (system.pending) {
              if (
                scrollable &&
                visibilityObserver &&
                system !== measures[scoreMeasureIndex(score, beatNow)]?.system
              )
                queuePaint(system);
              else paint(system);
            }
      })
      .catch(() => {
        if (destroyed) return;
        status.remove();
        root.removeAttribute("aria-busy");
        // Leave the pending systems intact so a retry retains the recording,
        // corrections and current playhead. A resize must not clear the error.
        const message = document.createElement("div");
        message.className = "notation-error staff-retry";
        message.setAttribute("role", "alert");
        message.textContent = "五线谱加载失败，请检查网络或切换简谱。";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "button secondary";
        retry.textContent = "重试";
        retry.onclick = () => {
          if (destroyed) return;
          message.remove();
          systemsHost.style.removeProperty("display");
          waitForStaff();
          container.focus({ preventScroll: true });
        };
        message.append(retry);
        systemsHost.style.display = "none";
        root.append(message);
      });
  }
  if (mode === "staff" && !staff) waitForStaff();
  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          clearTimeout(resizeTimer);
          // Resize all four cells together during the piano's opening
          // animation. Re-engrave only after the panel has settled.
          syncPageHeight();
          if (
            destroyed ||
            (tabletLineCount() * SYSTEMS_PER_PAGE === pageSize &&
              Math.abs(container.clientWidth - measuredWidth) < 8 &&
              (!scrollable ||
                Math.abs(container.clientHeight - measuredHeight) <
                  (pageSize ? 1 : 8)))
          )
            return;
          // Let the sidebar finish moving before re-engraving the paper.
          resizeTimer = setTimeout(relayout, scrollable ? 80 : 0);
        })
      : null;
  resizeObserver?.observe(container);
  const beforePrint = () => {
    if (Math.abs(container.clientWidth - measuredWidth) >= 8) rebuild();
    for (const system of systems) paint(system);
  };
  window.addEventListener("beforeprint", beforePrint);
  function setZoom(value, notify = false) {
    const next = Math.round(clampNotationZoom(value) * 100) / 100;
    if (destroyed || !scrollable || Math.abs(next - zoom) < 0.001) return zoom;
    cancelAnimationFrame(scrollFrame);
    let anchor = captureAnchor();
    // Magnification reflows lines across page boundaries. Keep the original
    // page until the reader deliberately moves through the enlarged score.
    if (pageSize && next > 1) magnifiedAnchor = anchor;
    if (next <= 1 && magnifiedAnchor) {
      anchor = magnifiedAnchor;
      magnifiedAnchor = null;
    }
    zoom = next;
    rebuild();
    restoreAnchor(anchor);
    rememberPosition();
    if (notify) options.onZoom?.(zoom);
    return zoom;
  }
  // Touch handling. The browser keeps one-finger panning (touch-action); two
  // fingers resize the score itself instead of zooming the whole page.
  const span = (touches) =>
    Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY,
    );
  const endPinch = (commit) => {
    if (!pinch) return;
    const target = pinch.zoom * pinch.ratio;
    pinch = null;
    systemsHost.classList.remove("is-pinching");
    systemsHost.style.transform = "";
    systemsHost.style.transformOrigin = "";
    if (commit) setZoom(Math.round(target * 20) / 20, true);
  };
  // Holds are timed, never a "finger is down" flag: a touch that ends on an
  // element a new layout has removed sends no touchend this far up.
  const onTouchStart = (event) => {
    turningPage = false;
    holdFollow(3500);
    if (pinch?.done) endPinch(true);
    if (event.touches.length === 2) {
      const box = systemsHost.getBoundingClientRect();
      pinch = { zoom, start: span(event.touches) || 1, ratio: 1 };
      systemsHost.classList.add("is-pinching");
      systemsHost.style.transformOrigin = `${(event.touches[0].clientX + event.touches[1].clientX) / 2 - box.left}px ${(event.touches[0].clientY + event.touches[1].clientY) / 2 - box.top}px`;
    } else if (event.touches.length > 2) endPinch(false);
  };
  const onTouchMove = (event) => {
    holdFollow(3500);
    if (!pinch && event.touches.length === 1) magnifiedAnchor = null;
    if (!pinch || pinch.done || event.touches.length !== 2) return;
    if (event.cancelable) event.preventDefault();
    pinch.ratio = Math.max(
      ZOOM_MIN / pinch.zoom,
      Math.min(ZOOM_MAX / pinch.zoom, span(event.touches) / pinch.start),
    );
    systemsHost.style.transform = `scale(${pinch.ratio})`;
  };
  const onTouchEnd = (event) => {
    holdFollow(2500);
    if (!pinch) return;
    // The new layout replaces the touched elements, so it waits for the last
    // finger; until then the preview stays at the size the pinch reached.
    if (event.touches.length) pinch.done = true;
    else endPinch(event.type !== "touchcancel" || pinch.done);
  };
  const onWheel = () => {
    turningPage = false;
    magnifiedAnchor = null;
    holdFollow(2500);
  };
  // Safari's own pinch events would zoom the page under the score.
  const onGesture = (event) => event.preventDefault();
  const listeners = scrollable
    ? [
        ["scroll", rememberPosition, { passive: true }],
        ["scrollend", settlePage, { passive: true }],
        ["touchstart", onTouchStart, { passive: true }],
        ["touchmove", onTouchMove, { passive: false }],
        ["touchend", onTouchEnd, { passive: true }],
        ["touchcancel", onTouchEnd, { passive: true }],
        ["wheel", onWheel, { passive: true }],
        ["gesturestart", onGesture, { passive: false }],
        ["gesturechange", onGesture, { passive: false }],
      ]
    : [];
  for (const [type, handler, config] of listeners)
    container.addEventListener(type, handler, config);
  return {
    setZoom,
    syncPageHeight,
    get paged() {
      return !!pageSize;
    },
    get firstPageMeasure() {
      return pageSize ? pageIndex * pageSize : undefined;
    },
    restorePage(measure) {
      if (!pageSize || !Number.isInteger(measure) || destroyed) return;
      cancelAnimationFrame(scrollFrame);
      showPage(Math.floor(measure / pageSize));
    },
    get zoom() {
      return zoom;
    },
    /** Scroll one screen of music, as a page-turn pedal or key expects. */
    turnPage(direction) {
      if (destroyed) return;
      magnifiedAnchor = null;
      holdFollow(4000);
      if (pageSize) {
        showPage(pageIndex + Math.sign(direction), true);
        return;
      }
      container.scrollBy({
        top: direction * Math.max(120, container.clientHeight * 0.82),
        behavior: scrollBehavior(),
      });
    },
    getEditLayout() {
      return systems
        .filter((system) => system.svg && system.editBars)
        .map((system) => ({
          svg: system.svg,
          width: system.width,
          height: system.dimensions.height,
          bars: system.editBars,
          notes: system.editNotes,
        }));
    },
    setBeat(beat, { reveal = false } = {}) {
      if (destroyed) return;
      beatNow = Math.max(0, Math.min(score.durationBeats, Number(beat) || 0));
      const index = Math.min(
          measureCount - 1,
          scoreMeasureIndex(score, beatNow),
        ),
        // Before the first explicit seek, rebuild has painted beat zero.
        previous = measures[Math.max(0, currentIndex)],
        info = measures[index];
      if (previous && previous.system !== info.system) update(previous.system);
      paint(info.system);
      update(info.system);
      if (reveal) followHold = 0;
      const moved = reveal || index !== currentIndex;
      if (
        magnifiedAnchor &&
        (reveal || (moved && options.autoScroll !== false && !followHeld()))
      )
        magnifiedAnchor = { measure: index, center: 0.5 };
      currentIndex = index;
      if (reveal && pageSize && options.autoScroll !== false) {
        // A mode switch in the same frame reads firstPageMeasure immediately.
        // Commit an explicit seek before the old renderer can be destroyed.
        cancelAnimationFrame(scrollFrame);
        const target = Math.floor(index / pageSize);
        if (turningPage || target !== pageIndex || target !== visiblePage())
          showPage(target);
        else readingPosition = pageAnchor(target);
        return;
      }
      if (moved && options.autoScroll !== false) {
        if (scrollable) rememberPosition();
        follow(info);
      }
    },
    destroy() {
      destroyed = true;
      clearTimeout(resizeTimer);
      cancelAnimationFrame(scrollFrame);
      if (paintFrame) cancelAnimationFrame(paintFrame);
      paintQueue.clear();
      for (const [type, handler, config] of listeners)
        container.removeEventListener(type, handler, config);
      visibilityObserver?.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("beforeprint", beforePrint);
      root.remove();
    },
  };
}
