import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccountDatabase } from "../lib/accounts/database.mjs";
import { createIdentity } from "../lib/accounts/identity.mjs";
import { createHostedServer } from "../lib/accounts/http.mjs";
import { createCommercialOperations } from "../lib/accounts/operations.mjs";
import { createScoreComments } from "../lib/accounts/score-comments.mjs";
import { maintainAccounts } from "../lib/accounts/maintenance.mjs";
import { createPrivateFiles } from "../lib/accounts/storage.mjs";
import { sha } from "../lib/accounts/common.mjs";

const scoreId = "qinban-practice-demo";
const secondScore = "intermediate-beethoven-woo59";
const comments = "/score-comments";
const blocks = "/score-comment-blocks";
const review = "/operator/score-comments";
const authors = "/operator/score-comment-authors";
const list = comments + "?scoreId=" + scoreId;

test("public score discussions through hosted HTTP", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "qinban-comments-"));
  const db = await createAccountDatabase({ directory: join(directory, "pg") });
  let clock = Date.now();
  const now = () => clock;
  const identity = createIdentity({
    db,
    secret: randomUUID(),
    now,
    mailer: async () => assert.fail("unexpected mail"),
  });
  const scoreComments = createScoreComments({ db, identity, now });
  const operations = createCommercialOperations({
    db,
    identity,
    recognition: { budget: {} },
    now,
  });
  const server = createHostedServer({ identity, operations, scoreComments });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1";
  async function user(name, operator = false) {
    const userId = randomUUID(),
      token = randomUUID(),
      sessionId = randomUUID();
    const at = new Date(now()).toISOString();
    const email = name + "@example.test";
    await db.identity(async (tx) => {
      await tx.query(
        "INSERT INTO qinban_identity.users(id,email,created_at,verified_at,is_operator) VALUES($1,$2,$3,$3,$4)",
        [userId, email, at, operator],
      );
      await tx.query(
        `INSERT INTO qinban_identity.sessions(id,user_id,token_hash,created_at,last_seen_at,expires_at,reauthenticated_at,device)
         VALUES($1,$2,$3,$4,$4,$4::timestamptz + interval '1 day',$4,'test')`,
        [sessionId, userId, sha(token), at],
      );
    });
    return { token, ...(await identity.session(token)) };
  }
  const alice = await user("alice"),
    bob = await user("bob"),
    operator = await user("operator", true);
  async function request(
    session,
    path,
    method = "GET",
    body,
    status = 200,
    options = {},
  ) {
    const headers = {
      ...(session && {
        cookie: "qinban_dev_account=" + session.token,
        "x-csrf-token": session.csrfToken,
      }),
      "idempotency-key": randomUUID(),
      "content-type": "application/json",
      ...options,
    };
    const response = await fetch(base + path, {
      method,
      headers,
      body: JSON.stringify(body),
    });
    const result = response.status === 204 ? null : await response.json();
    assert.equal(
      response.status,
      status,
      method + " " + path + " " + JSON.stringify(result),
    );
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return result;
  }
  const post = (session, text, target = scoreId, status = 201, headers) =>
    request(
      session,
      comments,
      "POST",
      { scoreId: target, text },
      status,
      headers,
    );
  const action = (item, action, session = operator, status = 204, headers) =>
    request(
      session,
      review + "/" + item.id,
      "PUT",
      { action, reportVersion: item.reportVersion },
      status,
      headers,
    );
  const mute = (item, muted) =>
    request(operator, authors + "/" + item.authorId, "PUT", { muted }, 204);
  let first, other;

  await t.test(
    "guest reads, public allowlist, origin, CSRF and operation keys",
    async () => {
      assert.deepEqual(await request(null, list), {
        items: [],
        nextCursor: null,
        muted: false,
      });
      await post(null, "测试", scoreId, 401);
      await request(null, blocks, "GET", undefined, 401);
      await request(null, list, "GET", undefined, 403, {
        origin: "https://example.test",
      });
      await post(alice, "测试", scoreId, 403, { "x-csrf-token": "wrong" });
      await post(alice, "测试", scoreId, 428, { "idempotency-key": "" });
      for (const target of [
        randomUUID(),
        "private",
        "__proto__",
        "constructor",
      ]) {
        await post(alice, "测试", target, 404);
        await request(
          null,
          comments + "?scoreId=" + target,
          "GET",
          undefined,
          404,
        );
      }
      for (const suffix of [
        "&cursor=x",
        "&cursor=+275760-09-13T00:00:00.000Z_" + randomUUID(),
        "&cursor=2026-12-30T00:00:00.000Z_" + randomUUID() + "_extra",
        "&limit=51",
        "&limit=0",
        "&limit=1.5",
      ])
        await request(null, list + suffix, "GET", undefined, 422);
      for (const text of [
        " ",
        "a".repeat(501),
        "https://example.test",
        "a@example.test",
        "请联系 138 0013 8000",
        "<script>",
        "广 告加 微 信",
        "去死",
        "甲".repeat(12),
        randomUUID(),
        "\u0000",
        "\u202e",
        "\ud800",
      ])
        await post(alice, text, scoreId, 422);
      await assert.rejects(
        db.private(alice.userId, (tx) =>
          tx.query("SELECT * FROM qinban_identity.score_comments"),
        ),
        (e) => e.code === "42501",
      );
    },
  );

  await t.test(
    "concurrent retry, pending privacy, spoofing and moderation permissions",
    async () => {
      const headers = { "idempotency-key": randomUUID() };
      const data = {
        scoreId,
        text: "  第三小节的节奏要慢一点  ",
        status: "approved",
        userId: bob.userId,
        authorName: bob.email,
      };
      const pair = await Promise.all(
        [1, 2].map(() => request(alice, comments, "POST", data, 201, headers)),
      );
      assert.deepEqual(pair[0], pair[1]);
      first = pair[0];
      assert.equal(first.status, "pending");
      assert.equal(first.text, data.text.trim());
      assert.equal(first.mine, true);
      assert.notEqual(first.authorId, alice.userId);
      assert.equal(JSON.stringify(first).includes(bob.email), false);
      assert.equal(JSON.stringify(first).includes(alice.userId), false);
      await post(alice, "换一条", scoreId, 409, headers);
      await post(alice, data.text, scoreId, 409);
      assert.deepEqual((await request(alice, list)).items, [first]);
      assert.deepEqual((await request(bob, list)).items, []);
      assert.deepEqual((await request(null, list)).items, []);
      await request(bob, comments + "/" + first.id, "DELETE", undefined, 404);
      await request(
        bob,
        comments + "/" + first.id + "/report",
        "POST",
        { reason: "spam" },
        404,
      );
      await request(bob, blocks + "/" + first.authorId, "PUT", {}, 404);
      await request(bob, review, "GET", undefined, 403);
      await action(first, "approve", bob, 403);
      assert.equal((await request(operator, review)).items[0].id, first.id);
      await action(first, "approve");
      const guest = (await request(null, list)).items[0];
      assert.equal(guest.mine, false);
      assert.equal(guest.status, "approved");
      assert.deepEqual(
        (await request(alice, comments, "POST", data, 201, headers)).status,
        "approved",
      );
      await request(
        alice,
        comments + "/" + first.id + "/report",
        "POST",
        { reason: "abuse" },
        404,
      );
    },
  );

  await t.test(
    "reports are per user, reviewed without leaking reporter identities",
    async () => {
      const path = comments + "/" + first.id + "/report";
      await request(bob, path, "POST", { reason: "invalid" }, 422);
      await request(bob, path, "POST", { reason: "spam" }, 204);
      await request(bob, path, "POST", { reason: "other" }, 204);
      await action(first, "approve");
      assert.equal((await request(bob, list)).items[0].reported, true);
      const reported = (await request(operator, review + "?status=reported"))
        .items;
      assert.deepEqual(reported[0].reports, [{ reason: "spam", count: 1 }]);
      assert.match(reported[0].reportVersion, /^[a-f0-9]{64}$/);
      assert.equal(JSON.stringify(reported).includes(bob.userId), false);
      const privacy = await user("privacy");
      await request(privacy, path, "POST", { reason: "privacy" }, 204);
      const stale = await action(reported[0], "dismiss", operator, 409);
      assert.equal(stale.code, "REPORTS_CHANGED");
      assert.match(stale.message, /刷新/);
      const current = (await request(operator, review + "?status=reported"))
        .items[0];
      assert.notEqual(current.reportVersion, reported[0].reportVersion);
      assert.deepEqual(current.reports, [
        { reason: "privacy", count: 1 },
        { reason: "spam", count: 1 },
      ]);
      assert.equal(JSON.stringify(current).includes(privacy.userId), false);
      assert.equal(JSON.stringify(current).includes(privacy.email), false);
      await action(current, "dismiss", bob, 403);
      for (const reportVersion of [undefined, "bad", {}, "0".repeat(64)]) {
        const invalid = await action(
          { ...current, reportVersion },
          "dismiss",
          operator,
          409,
        );
        assert.equal(invalid.code, "REPORTS_CHANGED");
      }
      const headers = { "idempotency-key": randomUUID() };
      await action(current, "dismiss", operator, 204, headers);
      assert.equal(
        (await request(operator, review + "?status=reported")).items.length,
        0,
      );
      const fresh = await user("fresh");
      await request(fresh, path, "POST", { reason: "abuse" }, 204);
      await action(current, "dismiss", operator, 204, headers);
      const added = (await request(operator, review + "?status=reported"))
        .items[0];
      assert.deepEqual(added.reports, [{ reason: "abuse", count: 1 }]);
      const changed = await action(added, "dismiss", operator, 409, headers);
      assert.equal(changed.code, "IDEMPOTENCY_CONFLICT");
      // Either order is safe: dismiss first, or reject a stale snapshot.
      const newcomer = await user("newcomer");
      const [dismissal] = await Promise.all([
        fetch(base + review + "/" + first.id, {
          method: "PUT",
          headers: {
            cookie: "qinban_dev_account=" + operator.token,
            "x-csrf-token": operator.csrfToken,
            "idempotency-key": randomUUID(),
            "content-type": "application/json",
          },
          body: JSON.stringify({
            action: "dismiss",
            reportVersion: added.reportVersion,
          }),
        }),
        request(newcomer, path, "POST", { reason: "privacy" }, 204),
      ]);
      assert.ok([204, 409].includes(dismissal.status));
      const remaining = (await request(operator, review + "?status=reported"))
        .items[0];
      assert.deepEqual(
        remaining.reports,
        dismissal.status === 204
          ? [{ reason: "privacy", count: 1 }]
          : [
              { reason: "abuse", count: 1 },
              { reason: "privacy", count: 1 },
            ],
      );
      assert.equal((await request(null, list)).items.length, 1);
      await action(first, "reject");
      assert.equal(
        (await request(operator, review + "?status=reported")).items.length,
        0,
      );
      assert.equal((await request(null, list)).items.length, 0);
      assert.equal((await request(alice, list)).items[0].status, "rejected");
      await action(first, "approve");
    },
  );

  await t.test(
    "per-viewer blocks span scores, replay cannot undo unblocking, mute hides all posts",
    async () => {
      other = await post(alice, "这里建议放慢速度", secondScore);
      await action(other, "approve");
      assert.equal(other.authorId, first.authorId);
      const path = blocks + "/" + first.authorId;
      const headers = { "idempotency-key": randomUUID() };
      await request(alice, path, "PUT", {}, 404);
      await request(bob, path, "PUT", {}, 204, headers);
      assert.deepEqual((await request(bob, blocks)).items, [
        { authorId: first.authorId, authorName: first.authorName },
      ]);
      assert.equal((await request(bob, list)).items.length, 0);
      assert.equal(
        (await request(bob, comments + "?scoreId=" + secondScore)).items.length,
        0,
      );
      assert.equal((await request(null, list)).items.length, 1);
      await request(bob, path, "DELETE", undefined, 204);
      await request(bob, path, "PUT", {}, 204, headers);
      assert.equal((await request(bob, list)).items.length, 1);
      await mute(first, true);
      assert.equal((await request(null, list)).items.length, 0);
      assert.equal((await request(alice, list)).muted, true);
      await post(alice, "待审核", scoreId, 403);
      assert.equal(
        (await request(operator, review + "?status=muted")).items[0].authorId,
        first.authorId,
      );
      await mute(first, false);
      assert.equal((await request(null, list)).items.length, 1);
    },
  );

  await t.test(
    "pagination handles equal timestamps, deletion and stale keys; rate limit survives deletion",
    async () => {
      const headers = { "idempotency-key": randomUUID() };
      const third = await post(alice, "左手练熟再合手", scoreId, 201, headers);
      await action(third, "approve");
      const page = await request(null, list + "&limit=1");
      const next = await request(
        null,
        list + "&limit=1&cursor=" + encodeURIComponent(page.nextCursor),
      );
      assert.deepEqual(
        new Set([page.items[0].id, next.items[0].id]),
        new Set([third.id, first.id]),
      );
      assert.equal(next.nextCursor, null);
      const deletion = { "idempotency-key": randomUUID() };
      await request(
        alice,
        comments + "/" + third.id,
        "DELETE",
        undefined,
        204,
        deletion,
      );
      await request(
        alice,
        comments + "/" + third.id,
        "DELETE",
        undefined,
        204,
        deletion,
      );
      await post(alice, "左手练熟再合手", scoreId, 404, headers);
      await post(alice, "第四次", scoreId, 429);
      clock += 61_000;
      await post(alice, "第四次");
      await post(alice, "左手练熟再合手", scoreId, 409);
      clock += 600_000;
      await action(first, "reject", operator, 403);
    },
  );

  await t.test(
    "daily limits and review ownership use live identity, including concurrent requests",
    async () => {
      const moderator = await user("second-moderator", true);
      const own = await post(moderator, "自己的评论");
      await action(own, "approve", moderator, 404);
      await request(
        moderator,
        authors + "/" + own.authorId,
        "PUT",
        { muted: true },
        404,
      );
      const writer = await user("writer");
      for (let i = 1; i <= 9; i++) {
        await post(writer, "第" + i + "条评论");
        clock += 61_000;
      }
      const attempt = async (text) => {
        const response = await fetch(base + comments, {
          method: "POST",
          headers: {
            cookie: "qinban_dev_account=" + writer.token,
            "x-csrf-token": writer.csrfToken,
            "idempotency-key": randomUUID(),
            "content-type": "application/json",
          },
          body: JSON.stringify({ scoreId, text }),
        });
        await response.json();
        return response.status;
      };
      const results = await Promise.all([
        attempt("先练右手"),
        attempt("先练左手"),
      ]);
      assert.deepEqual(results.sort(), [201, 429]);
      const page = await request(moderator, review + "?limit=1");
      const next = await request(
        moderator,
        review + "?limit=1&cursor=" + encodeURIComponent(page.nextCursor),
      );
      assert.notEqual(page.items[0].id, next.items[0].id);
      await db.identity((tx) =>
        tx.query(
          "UPDATE qinban_identity.users SET is_operator=false WHERE id=$1",
          [moderator.userId],
        ),
      );
      await request(moderator, review, "GET", undefined, 403);
    },
  );

  await t.test(
    "account deletion hides posts immediately, purges linked rows, and stale cookies read only as guests",
    async () => {
      const fresh = await user("moderator", true);
      const reporter = await user("reporter");
      await request(
        reporter,
        comments + "/" + first.id + "/report",
        "POST",
        { reason: "privacy" },
        204,
      );
      await request(bob, blocks + "/" + first.authorId, "PUT", {}, 204);
      await db.identity((tx) =>
        tx.query(
          "UPDATE qinban_identity.sessions SET reauthenticated_at=$1 WHERE id=$2",
          [new Date(clock).toISOString(), alice.id],
        ),
      );
      const current = await identity.session(alice.token);
      await identity.deleteAccount(current, {
        mode: "immediate",
        confirmationEmail: alice.email,
      });
      assert.equal((await request(null, list)).items.length, 0);
      assert.equal((await request(alice, list)).items.length, 0);
      await post(alice, "已注销", scoreId, 401);
      assert.equal(
        (await request(fresh, review + "?status=reported")).items.length,
        0,
      );
      const files = createPrivateFiles(join(directory, "files"));
      assert.equal(
        (await maintainAccounts({ db, files, now: clock })).accountsPurged,
        1,
      );
      assert.equal((await request(bob, blocks)).items.length, 0);
      const records = await db.identity((tx) =>
        tx.query(
          `SELECT (SELECT count(*) FROM qinban_identity.score_comment_authors WHERE user_id=$1) AS authors,
       (SELECT count(*) FROM qinban_identity.score_comments WHERE author_id=$2) AS comments,
       (SELECT count(*) FROM qinban_identity.score_comment_receipts WHERE user_id=$1) AS receipts,
       (SELECT count(*) FROM qinban_identity.score_comment_reports WHERE comment_id=$3) AS reports`,
          [alice.userId, first.authorId, first.id],
        ),
      );
      assert.deepEqual(
        Object.values(records.rows[0]).map(Number),
        [0, 0, 0, 0],
      );
    },
  );
});
