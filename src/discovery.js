import "./viewport.js";
import { assetURL, brandMarkURL } from "../lib/asset-url.mjs";
import { PUBLIC_SCORE_IDS } from "../lib/discovery-catalog.mjs";
import { capabilities } from "./capabilities.js";
import { esc, icon, read, refreshIcons, savePreference } from "./ui.js";
import { createScorePreview } from "./score-preview.js";
import {
  matchingScores,
  loadCatalogue,
  loadPublicScore,
  readFavourites,
  toggleFavourite,
  lastPublicScore,
} from "./public-scores.js";
import { practiceURL } from "./score-shelf.js";
import "./tokens.css";
import "./discovery.css";

const featured = PUBLIC_SCORE_IDS[0];
const modeNames = { numbered: "简谱", staff: "五线谱" };
const categories = ["推荐", "入门", "进阶", "吉他", "收藏"];
// Two songs per row on taller iPads. Reserve space for the header, artwork,
// filters and next-page control and avoid an empty lower third of the page.
function firstPageSize() {
  if (
    window.innerWidth < 741 ||
    window.innerWidth > 1400 ||
    window.innerHeight < 1024
  )
    return 10;
  return 2 * Math.min(10, Math.floor((window.innerHeight - 540) / 80));
}
const time = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const cover = (item) =>
  `<span class="discover-cover" aria-hidden="true" style="--cover-x:${(item.art % 3) * 50}%;--cover-y:${Math.floor(item.art / 3) * 50}%"><img src="${assetURL("/images/score-covers.webp")}" alt="" decoding="sync" draggable="false" /></span>`;
const privateArt = (row) => (parseInt(row.entryId.slice(0, 6), 16) || 0) % 9;

export function mountDiscovery(
  root,
  { client, signIn, showComments, privateArea, privateRecord } = {},
) {
  const hosted = !!client;
  const practice = hosted ? "/practice.html" : assetURL("/");
  const url = (view) => `${practice}?view=${view}`;
  const initial = history.state?.discovery || {};
  let items = [],
    favourites = readFavourites(),
    category = categories.includes(initial.category)
      ? initial.category
      : "推荐";
  let mode = read("qinban-mode", "numbered") === "staff" ? "staff" : "numbered",
    limit = Math.max(initial.limit || 0, firstPageSize()),
    requestId = 0;
  const active = () => hosted && location.hash === "#library";
  const $ = (s) => root.querySelector(s);
  const privateId = (id) =>
    hosted && id?.startsWith("entry/") ? id.slice(6) : null;
  const practiceHref = (id) =>
    privateId(id)
      ? practiceURL(privateId(id))
      : `${practice}?score=${encodeURIComponent(id)}&mode=${id.startsWith("guitar-") ? "tab" : mode}`;
  const nav = `<nav class="discover-nav" aria-label="主要导航">
    <a data-home href="${assetURL("/")}">${icon("disc-3")}<span>发现</span></a>
    <a data-my-library href="${hosted ? "#library" : url("library")}">${icon("library")}<span>我的曲库</span></a>
    <a href="${url("audio")}">${icon("audio-lines")}<span>音频转谱</span></a>
    <a data-resume href="${url("practice")}">${icon("piano")}<span>练习室</span></a></nav>`;
  const tools = [
    ["audio-lines", "音频转谱", "从录音生成乐谱", url("audio")],
    ...(!capabilities.localServer && !hosted
      ? []
      : [
          [
            "scan-line",
            "图片识谱",
            "拍照或选择 PDF",
            hosted ? "/recognition.html" : url("practice") + "&import=photo",
          ],
        ]),
    [
      "file-plus-2",
      "导入乐谱",
      "MIDI、MusicXML",
      url("practice") + "&import=score",
    ],
    ["heart", "我的收藏", "此设备的公开谱", "#favourites"],
  ];
  const play = (id, title, label = "") =>
    `<button type="button" class="discover-play" data-listen="${esc(id)}" data-song="${esc(title)}" aria-label="试听${esc(title)}">${icon("play")}${label ? `<span>${label}</span>` : ""}</button>`;
  root.classList.add("discovery");
  root.innerHTML = `<header class="discover-header"><div class="discover-wrap">
      <a class="discover-brand" aria-label="琴伴首页" href="${assetURL("/")}"><img alt="" width="34" height="34" src="${brandMarkURL}"><span>琴伴</span></a>
      ${nav}
      <label class="discover-search">${icon("search")}<input type="search" id="discover-query" autocomplete="off" placeholder="搜索曲名、作曲家" aria-label="搜索公开乐谱" maxlength="100" value="${esc(initial.query || "")}"></label>
      ${hosted ? `<a class="discover-profile" href="${esc(signIn())}" aria-label="登录">${icon("user-round")}<span>登录</span></a>` : `<a class="discover-profile" href="${url("search")}" aria-label="更多曲谱">${icon("book-open")}<span>更多曲谱</span></a>`}
    </div></header>
    <div class="discover-scroll">
    <main class="discover-wrap discover-main">
      <div data-discover-notice role="status"></div>
      <section class="discover-pane" aria-label="发现乐谱">
        <div class="discover-lead">
          <section class="discover-feature" aria-label="本期推荐">
            <h1><a data-feature-link href="${practiceHref(featured)}">致爱丽丝</a></h1>
            <p>贝多芬 <span aria-hidden="true">·</span> 钢琴独奏</p>
            <div class="discover-actions">
              <a data-feature-link href="${practiceHref(featured)}">${icon("book-open")}<span>看${modeNames[mode]}</span></a>
              ${play(featured, "致爱丽丝", "试听")}
            </div>
          </section>
          <div class="discover-tools">${tools.map(([symbol, title, caption, href]) => `<a href="${esc(href)}" ${href === "#favourites" ? "data-favourites" : ""}><span>${icon(symbol)}</span><strong>${title}</strong><small>${caption}</small></a>`).join("")}</div>
        </div>
        <section class="discover-collection" id="discover-list">
          <div class="discover-heading"><h2 tabindex="-1">精选乐谱</h2>
            <div class="discover-modes" role="group" aria-label="打开钢琴谱时使用的谱式">${Object.entries(
              modeNames,
            )
              .map(
                ([key, label]) =>
                  `<button type="button" data-notation="${key}" aria-pressed="${mode === key}">${label}</button>`,
              )
              .join("")}</div>
          </div>
          <div class="discover-filters" role="group" aria-label="筛选公开乐谱">${categories.map((key) => `<button data-category="${key}" aria-pressed="${category === key}">${key}</button>`).join("")}</div>
          <div class="discover-results" aria-busy="true"><p role="status">正在加载曲目…</p></div>
        </section>
      </section>
      <section data-personal hidden></section>
      <div class="discover-status" role="status" aria-live="polite"></div>
    </main>
    <footer class="discover-wrap discover-footer">
      ${hosted ? '<a href="#support">帮助与反馈</a><a href="/privacy.html">隐私政策</a><a href="/terms.html">用户协议</a>' : `<a href="${url("search")}">浏览完整曲库</a>`}
      <a href="${assetURL("/audio/piano/ATTRIBUTION.txt")}">钢琴音源</a>
    </footer></div><div class="discover-player" hidden></div>`;
  const search = $("#discover-query"),
    results = $(".discover-results"),
    status = $(".discover-status");
  const bar = $(".discover-player");
  let timer,
    discoveryTop = initial.top || 0;
  const notice = (text) => {
    status.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => {
      status.textContent = "";
    }, 4200);
  };
  function controls() {
    for (const button of root.querySelectorAll("[data-listen]")) {
      const on = button.dataset.listen === preview.id;
      const playing = on && preview.state === "playing";
      const waiting = on && preview.state === "loading";
      const label = waiting
        ? "取消加载"
        : playing
          ? "暂停"
          : on && preview.state === "paused"
            ? "继续试听"
            : "试听";
      if (button.dataset.state === label) continue;
      button.dataset.state = label;
      button.setAttribute("aria-label", label + button.dataset.song);
      button.classList.toggle("is-playing", playing);
      button.classList.toggle("is-loading", waiting);
      button.innerHTML =
        icon(waiting ? "loader-circle" : playing ? "pause" : "play") +
        (button.closest(".discover-actions,.shelf-actions")
          ? `<span>${waiting ? "取消" : playing ? "暂停" : on && preview.state === "paused" ? "继续" : "试听"}</span>`
          : "");
    }
    refreshIcons();
  }
  let privateItem;
  const preview = createScorePreview({
    async read(id, signal) {
      const entryId = privateId(id);
      if (!entryId) return loadPublicScore(id, signal);
      const epoch = client.epoch;
      const expected = privateItem?.documentId;
      if (!expected || !client.session) throw Error("请登录后重新选择乐谱。");
      const [entry, { toPracticeScore }] = await Promise.all([
        client.json("/library/entries/" + encodeURIComponent(entryId), {
          signal,
          expectedEpoch: epoch,
        }),
        import("../lib/score-document.ts"),
      ]);
      client.checkEpoch(epoch);
      if (
        entry.summary?.entryId !== entryId ||
        entry.summary?.documentId !== expected ||
        entry.document?.id !== expected
      )
        throw Error("曲目已更改，请刷新曲库。");
      return toPracticeScore(entry.document);
    },
    isGuitar: (id) =>
      privateId(id)
        ? privateItem?.instrument === "guitar"
        : id.startsWith("guitar-"),
    change({ id, state, message }) {
      const item = privateId(id)
        ? privateItem
        : items.find((i) => i.id === id) ||
          (id === featured ? { id, title: "致爱丽丝", art: 0 } : null);
      bar.hidden = !item || state === "idle";
      root.classList.toggle("has-preview", !bar.hidden);
      bar.innerHTML = bar.hidden
        ? ""
        : `<div>${cover(item)}<a href="${practiceHref(id)}"><strong>${esc(item.title)}</strong><small>${esc(message || { loading: "正在加载…", playing: "正在试听", paused: "已暂停", error: "加载失败，点击重试" }[state])}</small></a>
        <span class="preview-time"></span>${play(item.id, item.title)}
        <button data-close-preview aria-label="关闭试听">${icon("x")}</button><progress max="1" value="0" aria-label="试听进度"></progress></div>`;
      if (bar.hidden && message) notice(message);
      controls();
    },
    frame(elapsed, total) {
      const progress = $(".discover-player progress");
      if (!progress || !(total > 0)) return;
      progress.value = elapsed / total;
      const stamp = time(elapsed) + " / " + time(total);
      if ($(".preview-time").textContent !== stamp)
        $(".preview-time").textContent = stamp;
    },
  });
  function paint() {
    const query = search.value.trim();
    const visible = matchingScores(items, query, category, favourites);
    $(".discover-lead").hidden = !!query || category === "收藏";
    $(".discover-heading h2").textContent = query
      ? `搜索结果 · ${visible.length}`
      : category === "收藏"
        ? "本机收藏"
        : "精选乐谱";
    for (const b of root.querySelectorAll("[data-category]"))
      b.setAttribute("aria-pressed", String(category === b.dataset.category));
    for (const b of root.querySelectorAll("[data-notation]"))
      b.setAttribute("aria-pressed", String(mode === b.dataset.notation));
    for (const a of root.querySelectorAll("[data-feature-link]"))
      a.href = practiceHref(featured);
    const last = lastPublicScore();
    if (last && items.some((i) => i.id === last))
      $("[data-resume]").href = practiceHref(last);
    $(".discover-actions a span").textContent = "看" + modeNames[mode];
    if ($(".discover-player a"))
      $(".discover-player a").href = practiceHref(preview.id);
    if (!items.length) return;
    const rows = visible
      .slice(0, limit)
      .map((item) => {
        const { id, title, composer, tempo, meter, level } = item;
        const saved = favourites.has(id);
        return `<article class="discover-row">
          <a class="discover-open" data-go="${id}" href="${practiceHref(id)}" aria-label="打开${esc(title)}，${level === "吉他" ? "六线谱" : modeNames[mode]}">
          ${cover(item)}<span class="discover-info"><strong>${esc(title)}</strong><small>${esc(composer)}<span>${level}</span><span>${esc(meter)}</span><span class="discover-bpm">${esc(tempo)} BPM</span></small></span></a>
          ${hosted ? `<button class="discover-discuss" data-discuss="${id}" aria-label="查看${esc(title)}的评论">${icon("message-circle")}</button>` : ""}
          <button class="discover-heart" data-heart="${id}" aria-pressed="${saved}" aria-label="${saved ? "取消收藏" : "收藏"}${esc(title)}">${icon("heart")}</button>
          ${play(id, title)}
        </article>`;
      })
      .join("");
    results.innerHTML = rows
      ? `<div class="discover-songs">${rows}</div>${visible.length > limit ? `<button class="discover-more" data-next>查看更多乐谱 ${icon("chevron-down")}</button>` : ""}`
      : `<div class="discover-empty"><p>${category === "收藏" && !query ? "还没有收藏的乐谱。点曲名旁的爱心，就能在这台设备上找到它。" : "没有找到匹配的乐谱，试试曲名或作曲家。"}</p><button data-reset>查看全部乐谱</button></div>`;
    results.setAttribute("aria-busy", "false");
    controls();
  }
  function remember() {
    const top = $(".discover-pane").hidden
      ? discoveryTop
      : $(".discover-scroll").scrollTop;
    history.replaceState(
      {
        ...history.state,
        discovery: { query: search.value, category, limit, top },
      },
      "",
    );
  }
  async function load() {
    const version = ++requestId;
    results.setAttribute("aria-busy", "true");
    try {
      const next = await loadCatalogue();
      if (version !== requestId) return;
      items = next;
      paint();
      if (discoveryTop && !$(".discover-pane").hidden)
        $(".discover-scroll").scrollTop = discoveryTop;
    } catch {
      if (version !== requestId) return;
      results.setAttribute("aria-busy", "false");
      results.innerHTML =
        '<div class="discover-empty" role="alert"><p>暂时无法载入目录，请检查网络后重试。</p><button data-reload>重新加载</button></div>';
    }
  }
  function showPane() {
    const privateView =
      hosted &&
      (active() ||
        location.hash === "#support" ||
        new URL(location.href).searchParams.has("feedbackJob"));
    const changed = $(".discover-pane").hidden !== privateView;
    const scroll = $(".discover-scroll");
    if (changed && privateView) discoveryTop = scroll.scrollTop;
    $(".discover-pane").hidden = privateView;
    $("[data-personal]").hidden = !privateView;
    $(".discover-search").hidden = privateView;
    $("[data-home]").setAttribute(
      "aria-current",
      privateView ? "false" : "page",
    );
    $("[data-my-library]").setAttribute(
      "aria-current",
      privateView ? "page" : "false",
    );
    if (privateView !== Boolean(privateId(preview.id))) preview.pause(true);
    if (!privateView) privateItem = null;
    if (changed) scroll.scrollTop = privateView ? 0 : discoveryTop;
    if (active() && location.hash === "#library" && previousHash === "#support")
      scroll.scrollTop = 0;
    previousHash = location.hash;
    if (privateView && location.hash === "#support")
      requestAnimationFrame(() => $("#support")?.scrollIntoView());
    else if (location.hash === "#favourites") {
      category = "收藏";
      search.value = "";
      paint();
      $(".discover-heading h2").focus();
    }
  }
  let previousHash;
  privateArea?.($("[data-personal]"));
  search.addEventListener("input", () => {
    limit = firstPageSize();
    paint();
    $(".discover-scroll").scrollTop = 0;
  });
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button,a");
    if (!b) return;
    const d = b.dataset;
    if (b.matches("[data-home]") && hosted && location.hash) {
      e.preventDefault();
      history.pushState(null, "", assetURL("/"));
      showPane();
      return;
    }
    if (b.matches("a")) remember();
    if (d.listen) {
      const entry = privateId(d.listen);
      if (entry) {
        const row = privateRecord(entry);
        if (row) privateItem = { ...row, id: d.listen, art: privateArt(row) };
        else if (privateItem?.id !== d.listen) return;
      }
      void preview.toggle(d.listen);
    }
    if ("closePreview" in d) preview.pause(true);
    if ("reload" in d) {
      b.disabled = true;
      b.textContent = "正在加载…";
      void load();
    }
    if (d.heart) {
      try {
        favourites = toggleFavourite(d.heart);
        paint();
        (
          root.querySelector(`[data-heart="${d.heart}"]`) ||
          $(".discover-heading h2")
        ).focus({ preventScroll: true });
        notice(favourites.has(d.heart) ? "已收藏到这台设备" : "已取消收藏");
      } catch (error) {
        notice(error.message);
      }
    }
    if (d.discuss) {
      preview.pause();
      void showComments?.(
        items.find((i) => i.id === d.discuss),
        b,
      );
    }
    if (d.notation) {
      mode = d.notation;
      savePreference("qinban-mode", mode);
      paint();
    }
    if ("favourites" in d || d.category || "reset" in d) {
      if ("favourites" in d) {
        e.preventDefault();
        search.value = "";
      }
      if ("reset" in d) search.value = "";
      category = d.category || ("favourites" in d ? "收藏" : "推荐");
      limit = firstPageSize();
      paint();
      if (!d.category) {
        $(".discover-scroll").scrollTop = 0;
        $(".discover-heading h2").focus({ preventScroll: true });
      }
    }
    if ("next" in d) {
      const old = limit;
      limit += 10;
      paint();
      root
        .querySelectorAll(".discover-open")
        [old]?.focus({ preventScroll: true });
    }
  });
  window.addEventListener("hashchange", showPane);
  window.addEventListener("resize", () => {
    const count = firstPageSize();
    // Never remove a row the reader has revealed, or replace a focused link.
    if (
      count <= limit ||
      results.contains(document.activeElement) ||
      document.querySelector(".discussion-sheet[open]")
    )
      return;
    limit = count;
    if (items.length && !$(".discover-pane").hidden) paint();
  });
  window.addEventListener("pagehide", () => preview.pause(true));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) preview.pause();
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      favourites = readFavourites();
      mode = read("qinban-mode", mode) === "staff" ? "staff" : "numbered";
      paint();
      showPane();
    }
  });
  window.addEventListener("storage", (e) => {
    if (e.key === "qinban-public-hearts-v1") {
      favourites = readFavourites();
      paint();
    }
  });
  showPane();
  refreshIcons();
  void load();
  return {
    showPane,
    notice,
    controls,
    shelfOptions: {
      preview: (row, name) => play("entry/" + row.entryId, name, "试听"),
      cover: (row, name) =>
        `<a class="private-cover" tabindex="-1" aria-label="打开${esc(name)}" href="${practiceURL(row.entryId)}">${cover({ art: privateArt(row) })}</a>`,
    },
    updateIdentity() {
      if (privateId(preview.id)) preview.pause(true);
      privateItem = null;
      const profile = $(".discover-profile");
      const signed = client.session;
      profile.href = signed ? "/account.html" : signIn();
      profile.querySelector("span").textContent = signed ? "我的账号" : "登录";
      profile.setAttribute("aria-label", signed ? "我的账号" : "登录");
    },
  };
}
