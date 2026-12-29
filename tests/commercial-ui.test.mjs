import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const user = {
    user: {
      id: "11111111-1111-4111-8111-111111111111",
      email: "test@example.test",
      state: "active",
      role: "user",
    },
    sessionId: "22222222-2222-4222-8222-222222222222",
    csrfToken: "test-csrf",
    reauthenticatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  },
  groupId = "33333333-3333-4333-8333-333333333333",
  resourceId = "44444444-4444-4444-8444-444444444444",
  jobId = "55555555-5555-4555-8555-555555555555";
const info = {
    recognitionAvailable: true,
    billingVersion: "2026-10-28-v1",
    pointsPerRegion: 5,
    announcement: "",
    limits: { pages: 6, regions: 30 },
  },
  quota = { unit: "point", remaining: 30, held: 0, pointsPerRegion: 5 };
async function until(fn) {
  const stop = Date.now() + 8000;
  while (Date.now() < stop) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("DOM condition not reached");
}
async function open(t, name, handler, setup) {
  const bundle = await build({
      entryPoints: ["src/commercial/" + name + ".js"],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      loader: { ".css": "empty" },
      logLevel: "silent",
    }),
    id = {
      home: "commercial-app",
      recognition: "recognition-app",
      operations: "operations-app",
    }[name],
    dom = new JSDOM('<!doctype html><div id="' + id + '"></div>', {
      url:
        "https://commercial.example/" + (name === "home" ? "" : name + ".html"),
      runScripts: "outside-only",
      pretendToBeVisual: true,
    }),
    { window } = dom;
  Object.defineProperty(window, "crypto", { value: webcrypto });
  window.File = File;
  window.Uint8Array = Uint8Array;
  window.ArrayBuffer = ArrayBuffer;
  window.URL.createObjectURL = () => "blob:fixture-" + crypto.randomUUID();
  window.URL.revokeObjectURL = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.fetch = async (path, options = {}) => {
    const custom = await handler?.(path, options);
    if (custom) return custom;
    const data =
      path === "/api/v1/session"
        ? user
        : path.endsWith("/product")
          ? info
          : path.endsWith("/recognition/quota")
            ? quota
            : path.endsWith("/source-groups")
              ? { groups: [] }
              : path.includes("/recognition/jobs")
                ? { jobs: [] }
                : path.endsWith("/feedback")
                  ? { feedback: [] }
                  : path.includes("/library/entries")
                    ? { records: [], nextCursor: null }
                    : {};
    return new Response(JSON.stringify(data), {
      headers: { "content-type": "application/json" },
    });
  };
  t.after(() => window.close());
  setup?.(window);
  window.eval(
    bundle.outputFiles.find((x) => x.path.endsWith(".js"))?.text ||
      bundle.outputFiles[0].text,
  );
  await until(
    () =>
      window.document.body.textContent.includes(user.user.email) ||
      window.document.body.textContent.includes("仅向运营账号开放") ||
      (name === "recognition" && window.document.querySelector("#camera-file")),
  );
  return window;
}
test("mobile file selection survives network failure, retries idempotently and submits one task for selected rows", async (t) => {
  let puts = 0,
    stored = false,
    submitted,
    stages = [];
  const job = {
    jobId,
    title: "手机验收",
    state: "queued",
    sourceGroupId: groupId,
    canSave: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    progress: { total: 1, complete: 0 },
    issues: [],
    regions: [
      {
        id: "region-1",
        page: 1,
        system: 1,
        state: "pending",
        notes: 0,
        measures: 0,
        warnings: [],
        issues: [],
      },
    ],
  };
  const w = await open(t, "recognition", async (path, options) => {
    if (path === "/api/v1/source-groups" && options.method === "POST") {
      stored = true;
      return new Response(JSON.stringify({ sourceGroupId: groupId }));
    }
    if (path === "/api/v1/source-groups" && stored)
      return new Response(
        JSON.stringify({
          groups: [
            {
              sourceGroupId: groupId,
              kind: "images",
              pages: [{ ordinal: 1 }],
              createdAt: new Date().toISOString(),
            },
          ],
        }),
      );
    if (path === "/api/v1/uploads") {
      stages.push(options.headers["Idempotency-Key"]);
      return new Response(JSON.stringify({ uploadId: resourceId }));
    }
    if (path.endsWith("/content"))
      return ++puts === 1
        ? new Response(
            JSON.stringify({ code: "UPLOAD_BUSY", message: "测试网络中断" }),
            { status: 503 },
          )
        : new Response(null, { status: 204 });
    if (path.endsWith("/complete"))
      return new Response(JSON.stringify({ resourceId }));
    if (path.includes("/pages/1/preview"))
      return new Response(Uint8Array.of(1, 2, 3), {
        headers: { "content-type": "image/png" },
      });
    if (path.endsWith("/pages"))
      return new Response(
        JSON.stringify({ pages: [{ ordinal: 1, width: 240, height: 160 }] }),
      );
    if (path === "/api/v1/recognition/jobs" && options.method === "POST") {
      submitted = JSON.parse(options.body);
      return new Response(JSON.stringify({ jobId }));
    }
    if (path.endsWith("/recognition/jobs/" + jobId))
      return new Response(JSON.stringify(job));
  });
  const doc = w.document,
    input = doc.querySelector("#camera-file");
  assert.equal(input.getAttribute("capture"), "environment");
  Object.defineProperty(input, "files", {
    value: [
      new File([Uint8Array.of(1, 2, 3)], "手机原谱.jpg", {
        type: "image/jpeg",
      }),
    ],
  });
  input.dispatchEvent(new w.Event("change", { bubbles: true }));
  doc.querySelector("[data-upload]").click();
  await until(() => doc.body.textContent.includes("测试网络中断"));
  assert.ok(doc.body.textContent.includes("手机原谱.jpg"));
  assert.ok(doc.querySelector("[data-upload]"));
  doc.querySelector("[data-upload]").click();
  await until(() => doc.querySelector("[data-add-region]"));
  assert.equal(stages[0], stages[1]);
  doc.querySelector("[data-add-region]").click();
  const title = doc.querySelector("#recognition-title");
  title.value = "手机验收";
  title.dispatchEvent(new w.Event("input", { bubbles: true }));
  const confirm = doc.querySelector("#scope-confirmed");
  confirm.checked = true;
  confirm.dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.equal(doc.querySelector("[data-create] button").disabled, true);
  const points = doc.querySelector("#point-confirmed");
  points.checked = true;
  points.dispatchEvent(new w.Event("change", { bubbles: true }));
  doc
    .querySelector("[data-create]")
    .dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => submitted && doc.body.textContent.includes("任务已提交"));
  assert.equal(submitted.regions.length, 1);
  assert.deepEqual(submitted.pointQuote, {
    version: "2026-10-28-v1",
    points: 5,
  });
  assert.equal(submitted.scopeConfirmed, true);
  assert.equal(submitted.sourceGroupId, groupId);
  assert.equal(submitted.model, undefined);
  assert.equal(submitted.ownerId, undefined);
  assert.equal(doc.querySelectorAll("[data-cancel-job]").length, 1);
});
test("customers cannot render operator controls and feedback remains escaped and preserved after failure", async (t) => {
  let operatorCalls = 0;
  const op = await open(t, "operations", async (path) => {
    if (path.includes("/operator/")) operatorCalls++;
  });
  assert.match(op.document.body.textContent, /仅向运营账号开放/);
  assert.equal(op.document.querySelector("[data-policy]"), null);
  assert.equal(operatorCalls, 0);
  const w = await open(t, "home", async (path, options) => {
    if (path.endsWith("/feedback") && options.method === "POST")
      return new Response(JSON.stringify({ message: "暂时无法提交" }), {
        status: 503,
      });
    if (path.endsWith("/feedback"))
      return new Response(
        JSON.stringify({
          feedback: [
            {
              id: "x",
              category: "practice",
              message: "<script>alert(1)</script>",
              reply: "<img src=x onerror=alert(1)>",
              state: "open",
              createdAt: new Date().toISOString(),
            },
          ],
        }),
      );
  });
  const form = w.document.querySelector("[data-feedback]"),
    text = form.querySelector("textarea");
  text.value = "保留手机反馈草稿";
  text.dispatchEvent(new w.Event("input", { bubbles: true }));
  form.dispatchEvent(
    new w.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(() => w.document.body.textContent.includes("暂时无法提交"));
  assert.equal(
    w.document.querySelector("[data-feedback] textarea").value,
    "保留手机反馈草稿",
  );
  assert.equal(w.document.querySelector("script"), null);
  assert.equal(w.document.querySelector('img[src="x"]'), null);
});
test("commercial offline handler never intercepts private API data or stores responses", async () => {
  const source = await readFile("public/commercial-sw.js", "utf8"),
    handlers = {};
  const context = {
    crypto: webcrypto,
    self: {
      addEventListener: (name, fn) => (handlers[name] = fn),
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    fetch: async () => {
      throw Error("offline");
    },
    Response,
  };
  vm.runInNewContext(source, context);
  let intercepted = false;
  handlers.fetch({
    request: {
      mode: "cors",
      method: "GET",
      url: "https://commercial.example/api/v1/library/entries",
    },
    respondWith() {
      intercepted = true;
    },
  });
  assert.equal(intercepted, false);
  let response;
  handlers.fetch({
    request: {
      mode: "navigate",
      method: "GET",
      url: "https://commercial.example/",
    },
    respondWith(p) {
      response = p;
    },
  });
  const offline = await response;
  assert.equal(offline.status, 503);
  assert.equal(offline.headers.get("cache-control"), "no-store");
  const html = await offline.text();
  assert.match(html, /重新连接琴伴/);
  const { document } = new JSDOM(html).window;
  const script = document.querySelector("script");
  const policy = offline.headers.get("content-security-policy");
  assert.ok(
    script.nonce && policy.includes(`script-src 'nonce-${script.nonce}'`),
  );
  assert.ok(!policy.includes("unsafe-inline"));
  let reloads = 0;
  vm.runInNewContext(script.textContent, {
    document,
    location: {
      reload() {
        reloads++;
      },
    },
  });
  document.querySelector("button").click();
  assert.equal(reloads, 1);
});

test("private scores switch layout and rename inline with cancel, validation and retry", async (t) => {
  const record = {
    entryId: jobId,
    documentId: "private-score",
    title: "原曲名",
    instrument: "piano",
    revision: 2,
    updatedAt: new Date().toISOString(),
  };
  const calls = [],
    keys = [];
  const w = await open(
    t,
    "home",
    (path, options) => {
      if (path.startsWith("/api/v1/library/entries?"))
        return Response.json({ records: [record] });
      if (path.endsWith("/rename")) {
        calls.push(JSON.parse(options.body));
        keys.push(options.headers["Idempotency-Key"]);
        if (calls.length === 1)
          return Response.json(
            { message: "保存失败，请重试" },
            { status: 503 },
          );
        return Response.json({
          ...record,
          title: calls.at(-1).title,
          revision: 3,
        });
      }
    },
    (win) => win.history.replaceState(null, "", "#library"),
  );
  const $ = (s) => w.document.querySelector(s);
  await until(() => $("[data-rename]"));
  assert.equal($(".score-shelf").dataset.shelfMode, "grid");
  $("[data-layout-choice=list]").click();
  assert.equal(w.localStorage.getItem("qinban-library-layout"), "list");
  $("[data-rename]").click();
  let input = $(".shelf-edit input");
  assert.equal($("#score-search").disabled, true);
  assert.equal(w.document.activeElement, input);
  assert.equal(input.selectionEnd, record.title.length);
  input.dispatchEvent(
    new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal($(".shelf-edit"), null);
  assert.equal($("#score-search").disabled, false);
  $("[data-rename]").click();
  input = $(".shelf-edit input");
  function type(value) {
    input.value = value;
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
  }
  type(" ");
  $(".shelf-edit").requestSubmit();
  assert.equal(calls.length, 0);
  assert.match($(".shelf-edit [role=alert]").textContent, /输入曲名/);
  input = $(".shelf-edit input");
  input.dispatchEvent(new w.Event("compositionstart", { bubbles: true }));
  type("练");
  $(".shelf-edit").requestSubmit();
  assert.equal(calls.length, 0);
  input.dispatchEvent(new w.Event("compositionend", { bubbles: true }));
  type("  练习 <A>  ");
  $(".shelf-edit").requestSubmit();
  await until(() =>
    $(".shelf-edit [role=alert]")?.textContent.includes("保存失败"),
  );
  assert.equal($(".shelf-edit input").value, "  练习 <A>  ");
  $(".shelf-edit").requestSubmit();
  await until(() => $(".shelf-title h3")?.textContent === "练习 <A>");
  assert.ok(keys[0] && keys[0] === keys[1]);
  assert.deepEqual(calls, [
    { title: "练习 <A>", expectedRevision: 2 },
    { title: "练习 <A>", expectedRevision: 2 },
  ]);
  assert.equal($(".score-shelf").dataset.shelfMode, "list");
});
test("an identity notification clears old titles and loads the new library without an extra focus event", async (t) => {
  let owner = user,
    channel;
  const calls = [];
  const w = await open(
    t,
    "home",
    (path) => {
      if (path.endsWith("/session")) return Response.json(owner);
      if (path.startsWith("/api/v1/library/entries?")) {
        calls.push(owner.user.id);
        return Response.json({
          records: [
            {
              entryId: "one",
              documentId: "s",
              title: "私有-" + owner.user.id,
              revision: 1,
              instrument: "piano",
            },
          ],
        });
      }
    },
    (win) => {
      win.history.replaceState(null, "", "#library");
      win.BroadcastChannel = class {
        constructor() {
          channel = this;
        }
      };
    },
  );
  const title = () => w.document.querySelector(".shelf-title h3")?.textContent;
  await until(() => title() === "私有-" + user.user.id);
  owner = {
    ...user,
    user: { ...user.user, id: "other", email: "other@example.test" },
  };
  channel.onmessage();
  assert.doesNotMatch(w.document.body.textContent, new RegExp(user.user.id));
  await until(() => title() === "私有-other");
  assert.deepEqual(calls, [user.user.id, "other"]);
});
test("discovery defers private requests and retains the search toolbar while the latest result is pending", async (t) => {
  let pending;
  const calls = [];
  const w = await open(t, "home", async (path) => {
    if (
      path.includes("/library/entries") ||
      path.endsWith("/feedback") ||
      path.includes("/recognition/jobs")
    )
      calls.push(path);
    if (path.includes("q=old"))
      return new Promise((resolve) => {
        pending = resolve;
      });
    if (path.includes("q=new")) return Response.json({ records: [] });
    if (path.includes("/library/entries"))
      return Response.json({
        records: [
          {
            entryId: "fine",
            title: "练习",
            instrument: "piano",
            revision: 1,
            documentId: "s",
          },
        ],
      });
  });
  assert.deepEqual(calls, []);
  const $ = (s) => w.document.querySelector(s);
  $(".discover-scroll").scrollTop = 456;
  w.location.hash = "#library";
  await until(() => $("[data-rename]"));
  assert.equal($(".discover-scroll").scrollTop, 0);
  assert.equal(calls.length, 3);
  const input = $("#score-search"),
    methods = $(".shelf-switch");
  methods.querySelector("[data-layout-choice=list]").click();
  function type(value) {
    input.value = value;
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
  }
  type("old");
  await until(() => pending);
  type("new");
  await until(() => $("[data-library]").textContent.includes("没有找到"));
  pending(
    Response.json({
      records: [
        {
          entryId: "old",
          title: "过期结果",
          documentId: "old",
          instrument: "piano",
          revision: 1,
        },
      ],
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal($(".shelf-switch"), methods);
  assert.equal($("#score-search"), input);
  assert.equal($(".shelf-item"), null);
  type("");
  await until(() => $("[data-rename]"));
  assert.equal($(".score-shelf").dataset.shelfMode, "list");
  $("[data-home]").click();
  assert.equal($(".discover-scroll").scrollTop, 456);
});
