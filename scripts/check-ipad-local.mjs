// The local edition has extra tools and uses a different library from the
// hosted site. Test its real entry point with a disposable, empty profile.
import assert from "node:assert/strict";
import { once } from "node:events";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { webkit } from "playwright";

const root = process.cwd();
const distDir = resolve("dist");
const out = resolve("output/ipad-layout/local");
await access(join(distDir, "index.html"));
await mkdir(out, { recursive: true });
const scratch = await mkdtemp(join(tmpdir(), "qinban-ipad-local-"));
const errors = [],
  measurements = [];
let server, browser;
try {
  process.chdir(scratch);
  const executablePath = process.env.QINBAN_WEBKIT;
  for (const key of Object.keys(process.env))
    if (key.startsWith("QINBAN_")) delete process.env[key];
  const { createAppServer } = await import("../server.mjs");
  server = createAppServer({
    distDir,
    developerMode: true,
    statusReader: async () => ({}),
    mediaCapability: () => ({ available: false }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await webkit.launch({ executablePath });
  const page = await browser.newPage({
    baseURL: origin,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
    viewport: { width: 834, height: 1194 },
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (/^https?:$/.test(url.protocol) && url.origin !== origin) {
      errors.push("Unexpected connection: " + url.origin);
      return route.abort();
    }
    return route.continue();
  });
  async function check(view, selector) {
    await page.locator(selector).first().waitFor();
    for (const [width, height] of [
      [1440, 900],
      [768, 1024],
      [390, 844],
      [834, 1194],
      [1194, 834],
      [744, 1133],
      [700, 500],
      [507, 768],
      [1024, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      await page.waitForTimeout(360);
      const name = `${view}-${width}x${height}`;
      if (view === "score") {
        await page
          .waitForFunction(
            () => {
              const paper = document
                .querySelector("#notation")
                .getBoundingClientRect();
              const visible = [
                ...document.querySelectorAll("#notation .notation-system"),
              ].filter((row) => {
                const rect = row.getBoundingClientRect();
                return (
                  rect.bottom > paper.top + 1 && rect.top < paper.bottom - 1
                );
              });
              return (
                visible.length > 0 &&
                visible.every((row) => row.querySelector("svg"))
              );
            },
            null,
            { timeout: 5000 },
          )
          .catch(() => errors.push(name + " unreadable score rows"));
      }
      const box = await page.evaluate(() => {
        const header = document.querySelector(".app-header,.discover-header");
        const tools = document.querySelector(".practice-layout-bar");
        const dock = document
          .querySelector(".playback-dock")
          ?.getBoundingClientRect();
        return {
          width: innerWidth,
          height: innerHeight,
          overflow: document.documentElement.scrollWidth - innerWidth,
          header: header.getBoundingClientRect().height,
          headerOverflow: header.scrollWidth - header.clientWidth,
          toolsOverflow: tools ? tools.scrollWidth - tools.clientWidth : 0,
          dockBottom: dock?.bottom,
          firstSongBottom: document
            .querySelector(".discover-row")
            ?.getBoundingClientRect().bottom,
          navTop: document
            .querySelector(".discover-nav")
            ?.getBoundingClientRect().top,
          notationErrors: document.querySelectorAll(".notation-error").length,
        };
      });
      measurements.push({ name, ...box });
      if (
        box.width !== width ||
        box.height !== height ||
        box.overflow > 1 ||
        box.headerOverflow > 1 ||
        box.toolsOverflow > 1 ||
        (view !== "home" && box.header > 80) ||
        (view === "score" && !(box.dockBottom <= height + 1)) ||
        (view === "home" &&
          width === 700 &&
          !(box.firstSongBottom <= box.navTop + 1)) ||
        box.notationErrors
      ) {
        errors.push({ name, ...box });
      }
      if ([834, 700, 1194, 1440, 768, 390].includes(width))
        await page.screenshot({ path: join(out, name + ".png") });
    }
  }
  await page.goto("/");
  await check("home", ".discover-open");
  await page.tap('[data-notation="numbered"]');
  await page.tap('[data-go="intermediate-beethoven-woo59"]');
  await check("score", "#notation [data-mode=numbered] svg");
  await page.tap('.main-nav [data-nav="library"]');
  await check("library", "#library-query");
  await page.tap('.main-nav [data-nav="audio"]');
  await check("audio", "#choose-audio");
  assert.deepEqual(errors, []);
  console.log("PASS", measurements.length, "local iPad views");
} finally {
  await browser?.close();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  process.chdir(root);
  await rm(scratch, { recursive: true, force: true });
  await writeFile(
    join(out, "report.json"),
    JSON.stringify({ measurements, errors }, null, 2),
  );
}
