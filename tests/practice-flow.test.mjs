import test from "node:test";
import assert from "node:assert/strict";
import { boot, until } from "./app-harness.mjs";

const musicxml = `<?xml version="1.0"?><score-partwise version="4.0"><work><work-title>流程测试曲</work-title></work><identification><creator type="composer">Tester</creator></identification><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes><note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><staff>1</staff></note><note><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration><staff>1</staff></note><backup><duration>4</duration></backup><note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><staff>2</staff></note></measure></part></score-partwise>`;

test("opening the library waits behind progress, unlocks after an error, and can retry", async (t) => {
  let complete;
  const { doc, requests } = await boot(t, {
    fetchResponse: (path) =>
      path === "/api/library"
        ? new Promise((resolve) => {
            complete = resolve;
          })
        : undefined,
  });
  const app = doc.querySelector("#app");
  assert.ok(!app.inert, "preloading during practice leaves it interactive");
  doc.querySelector('.main-nav [data-nav="library"]').click();
  assert.ok(doc.querySelector("#library-loading:not([hidden]) progress"));
  assert.equal(app.inert, true);
  assert.equal(requests.filter((path) => path === "/api/library").length, 1);
  complete(Response.json({ error: "暂时无法读取" }, { status: 500 }));
  await until(() => !app.inert, "曲库失败后应恢复操作");
  assert.ok(doc.querySelector("#library-loading").hidden);
  assert.match(
    doc.querySelector(".view-library [role=alert]").textContent,
    /暂时无法读取/,
  );
  doc.querySelector("[data-library-retry]").click();
  assert.ok(!doc.querySelector("#library-loading").hidden);
  await until(
    () => requests.filter((path) => path === "/api/library").length === 2,
    "重试应重新读取曲库",
  );
  complete(Response.json({ records: [] }));
  await until(() => !app.inert, "加载成功后应恢复操作");
  assert.ok(doc.querySelector("#library-loading").hidden);
  assert.ok(doc.querySelector(".view-library .cloud-library-empty"));
});

// Import through the real file input, then export through the export dialog;
// the parsers and exporters are loaded on demand along the way.
test("a MusicXML import reaches the practice room and exports as MusicXML and MIDI", async (t) => {
  const { w, doc } = await boot(t, { staticSite: true });
  const downloads = [];
  w.URL.createObjectURL = (blob) => {
    downloads.push(blob);
    return "blob:fixture";
  };
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () {
    downloads.at(-1).fileName = this.download;
  };

  const input = doc.querySelector("#file-input");
  const file = new w.File([musicxml], "flow.musicxml", {
    type: "application/vnd.recordare.musicxml+xml",
  });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new w.Event("change"));
  await until(
    () => doc.querySelector(".practice-current")?.textContent === "流程测试曲",
    "导入后练习室应显示新曲",
  );
  assert.match(
    doc.querySelector('.main-nav [data-nav="library"] small')?.textContent ||
      "",
    /^1$/,
    "曲库计数应包含新导入的曲目",
  );

  doc.querySelector("[data-export]").click();
  doc.querySelector('[data-format="xml"]').click();
  await until(() => downloads.length === 1, "应生成 MusicXML 文件");
  assert.equal(downloads[0].fileName, "流程测试曲.musicxml");
  const xml = await downloads[0].text();
  assert.match(xml, /<score-partwise/);
  assert.match(xml, /流程测试曲/);

  doc.querySelector("[data-export]").click();
  doc.querySelector('[data-format="midi"]').click();
  await until(() => downloads.length === 2, "应生成 MIDI 文件");
  assert.equal(downloads[1].fileName, "流程测试曲.mid");
  const header = new Uint8Array(await downloads[1].arrayBuffer()).slice(0, 4);
  assert.equal(String.fromCharCode(...header), "MThd");
});

test("a late original score keeps the editor and shares its source request", async (t) => {
  const { normalizeLibraryRecord } = await import("../lib/library-format.ts");
  const { starterScore } = await import("../lib/starter-score.mjs");
  const score = { ...starterScore, id: "with-source" };
  const record = normalizeLibraryRecord({
    score,
    sourceNotation: {
      version: 1,
      scoreId: score.id,
      systems: [{ id: "row", page: 1, system: 1 }],
      notes: [{ noteId: score.notes[0].id, page: 1, system: 1, x: 10, y: 10 }],
    },
    assets: [{ id: "row", mimeType: "image/png", data: "YQ==" }],
  });
  const pending = [];
  const { w, doc } = await boot(t, {
    fetchResponse: (path) =>
      path === "/api/library"
        ? Response.json({ records: [record] })
        : path.includes("/records/")
          ? new Promise((resolve) => pending.push(resolve))
          : undefined,
  });
  w.URL.createObjectURL = () => "blob:row";
  w.URL.revokeObjectURL = () => {};
  doc.querySelector('.main-nav [data-nav="library"]').click();
  await until(() => doc.querySelector('[data-open="with-source"]'), "曲目录入");
  doc.querySelector('[data-open="with-source"]').click();
  await until(() => pending.length, "开始读取原谱");
  doc.querySelector("[data-edit-notes]").click();
  const host = doc.querySelector("#note-editor-host");
  await new Promise((resolve) => setImmediate(resolve));
  const total = pending.length;
  for (const resolve of pending) resolve(Response.json(record));
  await until(() => doc.querySelector('[data-mode="source"]'), "原图参考入口");
  assert.equal(total, 1);
  assert.equal(doc.querySelector("#note-editor-host"), host);
  await until(() => host.childElementCount, "编辑器可用");
});

test("startup restoration respects navigation while the catalogue is loading", async (t) => {
  const { starterScore } = await import("../lib/starter-score.mjs");
  const score = { ...starterScore, id: "remembered", title: "上次练习" };
  let finish;
  const { doc } = await boot(t, {
    beforeStart: (w) =>
      w.localStorage.setItem("qinban-active-score", JSON.stringify(score.id)),
    fetchResponse: (path) =>
      path === "/api/library"
        ? new Promise((r) => (finish = r))
        : path === "/api/cloud-library"
          ? Response.json({ version: 1, scores: [] })
          : undefined,
  });
  doc.querySelector('.main-nav [data-nav="search"]').click();
  finish(Response.json({ records: [{ id: score.id, score }] }));
  await until(
    () =>
      doc.querySelector('.main-nav [data-nav="library"] small').textContent ===
      "1",
    "曲库加载",
  );
  assert.ok(doc.querySelector(".view-search"));
});

test("a hosted practice link opens only the selected document and skips the original PDF", async (t) => {
  const { starterScore } = await import("../lib/starter-score.mjs");
  const { readScoreDocument } = await import("../lib/score-document.ts");
  const records = [1, 2].map((i) => ({
    entryId: "e" + i,
    documentId: "d" + i,
    title: "私有曲" + i,
    instrument: "piano",
    revision: 1,
  }));
  const score = { ...starterScore, id: "d2", title: records[1].title };
  const { w, doc, requests, startup } = await boot(t, {
    hosted: true,
    url: "http://localhost/practice.html?entry=e2",
    fetchResponse(path) {
      if (path === "/api/v1/session")
        return Response.json({
          user: { id: "a", state: "active" },
          sessionId: "s",
        });
      if (path === "/api/v1/library/entries?limit=100")
        return Response.json({ records });
      if (path === "/api/v1/library/entries/e2")
        return Response.json({
          summary: records[1],
          document: readScoreDocument(score),
          sourceNotation: null,
          assets: [{ role: "original", resourceId: "pdf" }],
        });
    },
  });
  await startup;
  assert.equal(doc.querySelector(".practice-current").textContent, "私有曲2");
  assert.equal(
    requests.filter((p) => p === "/api/v1/library/entries/e2").length,
    1,
  );
  assert.equal(requests.includes("/api/v1/library/entries/e1"), false);
  assert.equal(requests.includes("/api/v1/resources/pdf"), false);
  assert.equal(
    requests.some((p) => p.startsWith("/api/v1/library/entries?")),
    false,
  );
  doc.querySelector('.mobile-nav [data-nav="audio"]').click();
  assert.equal(w.location.search, "?view=audio");
  doc.querySelector('.mobile-nav [data-nav="practice"]').click();
  assert.equal(w.location.search, "?entry=e2");
  assert.equal(doc.querySelector(".practice-current").textContent, "私有曲2");
});

test("a delayed first hosted sign-in preserves the user's navigation", async (t) => {
  let authenticate;
  const { doc, startup } = await boot(t, {
    hosted: true,
    fetchResponse: (path) => {
      if (path === "/api/v1/session")
        return new Promise((resolve) => (authenticate = resolve));
      if (path.endsWith("/cloud-library/index.json"))
        return Response.json({ version: 1, scores: [] });
      return Response.json({ records: [] });
    },
  });
  await until(() => authenticate, "准备账号请求");
  doc.querySelector('.main-nav [data-nav="search"]').click();
  authenticate(
    Response.json({ user: { id: "a", state: "active" }, sessionId: "s" }),
  );
  await startup;
  assert.ok(doc.querySelector(".view-search"));
});

test("local catalogue loads one saved score and switches notation without replacing transport", async (t) => {
  const { starterScore } = await import("../lib/starter-score.mjs");
  const score = { ...starterScore, id: "saved", title: "双手练习" };
  const { doc, startup, requests } = await boot(t, {
    beforeStart: (w) =>
      w.localStorage.setItem("qinban-active-score", JSON.stringify(score.id)),
    fetchResponse: (path) =>
      path === "/api/library"
        ? Response.json({
            records: [
              {
                id: score.id,
                revision: 3,
                summary: { id: score.id, title: score.title },
              },
            ],
          })
        : path === "/api/library/practice/saved"
          ? Response.json({ revision: 3, score, hasSource: false })
          : undefined,
  });
  await startup;
  assert.equal(doc.querySelector(".practice-current").textContent, score.title);
  assert.equal(requests.includes("/api/library/records/saved"), false);
  const play = doc.querySelector("#play");
  doc.querySelector('button[data-mode="numbered"]').click();
  assert.equal(doc.querySelector("#play"), play);
  assert.equal(doc.querySelector(".notation-switch select").value, "numbered");
  assert.equal(
    doc.querySelectorAll('.notation-note-glow[visibility="visible"]').length,
    2,
  );
  assert.equal(doc.querySelectorAll(".practice-score-heading").length, 1);
  doc.querySelector('button[data-mode="staff"]').click();
  assert.ok(doc.querySelector(".notation-root[data-mode=staff]"));
});

test("a deferred local guitar selection keeps the current view and cannot replace later navigation", async (t) => {
  const { guitarStarterScore } = await import("../lib/guitar.mjs");
  const score = {
    ...guitarStarterScore,
    id: "saved-guitar",
    title: "吉他分解和弦练习",
  };
  let resolve;
  const { w, doc, startup } = await boot(t, {
    beforeStart: (w) =>
      w.localStorage.setItem(
        "qinban-active-score-guitar",
        JSON.stringify(score.id),
      ),
    fetchResponse: (path) =>
      path === "/api/library"
        ? Response.json({
            records: [
              {
                id: score.id,
                revision: 1,
                summary: {
                  id: score.id,
                  title: score.title,
                  instrument: "guitar",
                },
              },
            ],
          })
        : path === "/api/library/practice/saved-guitar"
          ? new Promise((done) => {
              resolve = () =>
                done(Response.json({ score, revision: 1, hasSource: false }));
            })
          : undefined,
  });
  await startup;
  const guitar = () =>
    doc.querySelector('button[data-section="guitar"]').click();
  guitar();
  await until(() => resolve, "加载上次的吉他谱");
  doc.querySelector('.main-nav [data-nav="library"]').click();
  resolve();
  await new Promise((done) => setImmediate(done));
  assert.ok(doc.querySelector(".app-shell[data-section=piano] .view-library"));
  resolve = null;
  guitar();
  await until(() => resolve, "重新选择吉他");
  resolve();
  await until(
    () => doc.querySelector(".app-shell[data-section=guitar] .view-library"),
    "在曲库里切换乐器",
  );
  doc.querySelector('.main-nav [data-nav="practice"]').click();
  assert.equal(doc.querySelector(".practice-current").textContent, score.title);
  assert.equal(
    w.localStorage.getItem("qinban-active-score-guitar"),
    JSON.stringify(score.id),
  );
});
test("switching accounts during a digital import discards the file before staging and practice", async (t) => {
  let owner = "first",
    channel;
  const { w, doc, startup, requests } = await boot(t, {
    hosted: true,
    beforeStart(win) {
      win.BroadcastChannel = class {
        constructor() {
          channel = this;
        }
      };
    },
    fetchResponse(path) {
      if (path === "/api/v1/session")
        return Response.json({
          user: { id: owner, state: "active" },
          sessionId: owner,
        });
    },
  });
  await startup;
  const read = Promise.withResolvers(),
    release = Promise.withResolvers();
  const input = doc.querySelector("#file-input");
  const file = new w.File([musicxml], "private.musicxml");
  file.arrayBuffer = () => {
    read.resolve();
    return release.promise;
  };
  Object.defineProperty(input, "files", { value: [file] });
  const result = input.onchange({ target: input });
  await read.promise;
  owner = "second";
  channel.onmessage();
  await until(
    () => requests.filter((p) => p === "/api/v1/session").length >= 2,
    "刷新新账号",
  );
  release.resolve(new TextEncoder().encode(musicxml).buffer);
  await result;
  assert.equal(
    requests.some((p) => /^\/api\/v1\/(uploads|library)/.test(p)),
    false,
  );
  assert.doesNotMatch(doc.body.textContent, /流程测试曲/);
});

test("a visitor can open a digital score without uploading the original or writing a private entry", async (t) => {
  const { w, doc, startup, requests } = await boot(t, {
    hosted: true,
    fetchResponse: (path) =>
      path === "/api/v1/session" ? Response.json({}, { status: 401 }) : null,
  });
  await startup;
  const input = doc.querySelector("#file-input");
  Object.defineProperty(input, "files", {
    value: [new w.File([musicxml], "test.musicxml")],
  });
  await input.onchange({ target: input });
  assert.equal(
    doc.querySelector(".practice-current").textContent,
    "流程测试曲",
  );
  assert.equal(
    requests.some((p) => /^\/api\/v1\/(uploads|library)/.test(p)),
    false,
  );
});
test("opening a saved score from audio updates the reload target, while filtering cannot match control labels", async (t) => {
  const { starterScore } = await import("../lib/starter-score.mjs");
  const score = {
    ...starterScore,
    id: "local-reload",
    title: "课堂练习 · 双手",
    source: { kind: "audio-transcription" },
  };
  const { w, doc, startup } = await boot(t, {
    url: "http://localhost/?view=audio",
    fetchResponse(path) {
      if (path === "/api/library")
        return Response.json({
          records: [{ id: score.id, revision: 2, score }],
        });
    },
  });
  await startup;
  doc.querySelector('.mobile-nav [data-nav="library"]').click();
  await until(() => !doc.querySelector("#app").inert, "等待曲库刷新");
  assert.equal(w.location.search, "?view=library");
  const input = doc.querySelector("#library-query");
  const row = doc.querySelector("[data-card]");
  assert.equal(
    row.querySelector("[data-library-listen]").getAttribute("aria-label"),
    "试听" + score.title,
  );
  for (const [query, hidden] of [
    ["修订历史", true],
    ["课堂", false],
    ["", false],
  ]) {
    input.value = query;
    input.dispatchEvent(new w.Event("input"));
    assert.equal(row.hidden, hidden);
    assert.equal(doc.querySelector("[data-filter-empty]").hidden, !hidden);
  }
  row.querySelector(".device-open").click();
  assert.equal(w.location.search, "?view=practice");
  assert.equal(
    JSON.parse(w.localStorage.getItem("qinban-active-score")),
    score.id,
  );
  assert.equal(doc.querySelector(".practice-current").textContent, score.title);
  assert.equal(
    w.history.length,
    1,
    "switching tabs must not accumulate stale entries",
  );
});
