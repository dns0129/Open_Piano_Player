// Run with scripts/check-store-app.mjs --ipad [--webkit]. Only the isolated
// loopback server is reachable. Resize one live tab as in Split View.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const sizes = [
  [834, 1194],
  [1194, 834],
  [744, 1133],
  [1024, 768],
  [768, 1024],
  [1024, 1366],
  [1366, 1024],
  [820, 1080],
  [1133, 660],
  [744, 580],
  [700, 500],
  [600, 540],
  [960, 640],
  [981, 720],
  [507, 768],
  [500, 500],
  [1400, 900],
  [375, 768],
];

// The long test piece has 105 bars. DOM measure indices are zero-based, while
// the page numbers below use the one-based labels seen by the reader.
export async function checkScorePage(
  page,
  name,
  first,
  mode,
  issues,
  total = 105,
) {
  const { width, height } = page.viewportSize();
  if (width < 500 || width > 1400 || height < 500 || first == null) return;
  const expected = Array.from(
    { length: Math.min(16, total - first + 1) },
    (_, i) => first + i,
  );
  const counter = `${(first - 1) / 16 + 1} / ${Math.ceil(total / 16)}`;
  // A fold can change the paper's height even when the first measure
  // stays the same. Don't mistake the previous frame for the new layout.
  if (name.includes("keyboard") || name.includes("focus")) {
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
  }
  // A turn can involve native scroll snapping and deferred SVG engraving.
  await page
    .waitForFunction(
      ({ first, counter }) => {
        const paper = document.querySelector("#notation");
        if (!paper) return false;
        const { top, bottom } = paper.getBoundingClientRect();
        const rows = [...paper.querySelectorAll(".notation-system")].filter(
          (row) => {
            const box = row.getBoundingClientRect();
            return box.bottom > top + 1 && box.top < bottom - 1;
          },
        );
        return (
          rows[0]?.querySelector(".notation-measure[data-measure]")?.dataset
            .measure === String(first - 1) &&
          rows[0]?.closest(".notation-page")?.clientHeight ===
            paper.clientHeight &&
          document.querySelector(".score-pagination output")?.textContent ===
            counter &&
          rows.every((row) => row.querySelector("svg")) &&
          Math.abs(paper.scrollTop - ((first - 1) / 16) * paper.clientHeight) <=
            1
        );
      },
      { first, counter },
      { timeout: 5000 },
    )
    .catch(() => issues.push(name + " page turn did not settle"));
  const result = await page.evaluate(() => {
    const paper = document.querySelector("#notation");
    if (!paper) return null;
    const bounds = paper.getBoundingClientRect();
    const heading = document.querySelector(".practice-score-heading");
    const rect = (box) => [box.left, box.top, box.right, box.bottom];
    const inside = (box, area) =>
      box.width > 0 &&
      box.height > 0 &&
      box.left >= area.left - 1 &&
      box.right <= area.right + 1 &&
      box.top >= area.top - 1 &&
      box.bottom <= area.bottom + 1;
    const rows = [];
    for (const row of paper.querySelectorAll(".notation-system")) {
      const box = row.getBoundingClientRect();
      if (box.bottom <= bounds.top + 1 || box.top >= bounds.bottom - 1)
        continue;
      const svg = row.querySelector("svg");
      const ink = svg?.getBoundingClientRect();
      const digit = svg?.querySelector('.notation-pitch[text-anchor="middle"]');
      const transform = svg?.getScreenCTM();
      const measures = [
        ...row.querySelectorAll("svg .notation-measure[data-measure]"),
      ];
      const scroller = row.closest(".notation-row") || row;
      rows.push({
        box: rect(box),
        svg: ink && rect(ink),
        viewBox: svg?.getAttribute("viewBox"),
        digitPixels:
          digit && Number(digit.getAttribute("font-size")) * transform.d,
        widthUsed:
          svg && (svg.viewBox.baseVal.width * transform.a) / bounds.width,
        outside:
          ink &&
          measures
            .filter((m) => !inside(m.getBoundingClientRect(), ink))
            .map((m) => ({
              index: Number(m.dataset.measure) + 1,
              box: rect(m.getBoundingClientRect()),
              parts: [...m.children]
                .filter((el) => {
                  const bounds = el.getBoundingClientRect();
                  return (
                    bounds.width > 0 &&
                    bounds.height > 0 &&
                    !inside(bounds, ink)
                  );
                })
                .map((el) => [
                  el.tagName,
                  el.getAttribute("class"),
                  rect(el.getBoundingClientRect()),
                ])
                .slice(0, 6),
            })),
        bars: measures.map((m) => Number(m.dataset.measure) + 1),
        complete:
          inside(box, bounds) &&
          !!ink &&
          inside(ink, box) &&
          getComputedStyle(svg).visibility === "visible" &&
          measures.every((m) => inside(m.getBoundingClientRect(), ink)),
        overflow: scroller.scrollWidth - scroller.clientWidth,
        scrollLeft: scroller.scrollLeft,
      });
    }
    return {
      paper: rect(bounds),
      pageHeight: paper.clientHeight,
      heading: heading && rect(heading.getBoundingClientRect()),
      counter: heading?.querySelector(".score-pagination output")?.textContent,
      scrollTop: paper.scrollTop,
      overflow: paper.scrollWidth - paper.clientWidth,
      zoom: document.querySelector("[data-zoom-value]")?.textContent,
      mode: paper.querySelector("[data-mode]")?.dataset.mode,
      highlighted: paper.querySelectorAll(".notation-measure.is-current")
        .length,
      current:
        Number(
          paper.querySelector(".notation-measure.is-current")?.dataset.measure,
        ) + 1,
      rows,
    };
  });
  const fail = (reason) => issues.push(name + " " + reason);
  if (!result) {
    fail("missing score paper");
    return;
  }
  if (result.zoom !== "100%") fail("expected the default 100% zoom");
  if (result.mode !== mode) fail("expected " + mode + " notation");
  if (result.highlighted !== 1) fail("expected a single selected measure");
  if (
    (first === 49 || first === 65) &&
    !name.includes("-turn-") &&
    result.current !== 50
  )
    fail("lost the selected measure");
  if (result.counter !== counter)
    fail("page counter does not match the visible measures");
  if (Math.abs(result.scrollTop - ((first - 1) / 16) * result.pageHeight) > 1)
    fail("scroll did not snap to the start of the page");
  if (
    !result.heading ||
    result.heading[1] < -1 ||
    result.heading[3] > result.paper[1] + 1 ||
    result.heading[3] <= result.heading[1]
  )
    fail("score heading is hidden or overlaps the paper");
  if (result.overflow > 1) fail("paper requires horizontal scrolling");
  const expectedRows = [];
  for (let i = 0; i < expected.length; i += 4)
    expectedRows.push(expected.slice(i, i + 4));
  const actual = result.rows.map((row) => row.bars);
  if (JSON.stringify(actual) !== JSON.stringify(expectedRows))
    fail(
      "expected " +
        JSON.stringify(expectedRows) +
        ", saw " +
        JSON.stringify(actual),
    );
  for (const [index, row] of result.rows.entries()) {
    if (!row.complete) fail("clipped or missing SVG on line " + (index + 1));
    if (
      (name.startsWith("dense-numbered-") ||
        name === "short-numbered-1194x834" ||
        name === "numbered-opening-keyboard-1194x834" ||
        name === "numbered-500x500" ||
        name === "numbered-700x500") &&
      !(row.digitPixels >= 10)
    )
      fail(`small digits on line ${index + 1}: ${row.digitPixels}`);
    if (name === "staff-first-1194x834" && !(row.widthUsed >= 0.85))
      fail(`excess staff margins on line ${index + 1}: ${row.widthUsed}`);
    if (row.overflow > 1 || Math.abs(row.scrollLeft) > 1)
      fail("horizontal scrolling on line " + (index + 1));
    if (index && row.box[1] < result.rows[index - 1].box[3] - 1)
      fail("overlapping score lines");
  }
  return { expected: expectedRows, ...result };
}

async function scrubToMiddle(page, expectedMeasure) {
  await page.locator("#seek").evaluate((t) => {
    t.value = String(Number(t.max) * 0.47);
    t.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page
    .locator(
      `#notation .notation-measure.is-current[data-measure="${expectedMeasure - 1}"]`,
    )
    .waitFor();
}

export async function seekMiddle(page) {
  await scrubToMiddle(page, 50);
}

async function checkMovingKeyboard(page, shot, mode) {
  const keyboard = '.practice-layout-bar [data-layout="keyboard"]';
  const position = await page.inputValue("#seek");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  try {
    // Turn forward during a fold. Turn back immediately, before WebKit's
    // first resize notification. Both must land on exact page boundaries.
    for (const direction of [1, -1]) {
      await page.tap(keyboard);
      assert.equal(
        await page.getAttribute(keyboard, "aria-expanded"),
        String(direction === 1),
      );
      if (direction === 1) {
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
        );
        await page.tap('[data-page-step="1"]');
      } else await page.keyboard.press("PageUp");
      await page.waitForTimeout(600);
      await shot(
        mode + (direction === 1 ? "-opening-keyboard" : "-closing-keyboard"),
        true,
        direction === 1 ? 65 : 49,
      );
      assert.equal(await page.inputValue("#seek"), position);
    }
  } finally {
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
}

async function checkLoopScrub(page, shot, mode) {
  // The player clamps a seek outside the first four bars to the loop start.
  // Turn away from page one first to exercise the manual-turn override.
  const toggle = page.locator(".playback-dock [data-quick-loop]");
  await toggle.tap();
  assert.ok(await page.locator("#loop").isChecked());
  await page.tap('[data-page-step="1"]');
  await shot(mode + "-loop-turn", false, 17);
  await scrubToMiddle(page, 1);
  assert.equal(Number(await page.inputValue("#seek")), 0);
  await shot(mode + "-loop-return", true, 1);
  await toggle.tap();
  assert.ok(!(await page.locator("#loop").isChecked()));
  // Browsing while paused must not seek. Explicit Play with auto-follow on
  // should bring the playhead back into view at once.
  await page.tap('[data-page-step="1"]');
  await shot(mode + "-browse-paused", false, 17);
  assert.equal(Number(await page.inputValue("#seek")), 0);
  await page.tap("#play");
  await page.locator("#play.playing").waitFor();
  await page
    .locator(".score-pagination output")
    .filter({ hasText: /^1 \/ 7$/ })
    .waitFor({ timeout: 2200 });
  await page.tap("#play");
  await page.locator('#play[aria-label="播放"]').waitFor();
  await shot(mode + "-resume-play", true, 1);
  await page.tap("#restart");
}

export async function scrollToMeasure72(page) {
  await page.locator("#notation").evaluate((paper) => {
    const row = [...paper.querySelectorAll(".notation-system")].find(
      (r) =>
        Number(r.dataset.firstMeasure) <= 71 &&
        Number(r.dataset.lastMeasure) >= 71,
    );
    const target = row.closest(".notation-page");
    paper.scrollTop +=
      target.getBoundingClientRect().top -
      paper.getBoundingClientRect().top +
      8;
  });
}

export async function checkPageTurns(page, shot, mode, resize) {
  const { width, height } = page.viewportSize();
  const next = '[data-page-step="1"]';
  const previous = '[data-page-step="-1"]';
  const turn = async (selector, first, label) => {
    await page.tap(selector);
    await shot(mode + "-" + label, true, first);
  };
  await turn(next, 17, "second");
  await resize(834, 1194);
  await shot(mode + "-second", true, 17);
  await resize(width, height);
  await turn(previous, 1, "first");
  await page.keyboard.press("PageDown");
  await shot(mode + "-page-down", true, 17);
  await page.keyboard.press("PageUp");
  await shot(mode + "-page-up", true, 1);
  for (let first = 17; first <= 97; first += 16)
    await turn(next, first, "turn-" + first);
  for (const [w, h] of [
    [834, 1194],
    [507, 768],
  ]) {
    await resize(w, h);
    await shot(mode + "-last", true, 97);
  }
  await resize(width, height);
  await turn(previous, 81, "previous");
  await page.tap("#restart");
  await shot(mode + "-restart", true, 1);
}
export async function checkIPad(page, engine, sample) {
  const folder = "output/ipad-layout/" + engine;
  await mkdir(folder, { recursive: true });
  const report = [],
    issues = [];
  let scoreMode = "numbered";
  const visible = (s) => page.locator(s).first().waitFor();
  const windowSize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    // Wait beyond the score resize debounce. Motion is reduced by this context.
    await page.waitForTimeout(230);
  };
  const shot = async (view, capture = true, first = null, total = 105) => {
    const { width, height } = page.viewportSize();
    const name = `${view}-${width}x${height}`;
    const scorePage = await checkScorePage(
      page,
      name,
      first,
      scoreMode,
      issues,
      total,
    );
    if (await page.locator("#notation .notation-system").count()) {
      // First paint is lazy. Every visible row must actually receive notes.
      await page
        .waitForFunction(
          () => {
            const paper = document
              .querySelector("#notation")
              .getBoundingClientRect();
            const rows = [
              ...document.querySelectorAll("#notation .notation-system"),
            ].filter((row) => {
              const r = row.getBoundingClientRect();
              return r.bottom > paper.top + 1 && r.top < paper.bottom - 1;
            });
            return (
              rows.length > 0 && rows.every((row) => row.querySelector("svg"))
            );
          },
          null,
          { timeout: 4000 },
        )
        .catch(() => issues.push(name + " visible rows remained blank"));
    }
    const record = await page.evaluate(() => {
      const box = (s) => {
        const el = document.querySelector(s);
        if (
          !el ||
          !el.getClientRects().length ||
          getComputedStyle(el).visibility !== "visible"
        )
          return null;
        const b = el.getBoundingClientRect();
        return {
          x: Math.round(b.x),
          y: Math.round(b.y),
          w: Math.round(b.width),
          h: Math.round(b.height),
          overflow: el.scrollWidth - el.clientWidth,
        };
      };
      const bars = [
        ".discover-header",
        ".discover-feature",
        ".discover-open",
        ".discover-row",
        ".discover-nav",
        ".discover-actions",
        ".app-header",
        ".practice-layout-bar",
        ".notation-switch button",
        ".practice-layout-bar .score-zoom",
        ".notation-measure.is-current",
        ".notation-measure.is-current .notation-measure-shade",
        "#notation",
        ".practice-sidebar",
        ".playback-dock",
        "#play",
        "#seek",
        ".practice-keyboard",
        ".transcribe-body",
        ".discussion-sheet",
      ];
      return {
        viewport: [innerWidth, innerHeight],
        visualHeight: window.visualViewport?.height,
        cssHeight:
          document.documentElement.style.getPropertyValue("--app-height"),
        scroll: document.getElementById("notation")?.scrollTop,
        overflow: document.documentElement.scrollWidth - innerWidth,
        boxes: Object.fromEntries(bars.map((s) => [s, box(s)])),
        rows: [...document.querySelectorAll(".discover-row")].filter(
          (row) => row.getBoundingClientRect().bottom <= innerHeight,
        ).length,
        lines: [
          ...document.querySelectorAll("#notation .notation-system"),
        ].filter((row) => {
          const b = row.getBoundingClientRect(),
            paper = document.querySelector("#notation").getBoundingClientRect();
          return b.top >= paper.top && b.bottom <= paper.bottom;
        }).length,
        errors: document.querySelectorAll(".notation-error").length,
      };
    });
    record.scorePage = scorePage;
    report.push({ name, ...record });
    if (capture) await page.screenshot({ path: folder + "/" + name + ".png" });
    const check = (condition, label) => {
      if (!condition) {
        issues.push(name + " " + label);
        console.error(
          name,
          label,
          record.viewport,
          record.visualHeight,
          record.cssHeight,
          record.boxes[".playback-dock"],
        );
      }
    };
    check(
      record.overflow <= 1 && record.viewport[0] === width,
      "horizontal overflow",
    );
    check(!record.errors, "engraving error");
    const b = record.boxes;
    if (view === "home" && width >= 741 && height >= 1024)
      check(record.rows >= 12, "tall homepage stopped after five rows");
    if (view === "home" && width >= 500 && width <= 740 && height >= 500) {
      const row = b[".discover-row"];
      check(
        row && row.y + row.h <= b[".discover-nav"]?.y + 1,
        "first song behind bottom navigation",
      );
      check(
        b[".discover-actions"]?.overflow <= 1 &&
          b[".discover-feature"]?.overflow <= 1,
        "featured actions overflow",
      );
    }
    if (first !== null) check(!!b["#notation"], "missing score paper");
    if (b["#notation"]) {
      if (first === 1)
        check(record.scroll < 2, "score title clipped after rotation");
      if (
        ["staff", "selection", "playing", "with-keys"].includes(view) ||
        (view.startsWith("staff-") &&
          first === 49 &&
          !view.startsWith("staff-turn-"))
      ) {
        const current =
          b[".notation-measure.is-current .notation-measure-shade"];
        const paper = b["#notation"];
        check(
          current &&
            current.y >= paper.y - 1 &&
            current.y + current.h <= paper.y + paper.h + 1,
          "current measure left the paper",
        );
      }
      check(b[".practice-layout-bar"].overflow <= 1, "tool strip clipped");
      for (const s of [
        ".practice-layout-bar",
        "#play",
        "#seek",
        ".playback-dock",
        "#notation",
      ]) {
        const item = b[s];
        check(
          item &&
            item.x >= -1 &&
            item.x + item.w <= width + 1 &&
            item.y >= -1 &&
            item.y + item.h <= height + 1,
          s + " outside viewport",
        );
      }
      check(
        b["#notation"].y + b["#notation"].h <= b[".playback-dock"].y + 1,
        "controls overlap paper",
      );
    }
  };
  try {
    await windowSize(...sizes[0]);
    await page.goto("/");
    await visible(".discover-open");
    await visible('[aria-label="我的账号"]');
    for (const [w, h] of sizes) {
      await windowSize(w, h);
      await shot("home", [834, 1194, 744, 1024, 507, 600, 700].includes(w));
    }
    await windowSize(...sizes[0]);
    await page.fill("#discover-query", "爱丽丝 贝多芬");
    assert.equal(await page.locator(".discover-row").count(), 1);
    await page.tap(".discover-heart");
    await page.tap("[data-discuss]");
    await visible(".discussion-sheet [data-items]:not([aria-busy])");
    const draft = "慢练到第三小节时，有什么方法能让两只手的节奏更稳定？";
    await page.fill(".discussion-sheet textarea", draft);
    await shot("discussion");
    await windowSize(1194, 834);
    await shot("discussion");
    // Mobile engines do not open a system keyboard in headless mode.
    // Exercise the visual viewport events with 410pt left above the keyboard.
    await page.evaluate(() => {
      const v = window.visualViewport;
      Object.defineProperty(v, "height", { configurable: true, value: 410 });
      v.dispatchEvent(new Event("resize"));
    });
    await shot("typing");
    const emptyVisible = await page
      .locator(".discussion-empty p")
      .evaluate((node) => {
        const box = node.getBoundingClientRect(),
          scroll = node.closest(".discussion-scroll").getBoundingClientRect();
        return box.top >= scroll.top && box.bottom <= scroll.bottom;
      });
    assert.ok(
      emptyVisible,
      "software keyboard hides the empty comment message",
    );
    const submit = await page
      .locator(".discussion-sheet button[type=submit]")
      .boundingBox();
    assert.ok(
      submit && submit.y + submit.height <= 410,
      "software keyboard hides comment submit",
    );
    await page.evaluate(() => {
      const v = window.visualViewport;
      delete v.height;
      v.dispatchEvent(new Event("resize"));
    });
    await page.tap(".discussion-sheet [data-close]");
    await windowSize(834, 1194);
    await page.tap("[data-discuss]");
    assert.equal(await page.inputValue(".discussion-sheet textarea"), draft);
    await page.tap(".discussion-sheet [data-close]");
    await page.tap('[data-notation="numbered"]');
    await page.tap(".discover-open");
    await visible("#notation [data-mode=numbered] svg");
    for (const [w, h] of sizes) {
      await windowSize(w, h);
      await shot(
        "numbered",
        [834, 1194, 744, 1024, 507, 1366, 500, 1400].includes(w),
        1,
      );
    }
    await windowSize(834, 1194);
    const scale = page.locator(".practice-layout-bar [data-zoom-value]");
    const initial = await scale.innerText();
    await page.tap('.practice-layout-bar [data-zoom-step="1"]');
    assert.notEqual(await scale.innerText(), initial);
    await page.tap('.practice-layout-bar [data-zoom-step="-1"]');
    assert.equal(await scale.innerText(), initial);
    await page.tap('.practice-layout-bar [data-layout="sidebar"]');
    await visible("#tempo-number");
    await shot("settings", true, 1);
    const beforeKeys = await page.inputValue("#seek");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(100);
    assert.equal(await page.inputValue("#seek"), beforeKeys);
    assert.equal(
      await page.locator("#notation").evaluate((el) => el.scrollTop),
      0,
    );
    await page.keyboard.press("Escape");
    for (const [w, h] of [
      [834, 1194],
      [1194, 834],
    ]) {
      await windowSize(w, h);
      await page.tap('.practice-layout-bar [data-layout="focus"]');
      await page.locator(".app-header").waitFor({ state: "hidden" });
      await windowSize(w, h);
      await shot("focus", true, 1);
      await page.keyboard.press("Escape");
      await visible(".app-header");
    }
    await windowSize(1194, 834);
    for (const control of [
      "#tempo-number",
      "#practice-sidebar [data-layout-close]",
    ]) {
      await page.locator(control).focus();
      await windowSize(834, 1194);
      assert.equal(
        await page.evaluate(() => document.activeElement.dataset.layout),
        "sidebar",
      );
      await windowSize(1194, 834);
    }
    await page.tap('.practice-layout-bar [data-layout="keyboard"]');
    await visible(".piano-key");
    await shot("keyboard", true, 1);
    await page.tap('.practice-layout-bar [data-layout="keyboard"]');
    // Tap a measure visible near the foot of the first page. No scroll event
    // occurs before resizing, but the reader now cares about that measure.
    await windowSize(1194, 834);
    await page
      .locator('#notation [data-measure="8"] .notation-hit')
      .first()
      .tap();
    await visible('#notation .notation-measure.is-current[data-measure="8"]');
    await shot("selection", true, 1);
    await page.tap('.practice-layout-bar [data-layout="keyboard"]');
    await windowSize(1194, 834);
    await shot("with-keys", true, 1);
    await page.tap('.practice-layout-bar [data-layout="keyboard"]');
    await windowSize(1194, 834);
    await page.locator("#notation").evaluate((paper) => {
      paper.scrollTop = 0;
    });
    await page.waitForTimeout(100);
    await windowSize(507, 768);
    await shot("selection", true, 1);
    await windowSize(1194, 834);
    await page.tap("#play");
    await visible("#play.playing");
    await page.waitForFunction(
      () => Number(document.querySelector("#seek").value) > 0,
    );
    const started = Number(await page.inputValue("#seek"));
    await windowSize(834, 1194);
    await page.waitForFunction(
      (n) => Number(document.querySelector("#seek").value) > n,
      started,
    );
    await shot("playing", true, 1);
    await windowSize(1194, 834);
    assert.ok(await page.locator("#play.playing").isVisible());
    await page.tap("#play");
    await visible('#play[aria-label="播放"]');
    const paused = await page.inputValue("#seek");
    await page.waitForTimeout(180);
    assert.equal(await page.inputValue("#seek"), paused);
    await page.tap("#restart");
    await checkPageTurns(page, shot, "numbered", windowSize);
    await checkLoopScrub(page, shot, "numbered");
    await seekMiddle(page);
    await shot("numbered-middle", true, 49);
    await checkMovingKeyboard(page, shot, "numbered");
    await windowSize(834, 1194);
    await shot("numbered-middle", true, 49);
    await windowSize(507, 768);
    await shot("numbered-middle", true, 49);
    await windowSize(834, 1194);
    // Match a fast scrub followed by a notation switch within one frame.
    await page.evaluate(() => {
      const seek = document.getElementById("seek");
      seek.value = "0";
      seek.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('.notation-switch [data-mode="staff"]').click();
    });
    scoreMode = "staff";
    await visible("#notation [data-mode=staff] svg");
    for (const [w, h] of sizes) {
      await windowSize(w, h);
      await shot("staff-first", [834, 1194, 507, 500, 1400].includes(w), 1);
    }
    // The bass crosses up into the space below the treble rests. Both
    // hands must still be separately tappable and seek the indicated beat.
    await windowSize(768, 1024);
    await shot("staff-crossing", true, 1);
    for (const [bar, position] of [
      [15, "1.25"],
      [16, "1"],
    ]) {
      const pair = `#notation .notation-hit[aria-label^="定位第 ${bar} 小节，"][aria-label$="，第 ${position} 拍"]`;
      const upper = page.locator(pair + '[data-hand="right"]');
      const lower = page.locator(pair + '[data-hand="left"]');
      // Read both SVG targets in one frame. Separate protocol calls can
      // otherwise straddle replacement of the compact layout on resize.
      const boxes = await page.locator(pair).evaluateAll((hits) =>
        Object.fromEntries(
          hits.map((hit) => {
            const { x, y, width, height } = hit.getBoundingClientRect();
            const top = document.elementFromPoint(
              x + width / 2,
              y + height / 2,
            );
            return [
              hit.dataset.hand,
              { y, height, width, reachable: top === hit },
            ];
          }),
        ),
      );
      const { right: a, left: b } = boxes;
      assert.ok(
        a?.reachable &&
          b?.reachable &&
          a.height > 0 &&
          b.height > 0 &&
          a.width > 0 &&
          b.width > 0,
        `unreachable beat in bar ${bar}: ${JSON.stringify(boxes)}`,
      );
      assert.ok(
        a.y + a.height <= b.y + 0.01,
        `cross-staff tap targets overlap in bar ${bar}: ${JSON.stringify(boxes)}`,
      );
      for (const hit of [lower, upper]) {
        const beat = Number(await hit.getAttribute("data-beat"));
        await page.tap("#restart");
        await hit.tap();
        await page.waitForFunction(
          (expected) =>
            Math.abs(Number(document.querySelector("#seek").value) - expected) <
            0.01,
          beat,
        );
      }
    }
    await page.tap("#restart");
    await windowSize(1194, 834);
    await checkPageTurns(page, shot, "staff", windowSize);
    await checkLoopScrub(page, shot, "staff");
    await seekMiddle(page);
    const seek = await page.inputValue("#seek");
    assert.ok(Number(seek) > 0);
    await checkMovingKeyboard(page, shot, "staff");
    for (const [w, h] of [
      [1194, 834],
      [834, 1194],
      [507, 768],
      [1366, 1024],
    ]) {
      await windowSize(w, h);
      await visible("#notation [data-mode=staff] svg");
      assert.equal(await page.inputValue("#seek"), seek);
      await shot("staff", true, 49);
    }
    await windowSize(1194, 834);
    for (const panel of ["keyboard", "focus"]) {
      const button = '.practice-layout-bar [data-layout="' + panel + '"]';
      await page.tap(button);
      await windowSize(1194, 834);
      await shot("staff-" + panel, true, 49);
      await page.tap(button);
      await windowSize(1194, 834);
      await shot("staff-after-" + panel, true, 49);
    }
    const measure = 71;
    const locateBar = (n) =>
      page.evaluate((n) => {
        const paper = document.querySelector("#notation");
        const host = Array.from(
          paper.querySelectorAll(".notation-system"),
        ).find(
          (row) =>
            +row.dataset.firstMeasure <= n && +row.dataset.lastMeasure >= n,
        );
        const b = host.getBoundingClientRect(),
          p = paper.getBoundingClientRect();
        return [b.top - p.top, b.bottom - p.top, p.height];
      }, n);
    await scrollToMeasure72(page);
    await shot("staff-manual", true, 65);
    await windowSize(834, 1194);
    const [start, end, height] = await locateBar(measure);
    assert.ok(
      start >= -1 && end <= height + 1,
      "manual page turn lost after rotation " +
        JSON.stringify([start, end, height]),
    );
    await shot("manual", true, 65);
    // Viewing a different page should not seek the recording or jump back
    // to the playhead on a notation change or on a round trip through zoom.
    const parked = await page.inputValue("#seek");
    await page.tap('.notation-switch [data-mode="numbered"]');
    scoreMode = "numbered";
    await shot("numbered-manual", true, 65);
    await page.tap('.practice-layout-bar [data-zoom-step="1"]');
    await visible("#notation .notation-system svg");
    assert.equal(await page.locator("#notation .notation-page").count(), 0);
    await page.tap(".practice-layout-bar [data-zoom-value]");
    await shot("numbered-reset", true, 65);
    await page.tap('.notation-switch [data-mode="staff"]');
    scoreMode = "staff";
    await shot("staff-restored", true, 65);
    assert.equal(await page.inputValue("#seek"), parked);
    await page.goto("/practice.html?view=audio");
    await visible("#choose-audio");
    for (const [w, h] of [
      [1194, 834],
      [834, 1194],
      [744, 580],
      [507, 768],
    ]) {
      await windowSize(w, h);
      await shot("audio");
    }
    await windowSize(1194, 834);
    await page.setInputFiles("#audio-input", {
      buffer: sample,
      name: "钢琴课录音 · 第二次练习（右手旋律与左手和弦校对）.wav",
      mimeType: "audio/wav",
    });
    await visible("#start-transcription");
    await visible(
      '#transcribe-options [data-audio-notation="staff"][aria-pressed="true"]',
    );
    await shot("clip");
    await page.tap("#start-transcription");
    await page
      .locator(".transcribe-sheet [data-mode=staff] svg")
      .first()
      .waitFor({ timeout: 90000 });
    await shot("result-staff");
    await page.tap('.transcribe-result [data-audio-notation="numbered"]');
    await page
      .locator(".transcribe-sheet [data-mode=numbered] svg")
      .first()
      .waitFor({ timeout: 90000 });
    await shot("result");
    await page.tap("[data-proof-toggle]");
    await visible('[data-proof-toggle][aria-expanded="true"]');
    for (const [w, h] of [
      [1194, 834],
      [834, 1194],
      [507, 768],
    ]) {
      await windowSize(w, h);
      await shot("proof");
    }
    await windowSize(1194, 834);
    await page.tap("[data-proof-toggle]");
    await page.tap("[data-audio-save]");
    await visible('[data-audio-save]:has-text("已保存")');
    await page.tap('.main-nav [data-nav="library"]');
    await visible(".shelf-item");
    await shot("shelf");
    await windowSize(834, 1194);
    await page.tap("[data-layout-choice=list]");
    await visible("[data-shelf-mode=list]");
    await shot("shelf");
    await page.tap(".shelf-item [data-listen]");
    await visible(".discover-player .is-playing");
    await shot("listen");
    await page.tap(".shelf-title h3 a");
    await visible("#notation [data-mode=numbered] .notation-system svg");
    assert.match(await page.textContent("h1.practice-current"), /钢琴课录音/);
    await shot("reopened");
    // Cover a dense piece, an exact single page and a short final line.
    for (const [id, total, label] of [
      ["intermediate-bach-bwv785", 20, "dense"],
      ["beginner-burgmuller-op100-08", 16, "full"],
      ["intermediate-chopin-op28-20", 13, "short"],
    ]) {
      await windowSize(834, 1194);
      await page.goto("/practice.html?score=" + id + "&mode=numbered");
      await visible("#notation [data-mode=numbered] svg");
      for (scoreMode of ["numbered", "staff"]) {
        if (scoreMode === "staff") {
          await page.tap('.notation-switch [data-mode="staff"]');
          await visible("#notation [data-mode=staff] svg");
        }
        for (const [w, h] of [
          [834, 1194],
          [1194, 834],
        ]) {
          await windowSize(w, h);
          await shot(label + "-" + scoreMode, true, 1, total);
        }
        if (total > 16) {
          await page.tap('[data-page-step="1"]');
          await shot(label + "-last-" + scoreMode, true, 17, total);
          await page.tap('[data-page-step="-1"]');
          await shot(label + "-return-" + scoreMode, false, 1, total);
        }
      }
    }
    assert.deepEqual(issues, []);
    console.log("PASS", engine, report.length, "tablet states");
  } finally {
    await writeFile(
      folder + "/report.json",
      JSON.stringify({ issues, report }, null, 2),
    );
  }
}
