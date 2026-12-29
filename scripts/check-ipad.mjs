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
  [375, 768],
];
export async function checkIPad(page, engine, sample) {
  const folder = "output/ipad-layout/" + engine;
  await mkdir(folder, { recursive: true });
  const report = [],
    issues = [];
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
  const shot = async (view, capture = true) => {
    const { width, height } = page.viewportSize();
    const name = `${view}-${width}x${height}`;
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
    if (b["#notation"]) {
      if (view === "numbered")
        check(record.scroll < 2, "score title clipped after rotation");
      if (["staff", "selection", "playing", "with-keys"].includes(view)) {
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
      await shot("numbered", [834, 1194, 744, 1024, 507, 1366].includes(w));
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
    await shot("settings");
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
      await shot("focus");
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
    await shot("keyboard");
    await page.tap('.practice-layout-bar [data-layout="keyboard"]');
    // Tap a measure visible near the foot of the first page. No scroll event
    // occurs before resizing, but the reader now cares about that measure.
    await windowSize(1194, 834);
    await page
      .locator('#notation [data-measure="8"] .notation-hit')
      .first()
      .tap();
    await visible('#notation .notation-measure.is-current[data-measure="8"]');
    await shot("selection");
    await page.tap('.practice-layout-bar [data-layout="keyboard"]');
    await windowSize(1194, 834);
    await shot("with-keys");
    await page.tap('.practice-layout-bar [data-layout="keyboard"]');
    await windowSize(1194, 834);
    await page.locator("#notation").evaluate((paper) => {
      paper.scrollTop = 0;
    });
    await page.waitForTimeout(100);
    await windowSize(507, 768);
    await shot("selection");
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
    await shot("playing");
    await windowSize(1194, 834);
    assert.ok(await page.locator("#play.playing").isVisible());
    await page.tap("#play");
    await visible('#play[aria-label="播放"]');
    const paused = await page.inputValue("#seek");
    await page.waitForTimeout(180);
    assert.equal(await page.inputValue("#seek"), paused);
    await page.tap('.notation-switch [data-mode="staff"]');
    await visible("#notation [data-mode=staff] svg");
    await page.locator("#seek").evaluate((t) => {
      t.value = String(Number(t.max) * 0.47);
      t.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const seek = await page.inputValue("#seek");
    assert.ok(Number(seek) > 0);
    for (const [w, h] of [
      [1194, 834],
      [834, 1194],
      [507, 768],
      [1366, 1024],
    ]) {
      await windowSize(w, h);
      await visible("#notation [data-mode=staff] svg");
      assert.equal(await page.inputValue("#seek"), seek);
      await shot("staff");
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
    const [distance] = await locateBar(measure);
    await page.locator("#notation").evaluate((paper, delta) => {
      paper.scrollTop += delta - 4;
    }, distance);
    await page.waitForTimeout(120);
    await windowSize(834, 1194);
    const [start, end, height] = await locateBar(measure);
    assert.ok(
      start >= -1 && end <= height + 1,
      "manual page turn lost after rotation " +
        JSON.stringify([start, end, height]),
    );
    await shot("manual");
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
    assert.deepEqual(issues, []);
    console.log("PASS", engine, report.length, "tablet states");
  } finally {
    await writeFile(
      folder + "/report.json",
      JSON.stringify({ issues, report }, null, 2),
    );
  }
}
