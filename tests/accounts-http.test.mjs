import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createAccountDatabase } from "../lib/accounts/database.mjs";
import { createIdentity } from "../lib/accounts/identity.mjs";
import { createPrivateFiles } from "../lib/accounts/storage.mjs";
import { createPrivateLibrary } from "../lib/accounts/private-library.mjs";
import { createPrivateTransfers } from "../lib/accounts/transfers.mjs";
import { createHostedServer } from "../lib/accounts/http.mjs";
import { readScoreDocument } from "../lib/score-document.ts";
import { starterScore } from "../lib/starter-score.mjs";
import { createAccountClient } from "../src/accounts/client.js";
import { createHostedLibrary } from "../src/accounts/client.js";
import { createLibraryClient } from "../src/library.js";
import sharp from "sharp";

test("hosted HTTP authentication, CSRF, account boundaries and late responses", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "qinban-http-")),
    db = await createAccountDatabase({ directory: join(dir, "pg") }),
    mail = [];
  const identity = createIdentity({
      db,
      secret: "s".repeat(64),
      mailer: async (m) => mail.push(m),
    }),
    files = createPrivateFiles(join(dir, "files")),
    library = createPrivateLibrary({ db, files }),
    transfers = createPrivateTransfers({ db, files, library });
  const dist = join(dir, "dist");
  await mkdir(dist);
  await writeFile(join(dist, "index.html"), "<h1>private account test</h1>");
  const server = createHostedServer({
    identity,
    library,
    transfers,
    distDir: dist,
  });
  t.after(async () => {
    if (server.listening) await new Promise((r) => server.close(r));
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((r, j) => {
    server.once("error", j);
    server.listen(0, "127.0.0.1", r);
  });
  const base = "http://127.0.0.1:" + server.address().port;
  function browser() {
    const jar = new Map();
    return {
      jar,
      csrf: "",
      async req(
        path,
        {
          method = "GET",
          body,
          csrf = this.csrf,
          origin = base,
          headers = {},
        } = {},
      ) {
        const h = {
          cookie: [...jar].map(([k, v]) => k + "=" + v).join("; "),
          origin,
          ...headers,
        };
        if (method !== "GET") {
          h["x-csrf-token"] = csrf;
          h["idempotency-key"] = randomUUID();
          if (body !== undefined) {
            h["content-type"] = "application/json";
            body = JSON.stringify(body);
          }
        }
        const r = await fetch(base + "/api/v1" + path, {
          method,
          body,
          headers: h,
        });
        for (const cookie of r.headers.getSetCookie()) {
          const [n, v] = cookie.split(";")[0].split("=");
          if (v) jar.set(n, v);
          else jar.delete(n);
        }
        const data = r.status === 204 ? null : await r.json().catch(() => null);
        return { status: r.status, data, headers: r.headers };
      },
    };
  }
  async function login(b, email) {
    await identity.invite(email);
    const context = await b.req("/auth/context");
    b.csrf = context.data.csrfToken;
    const code = await b.req("/auth/code", {
      method: "POST",
      body: { email, purpose: "login" },
    });
    assert.equal(code.status, 202);
    const sent = mail.find((m) => m.challengeId === code.data.challengeId);
    assert.ok(sent);
    const verified = await b.req("/auth/verify", {
      method: "POST",
      body: { challengeId: code.data.challengeId, code: sent.code },
    });
    assert.equal(verified.status, 200);
    b.csrf = verified.data.csrfToken;
    return verified.data;
  }
  const a = browser(),
    b = browser(),
    sa = await login(a, "http-a@example.test"),
    sb = await login(b, "http-b@example.test");
  await t.test(
    "cookie and authentication routes never expose challenge secrets",
    async () => {
      assert.ok(a.jar.get("qinban_dev_account"));
      const current = await a.req("/session");
      assert.equal(current.data.user.email, "http-a@example.test");
      assert.equal(JSON.stringify(current.data).includes("token_hash"), false);
      const guest = await browser().req("/library/entries");
      assert.equal(guest.status, 401);
    },
  );
  let saved;
  await t.test(
    "CSRF and Origin checks execute before a private write",
    async () => {
      const payload = {
        expectedRevision: 0,
        document: readScoreDocument({ ...starterScore, id: "http-private" }),
        sourceNotation: null,
        sourceGroupIds: [],
        assets: [],
      };
      assert.equal(
        (
          await a.req("/library/entries", {
            method: "POST",
            body: payload,
            csrf: "wrong",
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await a.req("/library/entries", {
            method: "POST",
            body: payload,
            origin: "https://other.example",
          })
        ).status,
        403,
      );
      const r = await a.req("/library/entries", {
        method: "POST",
        body: payload,
      });
      assert.equal(r.status, 201);
      saved = r.data;
      assert.equal(saved.document.id, "http-private");
    },
  );
  await t.test(
    "all cross-account entry and revision paths use 404",
    async () => {
      for (const tail of ["", "/revisions"])
        assert.equal(
          (await b.req("/library/entries/" + saved.summary.entryId + tail))
            .status,
          404,
        );
      assert.equal(
        (
          await b.req(
            "/library/entries/" + saved.summary.entryId + "/restore",
            { method: "POST", body: { expectedRevision: 1 } },
          )
        ).status,
        404,
      );
      assert.equal(
        (
          await b.req("/library/entries/" + saved.summary.entryId + "/rename", {
            method: "POST",
            body: { title: "其他账号", expectedRevision: 1 },
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await b.req("/sessions/" + sa.sessionId, {
            method: "DELETE",
            body: {},
          })
        ).status,
        404,
      );
    },
  );
  await t.test(
    "the hosted server cannot expose old settings, credentials, raw files or local publishing",
    async () => {
      for (const path of [
        "/api/status",
        "/api/settings",
        "/.local/settings.json",
        "/api/cloud-library",
        "/api/v1/resources/../../secret",
      ]) {
        const r = await fetch(base + path, {
          headers: {
            cookie: [...a.jar].map(([k, v]) => k + "=" + v).join("; "),
          },
        });
        assert.ok([403, 404].includes(r.status), path + " " + r.status);
      }
    },
  );
  await t.test("revoked sessions lose access immediately", async () => {
    assert.equal(
      (await a.req("/sessions/" + sa.sessionId, { method: "DELETE", body: {} }))
        .status,
      204,
    );
    assert.equal((await a.req("/library/entries")).status, 401);
    assert.equal((await b.req("/library/entries")).status, 200);
  });
  await t.test(
    "client aborts data returned after identity changed",
    async () => {
      let release;
      const wait = new Promise((r) => (release = r));
      const client = createAccountClient({
        fetchImpl: async (path) => {
          if (path.endsWith("/session"))
            return new Response(
              JSON.stringify({
                ...sb,
                user: { id: "B", email: "B@example.test", state: "active" },
              }),
            );
          await wait;
          return new Response(JSON.stringify({ private: "old-account" }));
        },
      });
      const pending = client.json("/library/entries");
      await client.initialize();
      release();
      await assert.rejects(pending, (e) => e.code === "IDENTITY_CHANGED");
      client.dispose();
    },
  );
  await t.test(
    "a file selected by the previous account is not uploaded after identity changes",
    async () => {
      let release,
        identityId = "A",
        uploadRequests = 0;
      const bytes = new Promise((r) => (release = r)),
        client = createAccountClient({
          fetchImpl: async (path) => {
            if (path.endsWith("/session"))
              return new Response(
                JSON.stringify({
                  ...sb,
                  user: {
                    id: identityId,
                    email: identityId + "@example.test",
                    state: "active",
                  },
                }),
              );
            uploadRequests++;
            throw Error("Old file must not reach a new account");
          },
        });
      await client.initialize();
      const pending = client.upload({
        name: "old-account.png",
        type: "image/png",
        arrayBuffer: () => bytes,
      });
      identityId = "B";
      await client.initialize();
      release(Uint8Array.of(1, 2, 3).buffer);
      await assert.rejects(pending, (e) => e.code === "IDENTITY_CHANGED");
      assert.equal(uploadRequests, 0);
      client.dispose();
    },
  );
  await t.test(
    "the existing player library saves, edits and reopens hosted source images through real HTTP",
    async () => {
      const account = createAccountClient({
        fetchImpl: async (path, options) => {
          const headers = new Headers(options.headers);
          headers.set("origin", base);
          headers.set(
            "cookie",
            [...b.jar].map(([k, v]) => k + "=" + v).join("; "),
          );
          return fetch(base + path, { ...options, headers });
        },
      });
      await account.initialize();
      const playerLibrary = createLibraryClient({
        capabilities: { mode: "hosted" },
        hosted: createHostedLibrary(account),
        storage: null,
      });
      await playerLibrary.initialize();
      const score = {
          version: 1,
          id: "hosted-player-original",
          title: "账号谱面端到端",
          tempo: 80,
          timeSignature: [4, 4],
          keySignature: 0,
          durationBeats: 4,
          notes: [{ id: "a", beat: 0, duration: 4, midi: 60, hand: "right" }],
        },
        png = await sharp({
          create: { width: 64, height: 64, channels: 3, background: "#abcabc" },
        })
          .png()
          .toBuffer();
      await playerLibrary.saveBundle({
        score,
        sourceNotation: {
          version: 1,
          coordinateSpace: "page",
          scoreId: score.id,
          systems: [{ id: "row", page: 1, system: 1 }],
          notes: [{ noteId: "a", page: 1, system: 1, x: 20, y: 20 }],
        },
        assets: [
          { id: "row", mimeType: "image/png", data: png.toString("base64") },
        ],
        reviewStatus: { humanConfirmed: true },
      });
      await playerLibrary.refresh();
      const card = playerLibrary.catalogue.find((card) => card.id === score.id);
      assert.equal(card.title, score.title);
      assert.equal(card.tempo, 80);
      assert.deepEqual(card.timeSignature, [4, 4]);
      assert.equal(card.notes, undefined);
      const selected = await playerLibrary.loadPractice(score.id);
      assert.equal(selected.revision, 1);
      assert.equal(selected.score.notes[0].midi, 60);
      assert.ok(await selected.readSource(() => true));
      const reopened = await playerLibrary.readSource(score);
      assert.ok(reopened);
      assert.ok(reopened.notation.systems[0].imageUrl.startsWith("blob:"));
      assert.deepEqual(
        Buffer.from(
          await (
            await fetch(reopened.notation.systems[0].imageUrl)
          ).arrayBuffer(),
        ),
        png,
      );
      assert.equal(reopened.reviewStatus.humanConfirmed, false);
      await playerLibrary.save(
        { ...score, title: "账号修改已保存" },
        { expectedRevision: 1 },
      );
      assert.equal(playerLibrary.records[0].revision, 2);
      assert.equal(playerLibrary.scores[0].title, "账号修改已保存");
      const privateCopy = await playerLibrary.package(score.id);
      assert.equal(privateCopy.assets[0].data, png.toString("base64"));
      const eid = privateCopy.entryId;
      const key = randomUUID();
      const revised = await playerLibrary.renameEntry(
        eid,
        "  新练习曲名  ",
        2,
        key,
      );
      assert.deepEqual(
        await account.renameEntry(eid, "  新练习曲名  ", 2, key),
        revised,
      );
      assert.equal(revised.title, "新练习曲名");
      await playerLibrary.refresh();
      assert.equal(playerLibrary.revisionFor(selected.score), 1);
      await assert.rejects(playerLibrary.save(selected.score), {
        code: "REVISION_CONFLICT",
      });
      assert.equal(
        (await playerLibrary.package(score.id)).score.title,
        "新练习曲名",
      );
      assert.equal(revised.revision, 3);
      assert.equal(playerLibrary.catalogue[0].title, revised.title);
      const after = await playerLibrary.package(score.id);
      assert.deepEqual(after.document, {
        ...privateCopy.document,
        title: revised.title,
      });
      assert.deepEqual(after.assets, privateCopy.assets);
      assert.deepEqual(after.sourceNotation, privateCopy.sourceNotation);
      await assert.rejects(account.renameEntry(eid, "第二台设备", 2), {
        code: "REVISION_CONFLICT",
      });
      await assert.rejects(account.renameEntry(eid, "   ", 3), {
        code: "INVALID_TITLE",
      });
      assert.equal(
        (await account.renameEntry(eid, "新练习曲名", 3)).revision,
        3,
      );
      const historic = await account.json(
        "/library/entries/" + eid + "/restore",
        { method: "POST", body: { targetRevision: 2, expectedRevision: 3 } },
      );
      assert.deepEqual(historic.document, privateCopy.document);
      // Filter before pagination. SQL wildcard characters are literal text.
      for (const suffix of ["A", "B", "C"]) {
        await account.json("/library/entries", {
          method: "POST",
          body: {
            expectedRevision: 0,
            sourceGroupIds: [],
            assets: [],
            sourceNotation: null,
            document: {
              ...historic.document,
              id: "literal-title-" + suffix,
              title: "钢琴 90%_Take " + suffix,
            },
          },
        });
      }
      const lookup =
        "/library/entries?limit=1&q=" + encodeURIComponent(" 90%_take ");
      let cursor,
        ids = new Set();
      do {
        const page = await account.json(
          lookup + (cursor ? "&cursor=" + cursor : ""),
        );
        assert.equal(page.records.length, 1);
        assert.match(page.records[0].title, /90%_Take/);
        assert.equal(ids.has(page.records[0].entryId), false);
        ids.add(page.records[0].entryId);
        cursor = page.nextCursor;
      } while (cursor);
      assert.equal(ids.size, 3);
      const recent = lookup + "&order=recent";
      const page = await account.json(recent);
      assert.equal(page.records[0].title, "钢琴 90%_Take C");
      const newest = page.records[0];
      await account.renameEntry(
        newest.entryId,
        "钢琴 90%_Take C 修改版",
        newest.revision,
      );
      const secondPage = await account.json(
        recent + "&cursor=" + encodeURIComponent(page.nextCursor),
      );
      assert.equal(secondPage.records[0].title, "钢琴 90%_Take B");
      const thirdPage = await account.json(
        recent + "&cursor=" + encodeURIComponent(secondPage.nextCursor),
      );
      assert.equal(thirdPage.records[0].title, "钢琴 90%_Take A");
      assert.equal(thirdPage.nextCursor, null);
      for (const cursor of [
        newest.entryId,
        newest.entryId + "~not-a-date",
        page.nextCursor + "~bad",
      ]) {
        await assert.rejects(
          account.json(recent + "&cursor=" + encodeURIComponent(cursor)),
          { code: "INVALID_CURSOR" },
        );
      }
      assert.deepEqual(
        (
          await account.json(
            "/library/entries?q=" + encodeURIComponent("90__t"),
          )
        ).records,
        [],
      );
      await assert.rejects(
        account.json("/library/entries?q=" + "a".repeat(101)),
        { code: "INVALID_QUERY" },
      );
      playerLibrary.reset();
      account.dispose();
    },
  );
});

test("listing 100 hosted scores requests only their catalogue", async () => {
  const requests = [];
  const records = Array.from({ length: 100 }, (_, index) => ({
    entryId: "entry-" + index,
    documentId: "score-" + index,
    title: "曲目 " + index,
    instrument: "piano",
    music: { composer: "作曲者", tempo: 90 },
  }));
  const hosted = createHostedLibrary({
    session: {},
    epoch: 0,
    initialize: async () => {},
    subscribe() {},
    checkEpoch() {},
    async json(path) {
      requests.push(path);
      assert.equal(path, "/library/entries?limit=100");
      return { records, nextCursor: null };
    },
  });
  const listed = await hosted.list();
  assert.equal(listed.records.length, 100);
  assert.equal(listed.records[99].summary.composer, "作曲者");
  assert.equal(requests.length, 1);
});
test("a 401 whose response body arrives after sign-in cannot expire the new session", async (t) => {
  let id = "first";
  const reading = Promise.withResolvers(),
    release = Promise.withResolvers();
  const client = createAccountClient({
    fetchImpl: async (path) => {
      if (path === "/api/v1/session")
        return Response.json({ user: { id, state: "active" } });
      const response = new Response("", { status: 401 });
      response.json = () => {
        reading.resolve();
        return release.promise;
      };
      return response;
    },
  });
  t.after(() => client.dispose());
  await client.initialize();
  const pending = client.json("/library/entries");
  await reading.promise;
  id = "second";
  await client.initialize();
  release.resolve({ message: "旧会话已过期" });
  await assert.rejects(pending, { code: "IDENTITY_CHANGED" });
  assert.equal(client.session.user.id, "second");
  assert.equal(client.sessionExpired, false);
});
