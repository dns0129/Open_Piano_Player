import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createHostedRuntime } from "../lib/accounts/runtime.mjs";
import { createAppServer } from "../server.mjs";

test("commercial HTTP separates customer, operator and developer routes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "qinban-commerce-http-")),
    dist = join(dir, "dist"),
    mail = [];
  await mkdir(dist);
  await writeFile(join(dist, "commercial.html"), "<h1>商业版独立入口</h1>");
  await writeFile(join(dist, "practice.html"), "<h1>独立练习室</h1>");
  await mkdir(join(dist, "cloud-library", "scores"), { recursive: true });
  const catalogue = JSON.stringify({
    version: 1,
    scores: Array(100).fill({
      id: "study",
      file: "scores/study.json",
      title: "和弦练习",
    }),
  });
  await writeFile(join(dist, "cloud-library", "index.json"), catalogue);
  await writeFile(
    join(dist, "cloud-library", "scores", "study.json"),
    catalogue,
  );
  await writeFile(join(dist, "other.json"), catalogue);
  const r = await createHostedRuntime({
    directory: join(dir, "data"),
    distDir: dist,
    port: 0,
    mailer: async (m) => mail.push(m),
  });
  t.after(async () => {
    await r.close();
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    r.server.once("error", reject);
    r.server.listen(0, "127.0.0.1", resolve);
  });
  const base = "http://127.0.0.1:" + r.server.address().port;
  await t.test(
    "public scores negotiate compression, avoid repeat downloads and never get immutable caching",
    async () => {
      const headers = { "accept-encoding": "gzip" };
      for (const file of ["index.json", "scores/study.json"]) {
        const url = base + "/cloud-library/" + file;
        const first = await fetch(url, { headers });
        assert.equal(first.status, 200);
        assert.equal(first.headers.get("content-encoding"), "gzip");
        assert.equal(first.headers.get("cache-control"), "no-cache");
        assert.equal(first.headers.get("vary"), "Accept-Encoding");
        assert.ok(
          Number(first.headers.get("content-length")) <
            Buffer.byteLength(catalogue),
        );
        assert.equal(await first.text(), catalogue);
        const again = await fetch(url, {
          headers: { ...headers, "if-none-match": first.headers.get("etag") },
        });
        assert.equal(again.status, 304);
        assert.equal(await again.text(), "");
        const plain = await fetch(url, {
          headers: { "accept-encoding": "gzip;q=0" },
        });
        assert.equal(plain.headers.get("content-encoding"), null);
        assert.equal(await plain.text(), catalogue);
      }
      const other = await fetch(base + "/other.json", { headers });
      assert.equal(other.headers.get("content-encoding"), null);
      assert.equal(await other.text(), catalogue);
      const session = await fetch(base + "/api/v1/session", { headers });
      assert.equal(session.status, 401);
      assert.equal(session.headers.get("content-encoding"), null);
      assert.match(session.headers.get("cache-control"), /no-store/);
      await session.text();
    },
  );
  function browser() {
    const jar = new Map();
    return {
      csrf: "",
      async request(
        path,
        {
          method = "GET",
          body,
          origin = base,
          csrf = this.csrf,
          headers = {},
        } = {},
      ) {
        const h = {
          origin,
          cookie: [...jar].map(([k, v]) => k + "=" + v).join("; "),
          ...headers,
        };
        if (method !== "GET") {
          h["x-csrf-token"] = csrf;
          h["idempotency-key"] = randomUUID();
          h["content-type"] = "application/json";
        }
        const response = await fetch(base + path, {
          method,
          headers: h,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        for (const cookie of response.headers.getSetCookie()) {
          const [name, value] = cookie.split(";")[0].split("=");
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
        const text = await response.text();
        let data;
        try {
          data = JSON.parse(text);
        } catch {}
        return {
          status: response.status,
          data,
          text,
          headers: response.headers,
        };
      },
    };
  }
  async function login(b, email, operator = false) {
    if (operator) await r.identity.bootstrapOperator(email);
    else await r.identity.invite(email);
    const ctx = await b.request("/api/v1/auth/context");
    b.csrf = ctx.data.csrfToken;
    const c = await b.request("/api/v1/auth/code", {
        method: "POST",
        body: { email, purpose: "login" },
      }),
      signed = await b.request("/api/v1/auth/verify", {
        method: "POST",
        body: {
          challengeId: c.data.challengeId,
          code: mail.find((x) => x.challengeId === c.data.challengeId).code,
        },
      });
    b.csrf = signed.data.csrfToken;
    return signed.data;
  }
  const guest = browser(),
    a = browser(),
    b = browser(),
    op = browser(),
    A = await login(a, "http-customer-a@example.test"),
    B = await login(b, "http-customer-b@example.test"),
    O = await login(op, "http-operator@example.test", true);
  await t.test(
    "root serves the commercial entry and guest sees no private jobs or operator data",
    async () => {
      assert.match((await guest.request("/")).text, /商业版独立入口/);
      assert.equal(
        (await guest.request("/api/v1/product")).data.product,
        "qinban-commercial",
      );
      assert.equal(
        (await guest.request("/api/v1/recognition/jobs")).status,
        401,
      );
      assert.equal(
        (await guest.request("/api/v1/recognition/jobs?view=recent")).status,
        401,
      );
      assert.deepEqual(
        (await a.request("/api/v1/recognition/jobs?view=recent")).data,
        { jobs: [] },
      );
      assert.equal(
        (await guest.request("/api/v1/operator/overview")).status,
        401,
      );
      assert.equal((await a.request("/api/v1/operator/users")).status, 403);
      assert.equal(O.user.role, "operator");
      assert.equal(A.user.role, "user");
    },
  );
  await t.test(
    "provider missing stays disabled and never silently uses local OAuth",
    async () => {
      assert.equal(
        (await a.request("/api/v1/recognition/quota")).data.available,
        false,
      );
      const overview = await op.request("/api/v1/operator/overview");
      assert.equal(overview.data.providerConfigured, false);
      const policy = {
        ...overview.data.policy,
        enabled: true,
        dailyCap: 1000000,
        monthlyCap: 1000000,
        jobCap: 10000,
        reason: "缺少供应商配置",
      };
      assert.equal(
        (
          await op.request("/api/v1/operator/policy", {
            method: "PUT",
            body: policy,
          })
        ).status,
        422,
      );
      assert.equal(
        (await op.request("/api/v1/operator/overview")).data.policy.enabled,
        false,
      );
      for (const path of [
        "/api/status",
        "/api/settings",
        "/api/full-score-jobs",
        "/.local/settings.json",
      ])
        assert.ok(
          [403, 404].includes(
            (await a.request(path, { method: "GET" })).status,
          ),
        );
    },
  );
  await t.test(
    "operator writes need CSRF, origin and recent verification, without exposing private score content",
    async () => {
      const policy = (await op.request("/api/v1/operator/overview")).data
          .policy,
        input = { ...policy, reason: "更新公告", announcement: "测试运营公告" };
      assert.equal(
        (
          await op.request("/api/v1/operator/policy", {
            method: "PUT",
            body: input,
            csrf: "wrong",
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await op.request("/api/v1/operator/policy", {
            method: "PUT",
            body: input,
            origin: "https://other.example",
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await op.request("/api/v1/operator/policy", {
            method: "PUT",
            body: input,
          })
        ).status,
        200,
      );
      assert.equal(
        (await guest.request("/api/v1/product")).data.announcement,
        "测试运营公告",
      );
      await r.db.identity((tx) =>
        tx.query(
          "UPDATE qinban_identity.sessions SET reauthenticated_at=$1 WHERE id=$2",
          [new Date(Date.now() - 700000).toISOString(), O.sessionId],
        ),
      );
      assert.equal(
        (
          await op.request("/api/v1/operator/invitations", {
            method: "POST",
            body: { email: "new@example.test", reason: "邀请" },
          })
        ).data.code,
        "RECENT_AUTH_REQUIRED",
      );
      assert.equal(
        (await op.request("/api/v1/operator/jobs")).data.jobs.length,
        0,
      );
    },
  );
  await t.test(
    "feedback stays scoped to customer while an operator can handle explicit submissions",
    async () => {
      const sent = await a.request("/api/v1/feedback", {
        method: "POST",
        body: {
          ownerId: B.user.id,
          category: "practice",
          message: "手机反馈 <script>alert(1)</script>",
        },
      });
      assert.equal(sent.status, 201);
      assert.equal(
        (await b.request("/api/v1/feedback")).data.feedback.length,
        0,
      );
      assert.equal(
        (await a.request("/api/v1/feedback")).data.feedback.length,
        1,
      );
      assert.equal(
        (
          await b.request("/api/v1/operator/feedback/" + sent.data.feedbackId, {
            method: "PUT",
            body: { state: "resolved", reply: "spoof" },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await a.request(
            "/api/v1/source-groups/" + randomUUID() + "/pages/1/preview",
          )
        ).status,
        404,
      );
    },
  );
});

test("developer startup retains local recognition and refuses commercial account operations", async (t) => {
  let reads = 0,
    updates = 0;
  const server = createAppServer({
    developerMode: true,
    settingsStore: {
      async read() {
        reads++;
        return {};
      },
      async update() {
        updates++;
        return { saved: true };
      },
    },
    statusReader: async () => {
      reads++;
      return { available: false };
    },
  });
  t.after(async () => {
    if (server.listening) await new Promise((r) => server.close(r));
  });
  await new Promise((r, j) => {
    server.once("error", j);
    server.listen(0, "127.0.0.1", r);
  });
  const base = "http://127.0.0.1:" + server.address().port,
    r = await fetch(base + "/api/status"),
    status = await r.json(),
    cookie = r.headers.getSetCookie()[0].split(";")[0];
  assert.equal(status.mode, "developer");
  assert.ok(status.features.includes("recognition"));
  assert.equal(status.fullScore.reasoningEffort, "high");
  assert.equal(status.pi.available, false);
  assert.equal(reads, 2);
  const headers = {
    cookie,
    origin: base,
    "x-csrf-token": status.csrfToken,
    "content-type": "application/json",
  };
  assert.equal(
    (
      await fetch(base + "/api/settings", {
        method: "POST",
        headers,
        body: "{}",
      })
    ).status,
    200,
  );
  assert.equal(updates, 1);
  assert.equal(
    (
      await fetch(base + "/api/settings", {
        method: "POST",
        headers: { ...headers, "x-csrf-token": "invalid" },
        body: "{}",
      })
    ).status,
    403,
  );
  assert.equal(updates, 1);
  for (const path of ["/api/v1/recognition/jobs", "/api/v1/operator/policy"]) {
    const res = await fetch(base + path, {
      method: "POST",
      headers,
      body: "{}",
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "COMMERCIAL_APP_REQUIRED");
  }
});
