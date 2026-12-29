import "./viewport.js";
import "./score-workbench.css";
import { createAccountClient, createHostedLibrary } from "./accounts/client.js";
import { createAudioWorkspace } from "./audio-workspace.js";
import { createSearchWorkspace } from "./search-workspace.js";
import { createScoreOutput, practiceTitle } from "./score-output.js";
import { readScoreDocument, toPracticeScore } from "../lib/score-document.ts";
import { createLibraryPanel } from "./library-panel.js";
import { $, $$, esc, icon, refreshIcons, read, savePreference } from "./ui.js";
import { capabilities } from "./capabilities.js";
import { createApiClient } from "./api-client.js";
import { createLibraryClient, preserveOriginalFile } from "./library.js";
import { readDigitalScore } from "./accounts/digital-import.js";
import { createTaskVault } from "./task-vault.js";
import { createFullScoreClient } from "./full-score-client.js";
import { starterScore } from "../lib/starter-score.mjs";
import { isPublicScoreId } from "../lib/discovery-catalog.mjs";
import { assetURL, brandMarkURL } from "../lib/asset-url.mjs";
import {
  loadPublicScore,
  recordPublicScore,
  readFavourites,
  toggleFavourite,
  shortTitle,
  shortComposer,
} from "./public-scores.js";
import { showScoreDiscussion } from "./score-discussion.js";
import { signInHref } from "./accounts/sign-in.js";
import { transposeScore } from "../lib/score.mjs";
import { parseTempoInput } from "../lib/tempo.mjs";
import {
  createPracticeRenderer,
  fontsReady,
  NOTATION_ZOOM_STEPS,
  clampNotationZoom,
  isTabletScoreWindow,
} from "./notation.js";
import { createPracticeMemory } from "./practice-memory.js";
import { createPracticeSession } from "./practice-session.js";
import { deliverFile, toFile } from "./file-delivery.js";
import { tonalityLabel } from "../lib/score-arrangement.mjs";
import { renderSourceNotation } from "./source-notation.js";
import { createModal } from "./modal.js";
import { createImportFlows } from "./import-flows.js";
import { sourceMatchesScore, releasePracticeSource } from "./source-library.js";
import { PianoPlayer } from "./audio.js";
import {
  PIANO_INSTRUMENTS,
  DEFAULT_PIANO_INSTRUMENT,
} from "../lib/piano-voices.mjs";
import { mountPracticeLayout, practiceKeyboard } from "./practice-layout.js";
import {
  scoreSection,
  sectionInstruments,
  defaultInstrument,
  sectionKey,
} from "../lib/instrument-sections.mjs";
import { guitarStarterScore } from "../lib/guitar.mjs";
import { renderGuitarTab, guitarFretboard } from "./guitar-notation.js";
import "./style.css";
import "./practice-layout.css";
import "./guitar.css";
import "./search-discovery.css";
import "./score-shelf.css";
import "./audio-workspace.css";
import "./device-library.css";

const route = new URL(location.href).searchParams;
const hosted = capabilities.mode === "hosted";
let entryId = hosted ? route.get("entry") : null;
const publicId = route.get("score");
const requested = entryId !== null || publicId !== null;
const startupSection =
  route.get("view") === "audio" || route.has("import")
    ? "piano"
    : read("qinban-section", "piano") === "guitar"
      ? "guitar"
      : "piano";
const savedInstrument = read("qinban-instrument", DEFAULT_PIANO_INSTRUMENT);
const state = {
  section: startupSection,
  instrument: PIANO_INSTRUMENTS.some((preset) => preset.id === savedInstrument)
    ? savedInstrument
    : DEFAULT_PIANO_INSTRUMENT,
  instrumentInfo: { status: "idle", progress: 0 },
  view: "practice",
  publicId: null,
  opening: requested,
  mode: "staff",
  score: startupSection === "guitar" ? guitarStarterScore : starterScore,
  cloudScores: [],
  cloudLoaded: false,
  cloudError: "",
  cloudBusy: false,
  libraryTab: "local",
  status: null,
  tempo: 80,
  volume: 0.65,
  rightEnabled: true,
  leftEnabled: true,
  metronome: false,
  loopEnabled: false,
  loopStart: 0,
  loopEnd: 16,
  follow: true,
  zoom: clampNotationZoom(read("qinban-score-zoom", 1)),
  keepAwake: read("qinban-keep-awake", true) !== false,
  showFingering: read("qinban-show-fingering", true) !== false,
  warnings: [],
  renderer: null,
  sourceRecord: null,
  beat: 0,
  busy: false,
  abort: null,
  searchScope: "catalogue",
  searchQuery: "",
  searchResults: [],
  searchQueryPlan: null,
  searchNetwork: null,
  searchError: "",
  searching: false,
  searchAbort: null,
  searchFilter: "all",
  externalSearchUrl: "",
  searchProviders: [],
  searchSourcesCount: 0,
  searchLinks: [],
};
if (state.section === "guitar") state.instrument = defaultInstrument("guitar");
const lastSectionScores = new Map();
function keepSectionScore() {
  lastSectionScores.set(state.section, {
    score: state.score,
    revision: state.openRevision,
    publicScore: state.publicId,
    privateEntry: state.privateEntry,
  });
}
const sectionLabel = () => (state.section === "guitar" ? "吉他" : "钢琴");
function applySection(section) {
  const changed = state.section !== section;
  state.section = section;
  const selected = read(
    sectionKey("qinban-instrument", section),
    defaultInstrument(section),
  );
  state.instrument = sectionInstruments(section).some((p) => p.id === selected)
    ? selected
    : defaultInstrument(section);
  if (changed) {
    state.rightEnabled = true;
    state.leftEnabled = true;
    state.libraryTab = "local";
    state.cloudLibraryDraft = "";
    state.cloudLibraryQuery = "";
    state.discoveryLevel = "all";
    state.discoveryOriginal = false;
    state.discoveryLimit = 12;
    state.searchScope = "catalogue";
  }
  try {
    localStorage.setItem("qinban-section", JSON.stringify(section));
  } catch {}
  if (player.instrument !== state.instrument) {
    state.instrumentInfo = { status: "idle", progress: 0 };
    void player
      .setInstrument(state.instrument)
      .catch((error) => toast(error.message, true));
  }
}
function switchSection(section) {
  if (section === state.section) return;
  navigationEpoch++;
  const view = ["library", "search"].includes(state.view)
    ? state.view
    : "practice";
  keepSectionScore();
  const id =
    capabilities.mode === "hosted"
      ? null
      : read(sectionKey("qinban-active-score", section), null);
  const saved = scoreLibrary.records.find(
    (record) =>
      record.id === id &&
      record.summary &&
      scoreSection(record.summary) === section,
  );
  const previous = lastSectionScores.get(section);
  if (saved && !saved.score && previous?.score.id !== id) {
    player.pause();
    void openLibraryScore(id, view);
    return;
  }
  const score =
    previous?.score ||
    scoreLibrary.scores.find(
      (s) => s.id === id && scoreSection(s) === section,
    ) ||
    (section === "guitar" ? guitarStarterScore : starterScore);
  setScore(score, [], previous?.publicScore ? null : undefined, {
    view,
    revision: previous?.revision,
    publicScore: previous?.publicScore,
    privateEntry: previous?.privateEntry,
    rememberActive: !id || id === score.id,
  });
  if (view === "search" && !state.cloudLoaded) void syncCloudLibrary();
}
const player = new PianoPlayer({
  instrument: state.instrument,
  onInstrumentState: (info) => {
    state.instrumentInfo = info;
    queueMicrotask(refreshInstrumentUI);
  },
  onFrame: updateFrame,
  onStateChange: updatePlayback,
});
const beatPerMeasure = () =>
  (state.score.timeSignature[0] * 4) / state.score.timeSignature[1];
const practiceMeasureMap = () =>
  state.score.measureMap || originalNotation()?.measureMap;
const measureCount = () =>
  practiceMeasureMap()?.length ||
  Math.ceil(state.score.durationBeats / beatPerMeasure());
const measureStart = (index) =>
  practiceMeasureMap()?.[index]?.beat ?? index * beatPerMeasure();
const measureEnd = (index) => {
  const item = practiceMeasureMap()?.[index];
  return item
    ? item.beat + item.duration
    : Math.min(state.score.durationBeats, (index + 1) * beatPerMeasure());
};
function measureIndexAtBeat(beat) {
  const map = practiceMeasureMap();
  if (!map?.length)
    return Math.min(measureCount() - 1, Math.floor(beat / beatPerMeasure()));
  let low = 0,
    high = map.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1,
      item = map[middle];
    if (beat < item.beat) high = middle - 1;
    else if (beat >= item.beat + item.duration) low = middle + 1;
    else return middle;
  }
  return Math.max(0, Math.min(map.length - 1, low));
}
const durationText = (beats) => {
  let seconds = Math.round(player.timeAtBeat(beats));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};
function toast(text, error = false) {
  let area = $("#toast");
  if (!area) return;
  area.textContent = text;
  area.classList.toggle("error", error);
  area.classList.add("visible");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => area.classList.remove("visible"), 5000);
}
function configuration() {
  return {
    tempo: state.tempo,
    volume: state.volume,
    rightEnabled: state.rightEnabled,
    leftEnabled: state.leftEnabled,
    metronome: state.metronome,
    loopEnabled: state.loopEnabled,
    loopStart: state.loopStart,
    loopEnd: state.loopEnd,
  };
}
function originalNotation(score = state.score) {
  if (state.notationScore === score) return state.currentNotation;
  const notation = sourceMatchesScore(score, state.sourceRecord)
    ? state.sourceRecord.notation
    : null;
  if (score === state.score) {
    state.notationScore = score;
    state.currentNotation = notation;
  }
  return notation;
}
let sourceLoadEpoch = 0;
let pendingPracticeSource;
let navigationEpoch = 0;
async function openLibraryScore(id, view = "practice") {
  const epoch = ++navigationEpoch;
  const modalVersion = modalEpoch();
  const scoreVersion = sourceLoadEpoch;
  const current = () =>
    epoch === navigationEpoch &&
    scoreVersion === sourceLoadEpoch &&
    modalVersion === modalEpoch();
  const record = scoreLibrary.records.find((item) => item.id === id);
  if (!record) return;
  if (record.score) {
    setScore(record.score, [], undefined, { view });
    return;
  }
  const loading = setTimeout(() => {
    if (current()) toast("正在打开乐谱…");
  }, 250);
  try {
    const loaded = await scoreLibrary.loadPractice(id);
    if (current()) {
      setScore(loaded.score, loaded.warnings, undefined, {
        readSource: loaded.readSource,
        view,
      });
      if (view === "search" && !state.cloudLoaded) void syncCloudLibrary();
    }
  } catch (error) {
    if (current()) toast(error.message, true);
  } finally {
    clearTimeout(loading);
  }
}
function setScore(
  score,
  warnings = [],
  sourceRecord,
  {
    rememberActive = true,
    readSource,
    view = "practice",
    publicScore = null,
    privateEntry,
    mode = null,
    revision = scoreLibrary.revisionFor(score),
  } = {},
) {
  const epoch = ++sourceLoadEpoch;
  pendingPracticeSource = null;
  if ($("#modal-root")?.childElementCount) closeModal();
  if (epoch > 1) rememberPractice();
  player.stop();
  if (state.score?.id !== score.id) {
    releasePracticeSource(state.score.id);
    scoreLibrary.release(state.score.id);
  }
  keepSectionScore();
  applySection(scoreSection(score));
  state.document = readScoreDocument(score);
  state.score = toPracticeScore(state.document);
  // Start each piano piece as a full page on a tablet, even if the viewer
  // previously enlarged one particular passage on another device size.
  if (state.section === "piano" && isTabletScoreWindow(window)) state.zoom = 1;
  state.openRevision = revision;
  state.opening = false;
  state.publicId = publicScore;
  state.privateEntry =
    hosted && !publicScore
      ? privateEntry ||
        scoreLibrary.records.find((row) => row.id === score.id)?.entryId ||
        null
      : null;
  state.renderPractice = createPracticeRenderer(state.score);
  try {
    if (rememberActive && capabilities.mode !== "hosted")
      localStorage.setItem(
        sectionKey("qinban-active-score", state.section),
        JSON.stringify(state.score.id),
      );
  } catch {}
  state.sourceRecord = sourceRecord;
  state.notationScore = null;
  const preferred = read(
    sectionKey("qinban-mode", state.section),
    state.section === "guitar" ? "tab" : "staff",
  );
  const modes =
    state.section === "guitar"
      ? ["tab", "roll"]
      : ["staff", "numbered", "roll"];
  state.mode = modes.includes(mode)
    ? mode
    : modes.includes(preferred)
      ? preferred
      : modes[0];
  state.tempo = state.score.tempo;
  state.beat = 0;
  state.warnings = warnings;
  state.loopEnabled = false;
  state.loopStart = 0;
  state.loopEnd = measureEnd(Math.min(3, measureCount() - 1));
  // A returning player gets their practice tempo, loop and place back.
  const remembered = activeMemory().recall(state.score);
  if (remembered) {
    state.tempo = remembered.tempo;
    if (remembered.loopEnd > remembered.loopStart) {
      state.loopStart = remembered.loopStart;
      state.loopEnd = remembered.loopEnd;
    }
  }
  const initialLoopEnd = state.loopEnd;
  player.setScore(state.score);
  player.configure(configuration());
  if (remembered?.beat > 0) player.seek(remembered.beat);
  state.view = view;
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
  if (remembered?.beat > 0 && remembered.announce)
    toast(
      `已回到上次练到的第 ${measureIndexAtBeat(remembered.beat) + 1} 小节，按「回到开头」可从头开始。`,
    );
  if (sourceRecord === undefined) {
    const current = () => epoch === sourceLoadEpoch;
    pendingPracticeSource = readSource
      ? readSource(current)
      : loadAvailablePracticeSource(state.score, current);
    pendingPracticeSource
      .then((record) => {
        if (epoch !== sourceLoadEpoch || !record) return;
        state.sourceRecord = record;
        state.notationScore = null;
        if (!state.warnings.length && Array.isArray(record.warnings))
          state.warnings = [...record.warnings];
        if (
          !state.loopEnabled &&
          state.loopStart === 0 &&
          state.loopEnd === initialLoopEnd &&
          !remembered?.loopEnd
        ) {
          state.loopEnd = measureEnd(Math.min(3, measureCount() - 1));
          player.configure(configuration());
        }
        if (state.view === "practice") {
          if (
            originalNotation() &&
            !$('.notation-switch [data-mode="source"]')
          ) {
            $(".notation-switch").innerHTML = notationChoices();
            bindNotationModes();
          }
          const start = $("#loop-start"),
            end = $("#loop-end");
          start.max = end.max = measureCount();
          start.value = measureIndexAtBeat(state.loopStart) + 1;
          end.value =
            measureIndexAtBeat(Math.max(0, state.loopEnd - 0.00001)) + 1;
          updateFrame(state.beat);
        }
      })
      .catch((error) => {
        if (epoch === sourceLoadEpoch) toast(error.message, true);
      })
      .finally(() => {
        if (epoch === sourceLoadEpoch) pendingPracticeSource = null;
      });
  }
}

let disposePracticeLayout;
let leavingPage = false;
let warmUpTimer, warmUpFrame;
let warmUpGeneration = 0;
function cancelWarmUp() {
  warmUpGeneration++;
  clearTimeout(warmUpTimer);
  if (warmUpFrame != null) cancelAnimationFrame(warmUpFrame);
  warmUpTimer = warmUpFrame = undefined;
}
async function scheduleWarmUp() {
  cancelWarmUp();
  const generation = warmUpGeneration;
  const session = modalEpoch();
  // A failed or still-opening link has no playable score. Avoid creating an
  // audio context or competing with the initial sheet download on such pages.
  const canLoad = () =>
    generation === warmUpGeneration &&
    state.view === "practice" &&
    !state.opening &&
    !leavingPage &&
    !document.hidden &&
    !navigator.connection?.saveData &&
    modalEpoch() === session &&
    !$(".modal, dialog[open]") &&
    player.instrumentState.status === "idle";
  if (!canLoad()) return;
  // Let the visible staff finish engraving before the piano bank can take
  // bandwidth from its font. An explicit Play tap still takes precedence.
  if (state.mode === "staff") {
    try {
      await fontsReady;
    } catch {
      return;
    }
    if (!canLoad()) return;
  }
  // Opening an export or navigating back can outlive a delayed WebKit timer.
  // Wait for the next visible frame, then check the original view once more.
  warmUpTimer = setTimeout(() => {
    warmUpFrame = requestAnimationFrame(() => {
      if (canLoad()) void player.warmUp();
    });
  }, 750);
}
// Tabs share a document so an audio draft can survive a visit to practice.
// Refreshing or copying its address must still open the tab and score in view.
function syncAddress() {
  if (state.opening || leavingPage) return;
  const url = new URL(location.href);
  const query = url.searchParams;
  for (const key of ["entry", "score", "mode", "view", "comments", "import"])
    query.delete(key);
  entryId = state.view === "practice" ? state.privateEntry : null;
  if (state.view === "practice" && state.publicId) {
    query.set("score", state.publicId);
    query.set("mode", state.mode);
  } else if (entryId) query.set("entry", entryId);
  else query.set("view", state.view);
  if (url.href !== location.href)
    window.history.replaceState(window.history.state, "", url.href);
}
function render() {
  document.title = `琴伴 · ${state.view === "audio" ? "音频转谱" : state.view === "practice" ? shortTitle(state.score.title) : state.view === "library" ? "我的曲库" : "搜索乐谱"}`;
  disposePracticeLayout?.();
  if (state.mode === "source" && !originalNotation()) state.mode = "staff";
  syncAddress();
  stopLibraryPreview();
  if ($(".audio-page")) leaveAudio();
  state.renderer?.destroy();
  $("#app").innerHTML =
    `<div data-section="${state.section}" data-public="${!!state.publicId}" class="app-shell ${state.view === "practice" ? "has-practice" : ""}">
${state.view === "practice" ? '<div class="practice-header-panel practice-fold"><div>' : ""}<header id="app-header" class="app-header"><a class="brand" href="${assetURL("/")}" aria-label="琴伴首页"><img class="brand-symbol" src="${brandMarkURL}" width="34" height="34" alt=""><span>琴伴</span></a>
<div class="instrument-sections" role="group" aria-label="乐器分区"><button data-section="piano" aria-pressed="${state.section === "piano"}" class="${state.section === "piano" ? "selected" : ""}">${icon("piano")}钢琴</button><button data-section="guitar" aria-pressed="${state.section === "guitar"}" class="${state.section === "guitar" ? "selected" : ""}">${icon("guitar")}吉他</button></div>
<nav class="main-nav" aria-label="主导航"><button data-nav="practice" class="nav-tab ${state.view === "practice" ? "active" : ""}">${icon("music-2")}<span>练习室</span></button><button data-nav="library" class="nav-tab ${state.view === "library" ? "active" : ""}">${icon("book-open")}<span>我的曲库</span>${hosted ? "" : `<small>${availableScores().length}</small>`}</button><button data-nav="search" class="nav-tab ${state.view === "search" ? "active" : ""}">${icon("search")}<span>搜索</span></button>${state.section === "piano" ? `<button data-nav="audio" class="nav-tab ${state.view === "audio" ? "active" : ""}">${icon("audio-lines")}<span>音频转谱</span></button>` : ""}</nav>
<div class="header-actions">${state.publicId && state.view === "practice" ? `<button class="icon-button" data-favourite aria-pressed="${readFavourites().has(state.publicId)}" aria-label="${readFavourites().has(state.publicId) ? "取消收藏" : "收藏到本机"}">${icon("heart")}</button>${hosted ? `<button class="icon-button" data-comments aria-label="乐谱评论">${icon("message-circle")}</button>` : ""}` : ""}${hosted ? '<a class="button quiet practice-account" href="/account.html">账号</a>' : ""}${capabilities.recognition && state.section === "piano" ? '<button class="button quiet" data-fullscore-jobs>识谱任务</button>' : ""}<button class="button quiet" data-upload aria-label="导入乐谱">${icon("upload")}<span>${capabilities.mode === "hosted" ? "导入数字谱" : "导入乐谱"}</span></button>${capabilities.recognition ? `<button class="icon-button" data-settings aria-label="AI 与设置" title="AI 与设置">${icon("sliders-horizontal")}</button>` : ""}</div></header>${state.view === "practice" ? "</div></div>" : ""}
<main class="view-${state.view}">${state.view === "library" ? libraryView() : state.view === "search" ? searchView() : state.view === "audio" ? audioView() : practiceView()}</main>
${state.view === "practice" ? '<div class="practice-mobile-nav-panel practice-fold"><div>' : ""}<nav class="mobile-nav" aria-label="移动端主导航">${[
      ["home", "disc-3", "发现"],
      ["library", "library", "我的曲库"],
      ["audio", "audio-lines", "音频转谱"],
      ["practice", "piano", "练习室"],
    ]
      .filter(
        ([view]) =>
          state.section === "piano" ||
          ["home", "practice", "library"].includes(view),
      )
      .map(
        ([view, symbol, label]) =>
          `<button data-nav="${view}" class="${state.view === view ? "active" : ""}" ${state.view === view ? 'aria-current="page"' : ""}>${icon(symbol)}<span>${label}</span></button>`,
      )
      .join("")}</nav>${state.view === "practice" ? "</div></div>" : ""}
</div><div id="modal-root"></div><div id="toast" role="status" aria-live="polite"></div><input id="file-input" type="file" accept=".xml,.musicxml,.mxl,.mid,.midi,.json,.pdf,.png,.jpg,.jpeg,.webp" hidden><input id="audio-input" type="file" accept="audio/*,video/*,.wav,.mp3,.m4a,.aac,.ogg,.flac,.webm,.mp4,.mov,.m4v,.mkv" hidden>`;
  refreshIcons();
  bindCommon();
  if (state.view === "practice") {
    bindPractice();
    disposePracticeLayout = mountPracticeLayout($(".app-shell"), {
      onPanelChange: () => state.renderer?.syncPageHeight?.(),
    });
    drawNotation();
    updateFrame(state.beat, []);
    refreshInstrumentUI();
  } else if (state.view === "library") bindLibrary();
  else if (state.view === "audio") bindAudio();
  else bindSearch();
  scheduleWarmUp();
  updateLibraryLoading();
}
function practiceView() {
  const s = state.score;
  const title = esc(practiceTitle(s.title));
  return `<div class="practice-layout-bar" role="group" aria-label="乐谱工具">
<div class="layout-buttons"><button data-layout="sidebar" aria-controls="practice-sidebar" aria-label="练习设置" title="展开或收起练习设置">${icon("panel-left-close")}</button></div>
<div class="notation-switch" role="group" aria-label="谱式">${notationChoices()}</div>
${state.section === "piano" ? zoomControl() : ""}
<div class="layout-buttons">
<button data-print-score aria-label="打印乐谱" title="打印乐谱">${icon("printer")}<span>打印</span></button>
<button data-layout="topbar" aria-controls="app-header" aria-label="顶栏导航" title="展开或收起顶栏导航">${icon("panel-top")}<span>顶栏</span></button>
<button data-layout="keyboard" aria-controls="practice-keyboard" aria-label="${state.section === "guitar" ? "指板" : "键盘"}" title="展开或收起${state.section === "guitar" ? "指板" : "键盘"}">${icon(state.section === "guitar" ? "guitar" : "piano")}<span>${state.section === "guitar" ? "指板" : "键盘"}</span></button>
<button data-layout="focus" aria-label="专注模式" title="专注模式">${icon("maximize-2", "focus-enter-icon")}${icon("minimize-2", "focus-exit-icon")}<span>专注</span></button></div></div>
<button class="sidebar-scrim" data-layout-close aria-label="关闭练习设置" tabindex="-1"></button>
<aside id="practice-sidebar" class="practice-sidebar" aria-label="练习设置">
<div class="sidebar-heading"><h2>练习设置</h2><button class="icon-button" data-layout-close aria-label="收起练习设置">${icon("panel-left-close")}</button></div>
<button class="sidebar-piece" data-nav="library">${icon("file-music")}<span><strong>${title}</strong><small>${esc(s.composer || sectionLabel() + "练习曲")}</small></span>${icon("chevron-down")}</button>
<div class="sidebar-section"><h3>${icon("gauge")}演奏速度</h3><div class="tempo-control"><label class="tempo-value"><input id="tempo-number" aria-label="输入练习速度 BPM" type="number" inputmode="numeric" min="20" max="300" step="1" value="${state.tempo}"><small>BPM</small></label><button class="original-speed" id="original-speed" title="恢复原速">${icon("rotate-ccw")}原速</button></div><input id="tempo" aria-label="练习速度" type="range" min="20" max="300" step="1" value="${state.tempo}"></div>
<div class="sidebar-section"><h3>${icon(state.section === "guitar" ? "play" : "hand")}${state.section === "guitar" ? "播放设置" : "分手练习"}</h3><div class="hand-buttons" ${state.section === "guitar" ? "hidden" : ""}><button id="right-hand" aria-pressed="${state.rightEnabled}" class="hand-button right ${state.rightEnabled ? "enabled" : ""}">右手 ${icon("check")}</button><button id="left-hand" aria-pressed="${state.leftEnabled}" class="hand-button left ${state.leftEnabled ? "enabled" : ""}">左手 ${icon("check")}</button></div><label class="compact-toggle" for="metronome"><input id="metronome" type="checkbox" ${state.metronome ? "checked" : ""}>节拍器</label></div>
<div class="sidebar-section"><h3>${icon("repeat-2")}片段循环</h3><div class="loop-controls"><input id="loop-start" aria-label="循环起始小节" type="number" min="1" max="${measureCount()}" value="${measureIndexAtBeat(state.loopStart) + 1}"><span>至</span><input id="loop-end" aria-label="循环结束小节" type="number" min="1" max="${measureCount()}" value="${measureIndexAtBeat(Math.max(0, state.loopEnd - 0.00001)) + 1}"><small>小节</small></div><label class="compact-toggle" for="loop"><input id="loop" type="checkbox" ${state.loopEnabled ? "checked" : ""}>开启循环</label></div>
<div class="sidebar-section"><h3>${icon("list-music")}乐谱显示</h3><div class="sidebar-zoom-row"><span>谱面大小</span>${zoomControl()}</div><label class="compact-toggle" for="follow"><input id="follow" type="checkbox" ${state.follow ? "checked" : ""}>播放时自动跟随</label>${practiceSession.canKeepAwake ? `<label class="compact-toggle" for="keep-awake"><input id="keep-awake" type="checkbox" ${state.keepAwake ? "checked" : ""}>练习时保持屏幕常亮</label>` : ""}${state.section === "guitar" ? "" : `<label class="compact-toggle" for="show-fingering"><input id="show-fingering" type="checkbox" ${state.showFingering ? "checked" : ""}>显示指法数字</label>`}<div class="transpose-control"><span>移调</span><button id="transpose-down" aria-label="降低半音">−</button><span>${esc(s.mode ? tonalityLabel(s) : keyName(s.keySignature) + " 调")}</span><button id="transpose-up" aria-label="升高半音">＋</button></div></div>
<div class="sidebar-section sidebar-instrument"><h3>${icon("headphones")}${sectionLabel()}音色</h3>${instrumentControls()}<div class="volume-control">${icon("volume-2")}<input id="volume" aria-label="音量" type="range" min="0" max="1" step="0.01" value="${state.volume}"></div></div>
<div class="sidebar-footer"><button class="button secondary" data-edit-notes>${icon("pencil")}编辑与改编</button><button class="icon-button" data-export aria-label="导出乐谱" title="导出乐谱">${icon("download")}</button></div></aside>
<section class="score-stage" aria-label="乐谱练习区域"><div id="notation" class="notation-area" aria-label="可点击定位的${sectionLabel()}乐谱"></div></section>
<section class="playback-dock" aria-label="播放控制"><div class="transport-group"><button id="restart" class="icon-button" aria-label="回到开头" title="回到开头">${icon("rotate-ccw")}</button><button id="prev-measure" class="icon-button" aria-label="上一小节" title="上一小节">${icon("skip-back")}</button><button id="play" class="play-button" aria-label="播放">${icon("play")}</button><div class="playback-status"><strong id="playback-label">准备练习</strong><span id="transport-position">第 1 / ${measureCount()} 小节</span></div></div><div class="progress-row"><span id="elapsed">0:00</span><input id="seek" type="range" aria-label="播放进度" min="0" max="${s.durationBeats}" step="0.01" value="${state.beat}"><span id="total-time">${durationText(s.durationBeats)}</span></div><div class="dock-tempo"><button class="icon-button" data-tempo-step="-4" aria-label="减慢速度">−</button><span><b data-tempo-display>${state.tempo}</b> BPM</span><button class="icon-button" data-tempo-step="4" aria-label="加快速度">＋</button></div><div class="dock-shortcuts"><button ${state.section === "guitar" ? "hidden" : ""} data-quick-hand="right" aria-pressed="${state.rightEnabled}">右手</button><button ${state.section === "guitar" ? "hidden" : ""} data-quick-hand="left" aria-pressed="${state.leftEnabled}">左手</button><button data-quick-loop aria-pressed="${state.loopEnabled}">${icon("repeat-2")}循环</button><button data-layout="sidebar" aria-controls="practice-sidebar" aria-label="打开练习设置">${icon("sliders-horizontal")}设置</button></div></section>
<div class="practice-keyboard-panel practice-fold"><div>${state.section === "guitar" ? guitarFretboard() : practiceKeyboard()}</div></div>`;
}
function zoomControl() {
  return `<div class="score-zoom" role="group" aria-label="谱面大小"><button data-zoom-step="-1" aria-label="缩小谱面" title="缩小谱面">A</button><button data-zoom-value title="恢复默认谱面大小" aria-label="恢复默认谱面大小" aria-live="polite">${Math.round(state.zoom * 100)}%</button><button data-zoom-step="1" aria-label="放大谱面" title="放大谱面">A</button></div>`;
}
function refreshZoomUI() {
  const adjustable = Boolean(state.renderer?.setZoom);
  $$("[data-zoom-value]").forEach((button) => {
    const value = `${Math.round(state.zoom * 100)}%`;
    button.textContent = value;
    button.disabled = !adjustable;
    button.setAttribute("aria-label", `当前谱面大小 ${value}，恢复默认大小`);
  });
  $$("[data-zoom-step]").forEach((button) => {
    const up = button.dataset.zoomStep === "1";
    button.disabled =
      !adjustable ||
      (up
        ? state.zoom >= NOTATION_ZOOM_STEPS.at(-1) - 0.001
        : state.zoom <= NOTATION_ZOOM_STEPS[0] + 0.001);
  });
}
// `applied` is set when the renderer has already resized itself (a pinch).
function setZoom(value, applied = false) {
  state.zoom = clampNotationZoom(value);
  if (!applied)
    state.zoom = state.renderer?.setZoom?.(state.zoom) ?? state.zoom;
  if (!isTabletScoreWindow(window))
    savePreference("qinban-score-zoom", state.zoom);
  refreshZoomUI();
}
function stepZoom(direction) {
  const next =
    direction > 0
      ? NOTATION_ZOOM_STEPS.find((step) => step > state.zoom + 0.01)
      : NOTATION_ZOOM_STEPS.findLast((step) => step < state.zoom - 0.01);
  if (next) setZoom(next);
}
function keyName(fifths = 0) {
  return (
    {
      "-7": "C♭",
      "-6": "G♭",
      "-5": "D♭",
      "-4": "A♭",
      "-3": "E♭",
      "-2": "B♭",
      "-1": "F",
      0: "C",
      1: "G",
      2: "D",
      3: "A",
      4: "E",
      5: "B",
      6: "F♯",
      7: "C♯",
    }[fifths] || "C"
  );
}
function safeLink(url, label) {
  try {
    const u = new URL(url);
    if (!["https:", "http:"].includes(u.protocol)) return "";
    return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}${icon("arrow-up-right")}</a>`;
  } catch {
    return "";
  }
}
function bindCommon() {
  $("[data-favourite]")?.addEventListener("click", (e) => {
    try {
      const active = toggleFavourite(state.publicId).has(state.publicId);
      e.currentTarget.setAttribute("aria-pressed", String(active));
      e.currentTarget.setAttribute(
        "aria-label",
        active ? "取消收藏" : "收藏到本机",
      );
      toast(active ? "已收藏到这台设备" : "已取消收藏");
    } catch (error) {
      toast(error.message, true);
    }
  });
  $("[data-comments]")?.addEventListener("click", openComments);
  $$("button[data-section]").forEach(
    (button) => (button.onclick = () => switchSection(button.dataset.section)),
  );
  $("[data-fullscore-jobs]")?.addEventListener("click", openFullScoreTasks);
  $$("[data-nav]").forEach(
    (b) =>
      (b.onclick = () => {
        if (b.dataset.nav === "home") {
          $(".brand").click();
          return;
        }
        if (hosted && b.dataset.nav === "library" && !hasAudioDraft()) {
          player.pause();
          location.assign("/#library");
          return;
        }
        player.pause();
        state.searchAbort?.abort();
        navigationEpoch++;
        state.view = b.dataset.nav;
        if (state.view === "library") state.libraryTab = "local";
        if (state.view === "search") state.searchScope = "catalogue";
        if (state.view === "library") void syncLocalLibrary().catch(() => {});
        if (state.view === "search" && !state.cloudLoaded)
          void syncCloudLibrary();
        render();
      }),
  );
  $$("[data-upload]").forEach((b) => (b.onclick = openImportChooser));
  $$("[data-ai]").forEach((b) => (b.onclick = () => openSearch()));
  $$("[data-settings]").forEach((b) => (b.onclick = openSettings));
  for (const anchor of $$(".app-shell a[href]")) {
    anchor.addEventListener("click", (e) => {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download")
      )
        return;
      if (
        hasAudioDraft() &&
        !window.confirm(
          "离开后，未保存的录音片段和转谱结果将被清除。确定离开吗？",
        )
      ) {
        e.preventDefault();
        return;
      }
      player.pause();
    });
  }
  $("#file-input").onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (f) await receiveFile(f);
  };
  $("#audio-input").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) receiveAudio(file);
  };
  document.ondragover = (e) => e.preventDefault();
  document.ondrop = (e) => {
    e.preventDefault();
    if (isLibraryLoading() || state.opening) return;
    const f = e.dataTransfer.files[0];
    if (f) {
      if (isAudioFile(f) && state.section === "piano") receiveAudio(f);
      else receiveFile(f);
    }
  };
}
function openComments() {
  if (!state.publicId || !accountClient) return;
  player.pause();
  showScoreDiscussion({
    client: accountClient,
    item: { id: state.publicId, title: shortTitle(state.score.title) },
    trigger: $("[data-comments]"),
  });
}
function instrumentStatusText() {
  const info = state.instrumentInfo;
  if (info.status === "loading")
    return `正在准备 ${Math.round((info.progress || 0) * 100)}%`;
  if (info.status === "error") return "音色未就绪 · 请重试";
  if (info.status === "ready")
    return info.engine === "pluck"
      ? "本机吉他合成已就绪"
      : info.engine === "synth"
        ? "轻量合成"
        : "采样已就绪";
  return state.instrument === "synth" ? "轻量合成" : "首次播放时准备";
}
function instrumentControls() {
  return `<div class="instrument-control"><label for="piano-instrument">音色</label><select id="piano-instrument" aria-label="乐器音色" aria-describedby="instrument-description">${sectionInstruments(
    state.section,
  )
    .map(
      (preset) =>
        `<option value="${preset.id}" ${state.instrument === preset.id ? "selected" : ""}>${esc(preset.label)}</option>`,
    )
    .join(
      "",
    )}</select><button id="instrument-preview" class="instrument-preview" aria-label="试听当前音色的旋律" title="试听一小段旋律">${icon("volume-2")}<span>试听</span></button><span id="instrument-status" class="instrument-status" role="status" aria-live="polite">${instrumentStatusText()}</span></div><p id="instrument-description" class="instrument-description">${instrumentDescription()}</p>`;
}
function instrumentDescription() {
  const preset = sectionInstruments(state.section).find(
    (item) => item.id === state.instrument,
  );
  return `${esc(preset?.description || "")}${preset?.referenceURL ? ` <a href="${esc(preset.referenceURL)}" target="_blank" rel="noopener">参考视频</a>` : ""}`;
}
function refreshInstrumentUI() {
  const select = $("#piano-instrument"),
    status = $("#instrument-status"),
    preview = $("#instrument-preview");
  if (!select) return;
  select.value = state.instrument;
  const description = $("#instrument-description");
  if (description) description.innerHTML = instrumentDescription();
  select.title =
    sectionInstruments(state.section).find(
      (preset) => preset.id === state.instrument,
    )?.description || "";
  if (status) {
    status.textContent = instrumentStatusText();
    status.classList.toggle("error", state.instrumentInfo.status === "error");
    status.title = state.instrumentInfo.message || status.textContent;
  }
  if (preview) preview.disabled = state.instrumentInfo.status === "loading";
  updatePlayback(player.state);
}
function notationChoices() {
  const modes =
    state.section === "guitar"
      ? { tab: "六线谱", roll: "音高卷帘" }
      : { staff: "五线谱", numbered: "简谱", roll: "钢琴卷帘" };
  if (originalNotation()) modes.source = "原图参考";
  const choices = Object.entries(modes);
  return (
    choices
      .map(
        ([mode, name]) =>
          `<button data-mode="${mode}" aria-pressed="${state.mode === mode}">${name}</button>`,
      )
      .join("") +
    `<select aria-label="切换谱式">${choices
      .map(
        ([mode, name]) =>
          `<option value="${mode}" ${mode === state.mode ? "selected" : ""}>${name}</option>`,
      )
      .join("")}</select>`
  );
}
function bindNotationModes() {
  const picker = $(".notation-switch select");
  const buttons = $$(".notation-switch button");
  function change(mode) {
    if (state.mode === mode) return;
    state.mode = mode;
    syncAddress();
    if (mode !== "source")
      savePreference(sectionKey("qinban-mode", state.section), mode);
    picker.value = mode;
    for (const button of buttons)
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    redrawNotation();
    scheduleWarmUp();
  }
  picker.onchange = () => change(picker.value);
  for (const button of buttons)
    button.onclick = () => change(button.dataset.mode);
}
function bindPractice() {
  $("#piano-instrument").onchange = async (event) => {
    const id = event.target.value;
    state.instrument = id;
    refreshInstrumentUI();
    try {
      await player.setInstrument(id);
      if (state.instrument !== id) return;
      try {
        localStorage.setItem(
          sectionKey("qinban-instrument", state.section),
          JSON.stringify(id),
        );
      } catch {
        /* playback remains available without persistent storage */
      }
      refreshInstrumentUI();
    } catch (error) {
      if (state.instrument === id)
        toast(
          error.message || "音色准备失败，请重试或选择轻量合成钢琴。",
          true,
        );
    }
  };
  $("#instrument-preview").onclick = async () => {
    try {
      await player.previewInstrument();
    } catch (error) {
      toast(error.message || "音色试听失败，请重试。", true);
    }
  };
  bindNotationModes();
  $("#play").onclick = togglePlay;
  $$("[data-zoom-step]").forEach(
    (button) =>
      (button.onclick = () => stepZoom(Number(button.dataset.zoomStep))),
  );
  $$("[data-zoom-value]").forEach(
    (button) => (button.onclick = () => setZoom(1)),
  );
  if ($("#keep-awake"))
    $("#keep-awake").onchange = (e) => {
      state.keepAwake = e.target.checked;
      try {
        localStorage.setItem(
          "qinban-keep-awake",
          JSON.stringify(state.keepAwake),
        );
      } catch {
        /* Preferences are optional. */
      }
      syncPracticeSession();
    };
  $$("[data-tempo-step]").forEach(
    (button) =>
      (button.onclick = () =>
        setTempo(state.tempo + Number(button.dataset.tempoStep))),
  );
  $$("[data-quick-hand]").forEach(
    (button) =>
      (button.onclick = () =>
        $("#" + button.dataset.quickHand + "-hand").click()),
  );
  $("[data-quick-loop]").onclick = () => {
    $("#loop").checked = !state.loopEnabled;
    $("#loop").dispatchEvent(new Event("change"));
  };
  $("#restart").onclick = restartPractice;
  $("#prev-measure").onclick = () => seekMeasure(-1);
  $("#seek").oninput = (e) => seekPractice(+e.target.value);
  $("#volume").oninput = (e) => {
    state.volume = +e.target.value;
    player.configure(configuration());
  };
  $("#tempo").oninput = (e) => setTempo(+e.target.value);
  const tempoInput = $("#tempo-number");
  const commitTempo = () => {
    try {
      setTempo(parseTempoInput(tempoInput.value));
    } catch (error) {
      tempoInput.value = state.tempo;
      toast(error.message);
    }
  };
  tempoInput.onchange = commitTempo;
  tempoInput.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitTempo();
      tempoInput.blur();
    }
    if (e.key === "Escape") {
      tempoInput.value = state.tempo;
      tempoInput.blur();
    }
  };
  $("#original-speed").onclick = () => setTempo(state.score.tempo);
  for (const hand of ["right", "left"])
    $(`#${hand}-hand`).onclick = () => {
      state[hand + "Enabled"] = !state[hand + "Enabled"];
      player.configure(configuration());
      state.renderer?.setHands?.(configuration());
      const b = $(`#${hand}-hand`);
      b.classList.toggle("enabled", state[hand + "Enabled"]);
      b.setAttribute("aria-pressed", String(state[hand + "Enabled"]));
      $(`[data-quick-hand="${hand}"]`).setAttribute(
        "aria-pressed",
        String(state[hand + "Enabled"]),
      );
    };
  $("#metronome").onchange = (e) => {
    state.metronome = e.target.checked;
    player.configure(configuration());
  };
  $("#loop").onchange = (e) => {
    state.loopEnabled = e.target.checked;
    $("[data-quick-loop]").setAttribute(
      "aria-pressed",
      String(state.loopEnabled),
    );
    applyLoop();
  };
  $("#loop-start").onchange = applyLoop;
  $("#loop-end").onchange = applyLoop;
  $("#follow").onchange = (e) => {
    state.follow = e.target.checked;
    redrawNotation();
  };
  if ($("#show-fingering"))
    $("#show-fingering").onchange = (e) => {
      state.showFingering = e.target.checked;
      try {
        localStorage.setItem(
          "qinban-show-fingering",
          JSON.stringify(state.showFingering),
        );
      } catch {
        /* Preferences are optional. */
      }
      redrawNotation();
    };
  $("#transpose-up").onclick = () => transpose(1);
  $("#transpose-down").onclick = () => transpose(-1);
  $$("[data-midi]").forEach(
    (k) =>
      (k.onpointerdown = async () => {
        try {
          await player.notePreview(+k.dataset.midi);
          k.classList.add("preview");
          setTimeout(() => k.classList.remove("preview"), 300);
        } catch {
          toast("无法启动音频，请检查浏览器音频权限。", true);
        }
      }),
  );
  $("[data-export]").onclick = openExport;
  $("[data-print-score]").onclick = openPrintScore;
  $("[data-edit-notes]").onclick = openNoteEditor;
}
function restartPractice() {
  player.stop();
  updateFrame(0, []);
  if (state.renderer?.paged) state.renderer.restorePage(0);
  else $("#notation")?.scrollTo({ top: 0, behavior: "instant" });
  rememberPractice();
}
function revealPracticePosition() {
  // A deliberate seek takes priority over the brief pause in auto-follow
  // after a touch. A loop may have clamped the requested beat.
  if (state.renderer?.paged && state.follow)
    state.renderer.setBeat(state.beat, { reveal: true });
}
function seekPractice(beat) {
  player.seek(beat);
  revealPracticePosition();
}
function seekMeasure(step) {
  const index = measureIndexAtBeat(state.beat),
    atStart = Math.abs(state.beat - measureStart(index)) < 0.0001;
  seekPractice(
    measureStart(
      step > 0
        ? Math.min(measureCount() - 1, index + 1)
        : Math.max(0, index - (atStart ? 1 : 0)),
    ),
  );
}
function rememberPractice() {
  activeMemory().remember(state.score, {
    tempo: state.tempo,
    beat: state.beat,
    loopStart: state.loopStart,
    loopEnd: state.loopEnd,
    defaultLoopEnd: measureEnd(Math.min(3, measureCount() - 1)),
  });
}
function syncPracticeSession() {
  practiceSession.update({
    active: state.view === "practice",
    playing: player.state === "playing",
    keepAwake: state.keepAwake,
    title: state.score.title,
    artist: state.score.composer || "琴伴",
  });
}
function applyLoop() {
  let start = Math.max(
      1,
      Math.min(measureCount(), +$("#loop-start").value || 1),
    ),
    end = Math.max(
      start,
      Math.min(measureCount(), +$("#loop-end").value || start),
    );
  $("#loop-start").value = start;
  $("#loop-end").value = end;
  state.loopStart = measureStart(start - 1);
  state.loopEnd = measureEnd(end - 1);
  player.configure(configuration());
  rememberPractice();
}
function setTempo(tempo) {
  if (!Number.isFinite(tempo)) return;
  state.tempo = Math.round(Math.max(20, Math.min(300, tempo)));
  player.configure(configuration());
  if ($("#tempo-number")) $("#tempo-number").value = state.tempo;
  $$("[data-tempo-display]").forEach(
    (element) => (element.textContent = state.tempo),
  );
  $("#tempo").value = state.tempo;
  $("#total-time").textContent = durationText(state.score.durationBeats);
  rememberPractice();
}
function transpose(amount) {
  try {
    const s = transposeScore(state.score, amount);
    setScore(s, state.warnings, undefined, {
      revision: s.id === state.score.id ? state.openRevision : 0,
      publicScore: state.publicId,
    });
    toast(`${amount > 0 ? "升高" : "降低"}半音，谱面与播放已同步。`);
  } catch (e) {
    toast(e.message, true);
  }
}
let playPending = false;
async function togglePlay() {
  if (player.state === "playing") return player.pause();
  if (playPending) return;
  playPending = true;
  updatePlayback(player.state);
  try {
    await player.play();
  } catch (e) {
    if (await playWithLightVoice(e)) return;
    toast(e.message || "音频播放失败", true);
  } finally {
    playPending = false;
    if (player.state === "playing") revealPracticePosition();
    updatePlayback(player.state);
  }
}
// Recorded samples can fail to load on a weak mobile connection. The built-in
// voice needs no download, so the score is never left silent.
async function playWithLightVoice(cause) {
  const light = sectionInstruments(state.section).find(
    (preset) => preset.engine !== "samples",
  );
  if (
    !light ||
    state.instrumentInfo.status !== "error" ||
    cause?.name === "AbortError"
  )
    return false;
  try {
    state.instrument = light.id;
    await player.setInstrument(light.id);
    refreshInstrumentUI();
    await player.play();
    toast(`采样音色暂时无法加载，已改用「${light.label}」播放。`);
    return true;
  } catch {
    return false;
  }
}
function updatePlayback(playState) {
  syncPracticeSession();
  if (playState !== "playing") rememberPractice();
  if (!$("#play")) return;
  const active = playState === "playing";
  // Background sample prefetch must not swallow the first Play gesture.
  const loading = playPending && !active;
  const button = $("#play");
  const nextIcon = loading ? "loader-circle" : active ? "pause" : "play";
  button.disabled = loading;
  if (button.dataset.icon !== nextIcon) {
    button.dataset.icon = nextIcon;
    button.innerHTML = icon(nextIcon, loading ? "spin" : "");
    refreshIcons();
  }
  $("#play").setAttribute(
    "aria-label",
    loading ? "正在准备乐器音色" : active ? "暂停" : "播放",
  );
  $("#play").classList.toggle("playing", active);
  if ($("#playback-label"))
    $("#playback-label").textContent = loading
      ? "正在准备音色"
      : active
        ? "正在播放"
        : state.beat >= state.score.durationBeats - 0.00001
          ? "播放完成"
          : playState === "paused"
            ? "已暂停"
            : "准备练习";
}
function updateFrame(beat, active = []) {
  state.beat = beat;
  if (!$("#seek")) return;
  $("#seek").value = beat;
  $("#elapsed").textContent =
    `${Math.floor(player.elapsedSeconds / 60)}:${String(Math.floor(player.elapsedSeconds) % 60).padStart(2, "0")}`;
  if (player.state !== "playing" && !playPending)
    $("#playback-label").textContent =
      beat >= state.score.durationBeats - 0.00001
        ? "播放完成"
        : player.state === "paused"
          ? "已暂停"
          : "准备练习";
  const measure = measureIndexAtBeat(beat) + 1;
  $("#transport-position").textContent =
    `第 ${measure} / ${measureCount()} 小节`;
  state.renderer?.setBeat(beat);
  const activeMap = new Map();
  for (const n of active) activeMap.set(n.midi, n.hand);
  $$("[data-midi]").forEach((k) => {
    const hand = activeMap.get(+k.dataset.midi);
    k.classList.toggle("active-right", hand === "right");
    k.classList.toggle("active-left", hand === "left");
  });
}
function scoreHeading(paper, score) {
  const heading = document.createElement("div");
  heading.className = "practice-score-heading";
  const title = esc(practiceTitle(score.title));
  const displayTitle = state.publicId ? esc(shortTitle(score.title)) : title;
  const meter = (
    score.measureMap?.[0]?.timeSignature || score.timeSignature
  ).join("/");
  heading.innerHTML = `<span class="score-meter">${meter} <span aria-label="原速">♩ = ${score.tempo}</span></span>
    <h1 class="practice-current" title="${title}">${displayTitle}</h1>
    <span class="score-credit">${esc(state.publicId ? shortComposer(score.composer) : score.composer === "未知" ? "" : score.composer || "")}</span>
    <div class="score-pagination" role="group" aria-label="乐谱翻页" hidden>
      <button data-page-step="-1" aria-label="上一页" title="上一页">${icon("chevron-right")}</button>
      <output aria-live="polite" aria-atomic="true"></output>
      <button data-page-step="1" aria-label="下一页" title="下一页">${icon("chevron-right")}</button>
    </div>`;
  const pager = heading.querySelector(".score-pagination");
  const [back, next] = pager.querySelectorAll("button");
  const counter = pager.querySelector("output");
  for (const button of [back, next])
    button.onclick = () =>
      state.renderer?.turnPage?.(Number(button.dataset.pageStep));
  return (index = 0, total = 0) => {
    const paged = total > 0;
    paper.parentElement.classList.toggle("has-score-pages", paged);
    // Keep the title and page controls above the scroller. The height left
    // inside the scroller is the exact budget for four complete systems.
    if (paged && heading.parentElement !== paper.parentElement)
      paper.before(heading);
    else if (!paged && heading.parentElement !== paper) paper.prepend(heading);
    pager.hidden = total <= 1;
    if (!paged) return;
    back.disabled = index === 0;
    next.disabled = index === total - 1;
    counter.textContent = `${index + 1} / ${total}`;
    counter.setAttribute("aria-label", `第 ${index + 1} 页，共 ${total} 页`);
  };
}

function redrawNotation() {
  const first = state.renderer?.firstPageMeasure;
  state.renderer?.destroy();
  drawNotation(first);
}

function drawNotation(firstPageMeasure) {
  try {
    const paper = $("#notation");
    paper.parentElement.querySelector(".practice-score-heading")?.remove();
    paper.parentElement.classList.remove("has-score-pages");
    const placeHeading = scoreHeading(paper, state.score);
    const canPage =
      state.section === "piano" && ["staff", "numbered"].includes(state.mode);
    const renderScore =
      state.mode === "source"
        ? renderSourceNotation
        : state.mode === "tab"
          ? renderGuitarTab
          : (container, score, options) =>
              state.renderPractice(container, options);
    state.renderer = renderScore(paper, state.score, {
      mode: state.mode,
      sourceNotation: originalNotation(),
      showHelp: false,
      showReviewMarks: false,
      autoScroll: state.follow,
      showFingering: state.showFingering,
      rightEnabled: state.rightEnabled,
      leftEnabled: state.leftEnabled,
      onSeek: seekPractice,
      // Keep every note at a readable size; a pinch resizes the score.
      overflow: "scroll",
      onPageChange: canPage ? placeHeading : undefined,
      zoom: state.zoom,
      onZoom: (zoom) => setZoom(zoom, true),
    });
    if (!state.renderer.paged) placeHeading();
    refreshIcons();
    state.renderer.setBeat(state.beat);
    state.renderer.restorePage?.(firstPageMeasure);
    refreshZoomUI();
  } catch (e) {
    $("#notation").innerHTML =
      `<div class="empty-state">谱面暂时无法排版：${esc(e.message)}<p>可以切换简谱或导出 MusicXML 查看。</p></div>`;
    console.error(e);
  }
}
async function openNoteEditor() {
  const originalId = state.score.id,
    baseRevision = state.openRevision,
    owner = accountClient?.epoch;
  player.pause();
  modal(
    "编辑与改编乐谱",
    '<div id="note-editor-host"></div>',
    "音符、和弦与调式共同驱动谱面和播放。",
  );
  $(".modal").classList.add(
    state.score.instrument === "guitar"
      ? "note-editor-modal"
      : "score-workbench-modal",
  );
  const epoch = modalEpoch();
  const [{ mountNoteEditor }, sourceRecord] = await Promise.all([
    import("./note-editor.js"),
    state.sourceRecord
      ? Promise.resolve(state.sourceRecord)
      : (
          pendingPracticeSource || loadAvailablePracticeSource(state.score)
        ).catch((error) => {
          toast("原谱读取失败：" + error.message, true);
          return null;
        }),
  ]);
  if (epoch !== modalEpoch()) return;
  const disposeEditor = mountNoteEditor($("#note-editor-host"), state.score, {
    initialBeat: state.beat,
    pageComparison: true,
    sourceRecord,
    onClose: closeModal,
    onPreview: (_midi, _duration, score, id) => player.previewNotes(score, id),
    onSave: async (score, updatedSource) => {
      if (epoch !== modalEpoch()) return;
      accountClient?.checkEpoch(owner);
      if (hosted && !accountClient.session) {
        closeModal();
        setScore(score, [], null, { rememberActive: false });
        toast("已在本页应用修改。离开前请导出乐谱，避免丢失。");
        return;
      }
      await remember(score, updatedSource, undefined, {
        expectedRevision: score.id === originalId ? baseRevision : 0,
      });
      if (epoch !== modalEpoch()) return;
      accountClient?.checkEpoch(owner);
      const savedSource = await scoreLibrary.readSource(score);
      if (epoch !== modalEpoch()) return;
      accountClient?.checkEpoch(owner);
      closeModal();
      setScore(score, [], savedSource);
      toast("修改已保存到曲库，五线谱、简谱与播放已更新。");
    },
  });
  setModalCleanup(() => {
    disposeEditor();
    player.stopPreview();
  });
}
const { modal, closeModal, requestCloseModal, modalEpoch, setModalCleanup } =
  createModal({ state, player });
// Private scores in the hosted app may be opened on a shared device, so their
// practice state stays in memory there instead of in localStorage.
const practiceMemory = createPracticeMemory({
  persist: capabilities.mode !== "hosted",
});
const publicMemory = hosted
  ? createPracticeMemory({ key: "qinban-public-practice-v1" })
  : practiceMemory;
const activeMemory = () => (state.publicId ? publicMemory : practiceMemory);
const practiceSession = createPracticeSession({
  onPlay: () => void togglePlay(),
  onPause: () => player.pause(),
  onRestart: () => restartPractice(),
});
const apiClient = createApiClient({
  capabilities,
  onStatus: (value) => {
    state.status = value;
  },
});
const api = (path, body, signal) => apiClient.json(path, body, signal);
const accountClient =
  capabilities.mode === "hosted"
    ? createAccountClient({
        onIdentityChange: (session, previous) => {
          // The first signed-in session has no previous private score to clear.
          if (session && !previous) {
            if (
              state.view === "audio" &&
              $("[data-audio-title]") &&
              !$(".transcribe-progress")
            )
              render();
            return;
          }
          if (!state.opening || entryId) navigationEpoch++;
          leaveAudio(true);
          player.stop();
          if ($("#modal-root")?.childElementCount) closeModal();
          resetShelf();
          scoreLibrary.reset();
          lastSectionScores.clear();
          practiceMemory.clear();
          if (state.opening) {
            if (entryId)
              openingPanel(new Error("账号已切换，请重新打开乐谱。"));
            return;
          }
          if (state.publicId) {
            if (state.view !== "practice") render();
            return;
          }
          state.sourceRecord = null;
          state.notationScore = null;
          sourceLoadEpoch++;
          setScore(
            state.section === "guitar" ? guitarStarterScore : starterScore,
            [],
            null,
            { view: state.view === "audio" ? "audio" : "practice" },
          );
          lastSectionScores.clear();
          practiceMemory.clear();
        },
      })
    : null;
const scoreLibrary = createLibraryClient({
  capabilities,
  api: apiClient,
  ...(accountClient ? { hosted: createHostedLibrary(accountClient) } : {}),
});
const taskVault = createTaskVault({
  metadata: scoreLibrary.metadata,
  ...(capabilities.mode === "hosted" ? { storage: null } : {}),
});
const recognitionClient = createFullScoreClient({
  api: apiClient,
  vault: taskVault,
  onComplete: () => syncLocalLibrary(),
});
const libraryLoading = document.createElement("div");
libraryLoading.id = "library-loading";
libraryLoading.hidden = true;
libraryLoading.innerHTML = `<section class="library-loading-panel" role="dialog" aria-modal="true" aria-labelledby="library-loading-title" tabindex="-1">
  <h2 id="library-loading-title">正在加载曲库</h2>
  <div class="library-loading-track">
    <progress aria-labelledby="library-loading-title"></progress>
    <span aria-hidden="true"></span>
  </div>
</section>`;
document.body.append(libraryLoading);
let libraryReturnFocus;
function updateLibraryLoading() {
  const loading = isLibraryLoading();
  if (loading === !libraryLoading.hidden) return;
  const app = $("#app");
  if (loading) libraryReturnFocus = document.activeElement;
  app.inert = loading;
  app.setAttribute("aria-busy", String(loading));
  libraryLoading.hidden = !loading;
  if (loading) {
    $(".library-loading-panel", libraryLoading).focus({ preventScroll: true });
  } else {
    const previous = libraryReturnFocus;
    const activeNav = $$(`.app-shell [data-nav="${state.view}"].active`).find(
      (button) => button.getClientRects().length,
    );
    const target = previous?.isConnected ? previous : activeNav;
    target?.focus({ preventScroll: true });
    libraryReturnFocus = null;
  }
}
const {
  resetShelf,
  stopLibraryPreview,
  libraryView,
  bindLibrary,
  availableScores,
  remember,
  loadAvailablePracticeSource,
  syncLocalLibrary,
  syncCloudLibrary,
  isLibraryLoading,
} = createLibraryPanel({
  state,
  client: scoreLibrary,
  api,
  capabilities,
  render,
  setScore,
  starterScore,
  keyName,
  toast,
  download,
  modal,
  openOnlineSearch: (query) => openSearch(query),
  openLibraryScore,
  cancelOpen: () => {
    navigationEpoch++;
  },
  onLoadingChange: updateLibraryLoading,
});
const {
  isAudioFile,
  audioView,
  receiveAudio,
  bindAudio,
  leaveAudio,
  hasAudioDraft,
} = createAudioWorkspace({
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
});
const {
  openSearch,
  searchView: onlineSearchView,
  bindSearch: bindOnlineSearch,
} = createSearchWorkspace({
  state,
  player,
  render,
  toast,
  api,
  requestResponse: apiClient.response,
  refreshStatus,
  capabilities,
  openAI: (...args) => importFlows.openAI(...args),
  openFullPdf: (...args) => importFlows.openFullPdf(...args),
  modal,
  closeModal,
  setModalCleanup,
  setScore,
  remember,
  fileDataURL: (file) => importFlows.fileDataURL(file),
  safeLink,
  receiveFile,
});
function searchView() {
  return state.searchScope === "online" ? onlineSearchView() : libraryView();
}
function bindSearch() {
  if (state.searchScope !== "online") return bindLibrary();
  bindOnlineSearch();
  $("[data-back-discovery]")?.addEventListener("click", () => {
    state.searchAbort?.abort();
    state.searchScope = "catalogue";
    state.cloudLibraryDraft = state.cloudLibraryQuery = state.searchQuery;
    render();
    if (!state.cloudLoaded) void syncCloudLibrary();
  });
}
const importFlows = createImportFlows({
  state,
  capabilities,
  player,
  api,
  apiClient,
  modal,
  closeModal,
  requestCloseModal,
  modalEpoch,
  setModalCleanup,
  toast,
  remember,
  setScore,
  refreshStatus,
  syncLocalLibrary,
  taskVault,
  recognitionClient,
  isAudioFile,
  receiveAudio,
  openSearch,
  safeLink,
});
const { openSettings, openImportChooser, openFullScoreTasks } = importFlows;
async function receiveFile(file, source = null) {
  if (!hosted) return importFlows.receiveFile(file, source);
  if (isAudioFile(file)) return receiveAudio(file);
  const owner = accountClient.epoch,
    guest = !accountClient.session;
  const version = ++navigationEpoch;
  player.pause();
  try {
    toast("正在读取乐谱…");
    const { score, warnings } = await readDigitalScore(
      file,
      accountClient,
      owner,
      state.section,
    );
    if (version !== navigationEpoch) return;
    if (!guest) {
      const original = await preserveOriginalFile(file);
      accountClient.checkEpoch(owner);
      if (version !== navigationEpoch) return;
      await remember(score, undefined, original, {
        expectedRevision: 0,
        warnings,
      });
      accountClient.checkEpoch(owner);
    }
    if (version !== navigationEpoch) return;
    setScore(score, warnings, null, { rememberActive: false });
    toast(guest ? "已在本机打开，未保存到账号。" : "乐谱已保存到我的曲库。");
  } catch (error) {
    if (version !== navigationEpoch || error.code === "IDENTITY_CHANGED")
      return;
    toast(error.message || "未能读取乐谱，请重试。", true);
  }
}
const { openExport, openPrintScore } = createScoreOutput({
  state,
  modal,
  closeModal,
  originalNotation,
  download,
  toast,
});
async function refreshStatus() {
  if (!capabilities.localServer) return null;
  try {
    return await apiClient.refreshStatus();
  } catch {
    state.status = null;
    return null;
  }
}
// Desktop browsers download; phones and tablets get the system share sheet.
function download(content, name, type) {
  return deliverFile(toFile(content, name, type));
}
document.addEventListener("keydown", (e) => {
  if (state.opening || $(".discussion-sheet[open]")) return;
  // A pedal or arrow key should not turn pages under the settings dialog.
  // Its own key handler manages Escape and focus traversal.
  if ($('#practice-sidebar[aria-modal="true"]') && !$(".modal")) return;
  if (isLibraryLoading()) {
    if (!e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault();
    return;
  }
  if (e.key === "Escape") {
    if (!$(".modal")) return;
    e.stopImmediatePropagation();
    requestCloseModal();
    return;
  }
  if (
    e.code === "Space" &&
    !["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(
      document.activeElement.tagName,
    ) &&
    !$(".modal")
  ) {
    e.preventDefault();
    if (state.view === "practice") togglePlay();
    return;
  }
  // Page-turn pedals and keyboards: up/down turn the page, left/right step a bar.
  if (
    state.view !== "practice" ||
    $(".modal") ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
  )
    return;
  const turn = { PageDown: 1, ArrowDown: 1, PageUp: -1, ArrowUp: -1 }[e.key];
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (turn && state.renderer?.turnPage) {
    e.preventDefault();
    state.renderer.turnPage(turn);
  } else if (step) {
    e.preventDefault();
    seekMeasure(step);
  }
});
const startupActiveId =
  capabilities.mode === "hosted"
    ? null
    : read(sectionKey("qinban-active-score", startupSection), null);
function openingPanel(error) {
  cancelWarmUp();
  state.opening = true;
  const expired = error?.status === 401 || error?.code === "SESSION_REQUIRED";
  const message = expired
    ? "请先登录保存这份乐谱的账号。"
    : error?.status === 404
      ? "乐谱已移除，或当前账号无法访问。"
      : error?.name === "TimeoutError"
        ? "加载超时，请检查网络后重试。"
        : error instanceof TypeError
          ? "网络连接中断，请检查后重试。"
          : error?.message;
  $("#app").innerHTML = `<main class="score-opening">
    <div role="${error ? "alert" : "status"}">${icon(error ? "file-music" : "loader-circle", error ? "" : "spin")}
      <h1>${error ? "暂时无法打开乐谱" : "正在打开乐谱…"}</h1>
      ${
        error
          ? `<p>${esc(message || "请稍后重试。")}</p>
      ${expired ? `<a class="button primary" href="${esc(signInHref(location.pathname + location.search))}">登录后打开</a>` : '<button class="button primary" data-open-retry>重新加载</button>'}`
          : ""
      }
      <a class="button quiet" href="${entryId ? "/#library" : assetURL("/")}">返回${entryId ? "我的曲库" : "选谱"}</a>
    </div></main>`;
  refreshIcons();
  $("[data-open-retry]")?.addEventListener("click", () => void openRequested());
}
async function openRequested() {
  const publicId = new URL(location.href).searchParams.get("score");
  const version = ++navigationEpoch;
  openingPanel();
  try {
    if (
      (entryId !== null && publicId !== null) ||
      entryId === "" ||
      publicId === ""
    )
      throw Error("乐谱链接不完整，请返回选谱。");
    if (entryId) {
      const loaded = await scoreLibrary.loadPractice(null, entryId);
      if (version !== navigationEpoch) return;
      setScore(loaded.score, loaded.warnings, undefined, {
        readSource: loaded.readSource,
        rememberActive: false,
        privateEntry: entryId,
      });
    } else {
      // A direct staff link can fetch notation and score in parallel. A
      // rendering failure is handled on the sheet, never by the score loader.
      if (route.get("mode") === "staff" && isPublicScoreId(publicId))
        void fontsReady.then(undefined, () => {});
      const score = await loadPublicScore(publicId);
      if (version !== navigationEpoch) return;
      setScore(score, [], null, {
        rememberActive: false,
        publicScore: publicId,
        mode: route.get("mode") || "numbered",
      });
      recordPublicScore(publicId);
    }
    if (hosted && publicId) {
      await accountClient
        .initialize({ signal: AbortSignal.timeout(12000) })
        .catch(() => {});
      if (version === navigationEpoch && route.get("comments") === "1")
        openComments();
    }
    if (!hosted && version === navigationEpoch)
      void syncLocalLibrary().catch(() => {});
  } catch (error) {
    if (version === navigationEpoch) openingPanel(error);
  }
}
function importDialog() {
  const pictures = route.get("import") === "photo" && capabilities.recognition;
  modal(
    pictures ? "图片识谱" : "导入乐谱",
    `<div class="import-choices"><button class="import-choice" data-pick-score>
    <strong>${pictures ? "选择图片或 PDF" : "选择数字乐谱"}</strong>
    <span>${pictures ? "支持 PNG、JPEG、WebP 和 PDF" : "支持 MusicXML、MXL、MIDI 和琴伴 JSON"}</span></button></div>`,
  );
  $("[data-pick-score]").onclick = () => {
    const input = $("#file-input");
    input.accept = pictures
      ? ".pdf,.png,.jpg,.jpeg,.webp"
      : ".xml,.musicxml,.mxl,.mid,.midi,.json";
    input.click();
  };
}
function start() {
  const tasks = taskVault.initialize().catch(() => {});
  if (requested) return openRequested();
  const view = ["audio", "library", "search"].includes(route.get("view"))
    ? route.get("view")
    : "practice";
  setScore(state.score, [], undefined, { rememberActive: false, view });
  if (route.has("import")) importDialog();
  if (view === "search") void syncCloudLibrary();
  const startupNavigation = navigationEpoch;
  const startupModal = modalEpoch();
  return Promise.all([refreshSessionAndLibrary(), tasks])
    .then(async () => {
      if (!startupActiveId || view !== "practice" || route.has("import"))
        return;
      const chosen = scoreLibrary.records.find(
        (record) => record.id === startupActiveId,
      );
      if (
        chosen &&
        navigationEpoch === startupNavigation &&
        modalEpoch() === startupModal &&
        state.view === "practice" &&
        state.section === startupSection &&
        state.score.id ===
          (startupSection === "guitar" ? guitarStarterScore : starterScore).id
      )
        await openLibraryScore(chosen.id);
    })
    .catch((error) => toast(error.message, true));
}
export const startupReady = start();
function refreshSessionAndLibrary() {
  if (!hosted || state.view === "library") return syncLocalLibrary();
  return accountClient.initialize({ signal: AbortSignal.timeout(12000) });
}
window.addEventListener("focus", () => {
  if (!state.opening) void refreshSessionAndLibrary().catch(() => {});
});
window.addEventListener("pagehide", () => {
  leavingPage = true;
  cancelWarmUp();
  stopLibraryPreview();
  player.pause();
  leaveAudio(true);
  if (!state.opening) rememberPractice();
});
window.addEventListener("pageshow", (event) => {
  leavingPage = false;
  if (event.persisted && state.view === "audio") render();
  if (event.persisted && state.view === "practice") scheduleWarmUp();
});
document.addEventListener("visibilitychange", scheduleWarmUp);
if (accountClient) {
  window.addEventListener("pagehide", () => accountClient.clearLocal());
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      if (entryId) void openRequested();
      else void refreshSessionAndLibrary().catch(() => {});
    }
  });
}
