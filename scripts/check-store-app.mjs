// Verify the real hosted build on loopback. No existing account directory,
// SMTP transport, remote database, inference provider or payment configuration.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { PUBLIC_SCORE_IDS } from "../lib/discovery-catalog.mjs";

const webkitMode = process.argv.includes("--webkit");
const executablePath = webkitMode
  ? process.env.QINBAN_WEBKIT
  : process.env.QINBAN_CHROMIUM;
for (const key of Object.keys(process.env))
  if (key.startsWith("QINBAN_")) delete process.env[key];
process.env.QINBAN_LOG = "silent";
const { createHostedRuntime } = await import("../lib/accounts/runtime.mjs");
await access("dist-hosted/commercial.html");
const directory = await mkdtemp(join(tmpdir(), "qinban-store-check-"));
const codes = new Map(),
  errors = [];
let runtime, browser, origin;
const sample = PUBLIC_SCORE_IDS[0];
const link = "/practice.html?score=" + sample + "&mode=numbered";
const staffResource =
  /\/(?:Bravura|Academico(?:Bold)?|notation-staff|vexflow-core)-[^/]+\.(?:woff2|js)$/;
const visible = async (page, selector) =>
  page.locator(selector).first().waitFor();
const brandSource =
  "data:image/svg+xml;base64," +
  (await readFile("public/favicon.svg")).toString("base64");
async function checkBrand(page, selector) {
  const logo = page.locator(selector).first();
  assert.equal(
    await logo.getAttribute("src"),
    brandSource,
    "show the piano keys without waiting for a separate image request",
  );
  await logo.evaluate((image) => image.decode());
}
async function tab(name) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) => {
    const { protocol, origin: host } = new URL(route.request().url());
    if (["http:", "https:"].includes(protocol) && host !== origin) {
      errors.push("unexpected external request to " + host);
      return route.abort();
    }
    return route.continue();
  });
  if (name) {
    const email = name + "@example.test";
    if (name === "reviewer") await runtime.identity.bootstrapOperator(email);
    else await runtime.identity.invite(email);
    const api = context.request;
    const { csrfToken } = await (await api.get("/api/v1/auth/context")).json();
    const post = async (operation, data) => {
      const response = await api.post("/api/v1/auth/" + operation, {
        data,
        headers: {
          origin,
          "x-csrf-token": csrfToken,
          "idempotency-key": randomUUID(),
        },
      });
      assert.ok(response.ok(), operation + " " + response.status());
      return response.json();
    };
    const { challengeId } = await post("code", { email, purpose: "login" });
    const { user } = await post("verify", {
      challengeId,
      code: codes.get(challengeId),
    });
    assert.equal(user.email, email);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on("pageerror", (error) => errors.push(error.message));
  return page;
}

async function recovery(page) {
  const downloads = [];
  const record = (req) => downloads.push(new URL(req.url()).pathname);
  page.on("request", record);
  // Block the application bundle. The recovery link is pure HTML.
  await page.route(/\/assets\/practice-[^/]+\.js$/, (route) => route.abort(), {
    times: 1,
  });
  await page.goto(link);
  await checkBrand(page, ".app-startup img");
  await page.locator(".app-startup a").click();
  await visible(
    page,
    ".notation-root[data-mode=numbered] .notation-system svg",
  );
  assert.equal(new URL(page.url()).searchParams.get("score"), sample);
  await checkBrand(page, ".brand-symbol");
  assert.deepEqual(
    downloads.filter((path) => staffResource.test(path)),
    [],
  );
  // Hold a font past the piano warm-up timer. Reading the score must be
  // prioritized over speculative audio, including when a font load fails.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const font = /\/Bravura-[^/]+\.woff2$/;
  await page.route(
    font,
    async (route) => {
      await gate;
      await route.fulfill({ status: 503 });
    },
    { times: 1 },
  );
  await Promise.all([
    page.waitForRequest(font),
    page.selectOption(".notation-switch select", "staff"),
  ]);
  try {
    await page.waitForTimeout(950);
    await visible(page, ".staff-pending[role=status]");
    assert.equal(
      downloads.some((path) => path.startsWith("/audio/piano/")),
      false,
    );
  } finally {
    release();
  }
  await visible(page, ".staff-retry button");
  await page.click(".staff-retry button");
  await visible(page, ".notation-root[data-mode=staff] .notation-system svg");
  assert.equal(await page.locator(".staff-pending,.staff-retry").count(), 0);
  assert.equal(downloads.filter((path) => font.test(path)).length, 2);
  await page.selectOption(".notation-switch select", "numbered");
  page.off("request", record);
  console.log("PASS  简谱不下载五线谱资源，五线谱优先于音色并可原页重试");
  await page.route(
    "**/cloud-library/scores/" + sample + ".json",
    (route) => route.fulfill({ status: 503 }),
    { times: 1 },
  );
  await page.reload();
  await visible(page, "[data-open-retry]");
  assert.equal(await page.locator("#play").count(), 0);
  await page.click("[data-open-retry]");
  await visible(page, ".notation-system svg");
  await page.goto("/practice.html?score=unknown");
  await visible(page, ".score-opening [role=alert]");
  assert.equal(await page.locator("#play").count(), 0);
  // Stay beyond the background sample preload delay. An invalid link must
  // not allocate an audio context and download an unused piano sample bank.
  const invalidRequests = [];
  function sampleRequest(request) {
    if (request.url().includes("/audio/piano/"))
      invalidRequests.push(request.url());
  }
  page.on("request", sampleRequest);
  await page.waitForTimeout(1800);
  page.off("request", sampleRequest);
  assert.deepEqual(invalidRequests, []);
  await page.route(
    "**/cloud-library/index.json",
    (route) => route.fulfill({ status: 503 }),
    { times: 1 },
  );
  await page.goto("/");
  await page.click("[data-reload]");
  await visible(page, ".discover-row");
  console.log("PASS  启动脚本失败、错误曲目、目录和乐谱重试");
}

async function browse(page) {
  await checkBrand(page, ".discover-brand img");
  await page.fill("#discover-query", "爱丽丝 贝多芬");
  assert.equal(await page.locator(".discover-row").count(), 1);
  await page.click(".discover-heart");
  await page.fill("#discover-query", "");
  await page.click("[data-favourites]");
  assert.equal(await page.locator(".discover-row").count(), 1);
  await page.click(".discover-row .discover-play");
  await visible(page, ".discover-player .is-playing");
  await visible(page, '.discover-player progress:not([value="0"])');
  await page.click(".discover-player .discover-play");
  assert.equal(
    await page.locator(".discover-player small").textContent(),
    "已暂停",
  );
  await page.click('[data-notation="staff"]');
  await page.click(".discover-open");
  await visible(page, ".notation-root[data-mode=staff] .notation-system svg");
  assert.ok(
    await page
      .locator(".notation-switch select")
      .evaluate((e) => e.offsetHeight >= 42),
    "the phone notation picker stays tall enough on WebKit",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await visible(page, "[data-export]");
  await page.focus("[data-export]");
  await page.keyboard.press("Enter");
  await visible(page, "#modal-close:focus");
  await page.keyboard.press("Shift+Tab");
  await visible(page, "[data-format=print]:focus");
  await page.keyboard.press("Tab");
  await visible(page, "#modal-close:focus");
  await page.click("[data-format=print]");
  await visible(page, "#print-score-mode");
  await page.keyboard.press("Escape");
  await visible(page, "[data-export]:focus");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goBack();
  await visible(page, '[data-category="收藏"][aria-pressed=true]');
  await visible(page, ".discover-heart[aria-pressed=true]");
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
      "Horizontal overflow at " + width,
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  console.log("PASS  搜索、收藏、试听、五线谱、返回和 320–1440 px 宽度");
}
async function discussion(author, reader, operator) {
  const message = "第 2 小节适合分手慢练吗？";
  const show = async (page) => {
    await page.goto("/");
    await visible(page, ".discover-profile[aria-label=我的账号]");
    await page.click("[data-discuss=" + sample + "]");
    await visible(page, ".discussion-sheet [data-items]:not([aria-busy])");
  };
  await show(author);
  await author.fill(".discussion-sheet textarea", message);
  await author.click(".discussion-sheet [data-close]");
  await author.locator(".discussion-sheet").waitFor({ state: "detached" });
  await author.click("[data-discuss=" + sample + "]");
  await visible(author, ".discussion-sheet [data-items]:not([aria-busy])");
  assert.equal(await author.inputValue(".discussion-sheet textarea"), message);
  await author.route(
    "**/api/v1/score-comment-blocks",
    (route) => route.fulfill({ status: 503 }),
    { times: 1 },
  );
  await author.click("[data-block-list]");
  await visible(author, ".discussion-hint button");
  assert.equal(
    await author.locator(".discussion-sheet form").isVisible(),
    false,
  );
  await author.click('[data-block-list]:has-text("返回评论")');
  await visible(author, ".discussion-sheet [data-items]:not([aria-busy])");
  await author.click(".discussion-sheet button[type=submit]");
  await visible(author, '.discussion-sheet article:has-text("待审核")');
  assert.equal(await author.inputValue(".discussion-sheet textarea"), "");
  await show(reader);
  assert.equal(await reader.locator(".discussion-sheet article").count(), 0);
  await operator.goto("/operations.html");
  await operator.click("[data-moderation] summary");
  await operator.click("[data-moderate=approve]");
  await operator.click("[data-review-accept]");
  await visible(operator, '[data-moderation] [role=status]:has-text("已处理")');
  await show(reader);
  assert.ok(
    (await reader.locator(".discussion-sheet article").textContent()).includes(
      message,
    ),
  );
  await reader.click("[data-action=report]");
  await reader.selectOption(".discussion-sheet [name=reason]", "other");
  await reader.click(".discussion-sheet [data-confirm]");
  await visible(reader, "[data-action=report]:disabled");
  await reader.click("[data-action=block]");
  await reader.click(".discussion-sheet [data-confirm]");
  await visible(reader, ".discussion-empty");
  await reader.click("[data-block-list]");
  await reader.click("[data-action=unblock]");
  await reader.click(".discussion-sheet [data-confirm]");
  await visible(reader, ".discussion-empty");
  await operator.selectOption("[data-review-status]", "reported");
  await operator.click("[data-moderate=dismiss]");
  await operator.click("[data-review-accept]");
  await visible(
    operator,
    '[data-moderation] [role=status]:has-text("已处理 · 驳回举报")',
  );
  await author.click("[data-action=delete]");
  await author.click(".discussion-sheet [data-confirm]");
  await visible(author, ".discussion-empty");
  console.log("PASS  临时账号发言、审核前隔离、公开、举报、屏蔽、解除和删除");
}

// Short, isolated pitch probes and a triad. No remote recordings or user files.
function wave() {
  const rate = 22050,
    count = 5 * rate,
    buffer = Buffer.alloc(44 + count * 2);
  buffer.write("RIFF");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(count * 2, 40);
  const probes = [[60], [64], [67], [60, 64, 67], [69], [69], [69], [69]];
  for (let i = 0; i < count; i++) {
    const time = i / rate,
      index = Math.floor(time / 0.625),
      elapsed = time - 0.625 * index;
    if (elapsed < 0.04 || elapsed > 0.59) continue;
    let value = 0;
    for (const key of probes[index]) {
      const angle = 2 * Math.PI * 440 * 2 ** ((key - 69) / 12) * elapsed;
      value +=
        Math.sin(angle) +
        0.25 * Math.sin(2 * angle) +
        0.15 * Math.sin(3 * angle) +
        0.1 * Math.sin(4 * angle);
    }
    const envelope =
      Math.min(1, 160 * (elapsed - 0.04), 60 * (0.59 - elapsed)) *
      Math.exp(-2 * elapsed);
    buffer.writeInt16LE(Math.trunc(6200 * value * envelope), 44 + 2 * i);
  }
  return buffer;
}
async function checkPDFHandoff(page) {
  // Collect actual generated PDFs at the system boundary without opening
  // the device's share sheet. A second tap must not deliver a stale score.
  await page.evaluate(() => {
    window.testShares = [];
    Object.defineProperties(navigator, {
      canShare: { configurable: true, value: () => true },
      share: {
        configurable: true,
        value: async ({ files: [file] }) => {
          window.testShares.push([file.name, await file.slice(0, 4).text()]);
          if (window.testShares.length < 3)
            throw new DOMException("Tap again", "NotAllowedError");
        },
      },
    });
  });
  await page.click("[data-audio-export]");
  await page.click("[data-format=print]");
  await visible(page, "#print-preview-paper canvas");
  assert.ok(
    await page
      .locator("#print-score-mode")
      .evaluate((e) => e.offsetHeight >= 44),
  );
  const pdf = page.locator("[data-score-output=pdf]");
  assert.ok(
    await pdf.evaluate((b) => b.getBoundingClientRect().bottom <= innerHeight),
    "PDF button visible without scrolling",
  );
  await pdf.click();
  await visible(page, "#print-handoff");
  await page.selectOption("#print-score-mode", "numbered");
  await page.fill('[data-print-setting="title"]', "课堂校对稿");
  assert.ok(await page.locator("#print-handoff").isHidden());
  await pdf.click();
  await visible(page, "#print-handoff");
  await page.click("#print-handoff");
  await page.locator("#print-handoff").waitFor({ state: "hidden" });
  assert.deepEqual(
    await page.evaluate(() => {
      delete navigator.canShare;
      delete navigator.share;
      return window.testShares;
    }),
    [
      ["和弦校对 · 课堂录音.pdf", "%PDF"],
      ["课堂校对稿.pdf", "%PDF"],
      ["课堂校对稿.pdf", "%PDF"],
    ],
  );
  await page.click("#modal-close");
  console.log("PASS  手机保存 PDF、变更谱式和标题后重新生成、再次分享");
}

async function transcribe(page) {
  const sheetRequests = [];
  const sent = [],
    models = [];
  page.on("request", (r) => {
    const pathname = new URL(r.url()).pathname;
    if (r.method() !== "GET")
      sent.push({ pathname, bytes: r.postDataBuffer()?.length });
    if (pathname.startsWith("/models/")) models.push(pathname);
    if (staffResource.test(pathname)) sheetRequests.push(pathname);
  });
  await page.goto("/practice.html?view=audio");
  await checkBrand(page, ".brand-symbol");
  await page.setInputFiles("#audio-input", {
    buffer: wave(),
    name: "和弦校对.wav",
    mimeType: "audio/wav",
  });
  await visible(page, "#start-transcription");
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.click('.mobile-nav [data-nav="home"]');
  await visible(page, "#start-transcription");
  await page.click("#start-transcription");
  await page
    .locator(".transcribe-sheet .notation-root[data-mode=numbered] svg")
    .first()
    .waitFor({ timeout: 90000 });
  assert.match(
    await page.locator(".transcribe-caption p").textContent(),
    /10 个音符.*96 BPM/,
  );
  await page.click("[data-rename-audio]");
  await page.fill("[data-title-form] input", "   ");
  await page.click("[data-title-form] button");
  await visible(page, "[data-title-form] [role=alert]");
  const revised = "和弦校对 · 课堂录音";
  await page.fill("[data-title-form] input", revised);
  await page.press("[data-title-form] input", "Enter");
  assert.equal(await page.textContent("[data-audio-title]"), revised);
  await page.click("[data-proof-toggle]");
  await visible(page, '[data-proof-toggle][aria-expanded="true"]');
  const contrast = await page
    .locator("[data-proof-toggle]")
    .evaluate((button) => {
      const style = getComputedStyle(button);
      const luminance = (color) => {
        const [r, g, b] = color
          .match(/\d+/g)
          .slice(0, 3)
          .map((value) => {
            const channel = Number(value) / 255;
            return channel <= 0.04045
              ? channel / 12.92
              : ((channel + 0.055) / 1.055) ** 2.4;
          });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const a = luminance(style.color),
        b = luminance(style.backgroundColor);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
  assert.ok(contrast >= 4.5, "完成校对 text must stay legible");
  await page.click('.notation-hit[data-beat="3"]');
  assert.equal(await page.locator("[data-proof-id]").count(), 3);
  await page.click('[data-proof-id]:has-text("G4")');
  await page.click('[data-proof-action="1"]');
  assert.match(
    await page.textContent("[data-proof-id][aria-pressed=true]"),
    /G♯4|A♭4/,
  );
  await page.click('[data-proof-action="remove"]');
  assert.equal(await page.textContent("[data-audio-count]"), "9");
  await page.click('[data-proof-action="undo"]');
  await page.click('[data-proof-action="undo"]');
  assert.equal(await page.textContent("[data-audio-count]"), "10");
  assert.equal(
    await page.textContent("[data-proof-id][aria-pressed=true]"),
    "G4",
  );
  await page.click("[data-proof-original]");
  await visible(page, "[data-proof-original][aria-pressed=true]");
  await page.click("[data-proof-toggle]");
  assert.deepEqual(sheetRequests, []);
  const requestsBeforeStaff = models.length;
  await page.route(
    /\/Bravura-[^/]+\.woff2$/,
    (route) => route.fulfill({ status: 503 }),
    { times: 1 },
  );
  await page.click("[data-audio-notation=staff]");
  await page.click(".transcribe-sheet .staff-retry button");
  await visible(page, ".transcribe-sheet .notation-root[data-mode=staff] svg");
  assert.equal(models.length, requestsBeforeStaff);
  assert.equal(await page.textContent("[data-audio-title]"), revised);
  await page.click('.notation-hit[data-beat="0"]');
  await page.click("[data-listen=score]");
  await visible(page, '.notation-hit.is-active[data-beat="1"]');
  await page.click("[data-listen=recording]");
  await visible(page, "[data-listen=recording][aria-pressed=true]");
  assert.equal(
    await page.locator("[data-listen=score]").getAttribute("aria-pressed"),
    "false",
  );
  const requests = models.length;
  assert.ok(requests > 0);
  await page.click(".transcribe-edit");
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.click("[data-audio-clear]");
  assert.equal(await page.textContent("[data-audio-title]"), revised);
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.setInputFiles("#audio-input", {
    buffer: wave(),
    name: "另一份录音.wav",
    mimeType: "audio/wav",
  });
  assert.equal(await page.textContent("[data-audio-title]"), revised);
  await page.selectOption("[name=meter]", "3/4");
  assert.ok(
    await page
      .locator(".transcribe select")
      .evaluateAll(
        (all) => all.length > 0 && all.every((e) => e.offsetHeight >= 44),
      ),
  );
  const tap = page.locator("[data-tap-tempo]");
  await tap.click();
  await visible(page, '[data-tap-tempo]:has-text("再点 3 拍")');
  await page.fill("[name=tempo]", "90");
  await page.click("[data-auto-tempo]");
  assert.equal(await page.inputValue("[name=tempo]"), "");
  // Drive four precisely timed beats, independent of CPU scheduling on CI.
  await tap.evaluate((button) => {
    for (const timeStamp of [300, 900, 1500, 2100]) {
      const beat = new MouseEvent("click", { bubbles: true });
      Object.defineProperty(beat, "timeStamp", { value: timeStamp });
      button.dispatchEvent(beat);
    }
  });
  assert.equal(await page.inputValue("[name=tempo]"), "100");
  await page.click("#start-transcription");
  await visible(page, '.transcribe-caption p:has-text("3/4 · 100 BPM")');
  assert.equal(await page.textContent("[data-audio-title]"), revised);
  await page.click("[data-proof-toggle]");
  await page.click('[data-proof-action="1"]');
  await page.click("[data-proof-toggle]");
  await page.click(".transcribe-edit");
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.click("#start-transcription");
  await page.click("[data-proof-toggle]");
  await visible(page, '[data-proof-action="undo"]:enabled');
  await page.click("[data-proof-toggle]");
  assert.equal(models.length, requests);
  await checkPDFHandoff(page);
  assert.deepEqual(sent, []);
  await page.click("[data-audio-save]");
  await visible(page, '[data-audio-save]:has-text("已保存")');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].pathname, "/api/v1/library/entries");
  assert.ok(sent[0].bytes < 32000);
  assert.equal(await page.locator("[data-qinban-draft]").count(), 0);
  await page.click('.mobile-nav [data-nav="library"]');
  await visible(page, ".shelf-item");
  assert.equal(await page.textContent(".shelf-title h3"), revised);
  await page.fill("#score-search", "和弦校对");
  await visible(page, ".shelf-item [data-listen]");
  await page.click(".shelf-item [data-listen]");
  await visible(page, ".discover-player .is-playing");
  await page.click(".shelf-title h3 a");
  await visible(page, ".notation-system svg");
  assert.match(
    await page.locator("h1.practice-current").textContent(),
    /和弦校对/,
  );
  console.log(
    "PASS  WAV 选段、草稿取消离开、双谱式、原声对照、重排、仅保存乐谱、私人试听和重开",
  );
}

try {
  runtime = await createHostedRuntime({
    directory,
    profile: "local",
    port: 0,
    mailer: async ({ challengeId, code }) => codes.set(challengeId, code),
  });
  runtime.server.listen(0, "127.0.0.1");
  await once(runtime.server, "listening");
  origin = "http://127.0.0.1:" + runtime.server.address().port;
  browser = await (webkitMode ? webkit : chromium).launch({
    headless: true,
    executablePath,
  });
  if (process.argv.includes("--ipad")) {
    const { checkIPad } = await import("./check-ipad.mjs");
    await checkIPad(
      await tab("tablet"),
      webkitMode ? "webkit" : "chromium",
      wave(),
    );
  } else {
    const guest = await tab();
    await recovery(guest);
    await browse(guest);
    await guest.context().close();
    const author = await tab("author"),
      reader = await tab("reader"),
      operator = await tab("reviewer");
    await discussion(author, reader, operator);
    await transcribe(author);
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS  " + (webkitMode ? "WebKit" : "Chromium") + " 无页面错误和外部请求",
  );
} finally {
  await browser?.close();
  runtime?.server.closeAllConnections();
  await runtime?.close();
  await rm(directory, { force: true, recursive: true });
}
