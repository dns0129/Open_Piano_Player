// @ts-check
import sharp from "sharp";
import { normalizeLibraryRecord } from "../library-format.ts";
import { validateScoreDocument } from "../score-document.ts";
import { fail, missing, uuid, id, iso, sha, digest, audit } from "./common.mjs";
import { validatePrivateFile } from "./storage.mjs";

export function createPrivateLibrary({
  db,
  files,
  now = () => Date.now(),
  quotaBytes = 1024 * 1024 * 1024,
}) {
  const date = () => new Date(now()).toISOString(),
    ownerTx = (owner, fn) => db.private(owner, fn);
  const requireId = (v) => {
    if (!uuid(v)) throw missing();
    return v;
  };
  const summary = (e) => ({
    entryId: e.id,
    documentId: e.document_id,
    title: e.title,
    instrument: e.instrument,
    revision: e.revision,
    sourceKind: e.source_kind,
    reviewState: e.review_state,
    updatedAt: iso(e.updated_at),
    deletedAt: e.deleted_at ? iso(e.deleted_at) : null,
  });
  async function resource(tx, owner, rid) {
    requireId(rid);
    const r = (
      await tx.query(
        "SELECT * FROM qinban_private.resources WHERE owner_id=$1 AND id=$2 AND state='ready'",
        [owner, rid],
      )
    ).rows[0];
    if (!r) throw missing();
    return r;
  }
  const resourceView = (r) => ({
    resourceId: r.id,
    sha256: r.sha256,
    mimeType: r.mime_type,
    bytes: Number(r.byte_size),
    state: "ready",
    ...(r.metadata.width
      ? { width: r.metadata.width, height: r.metadata.height }
      : {}),
    name: r.metadata.name,
    ...(r.metadata.pages ? { pages: r.metadata.pages } : {}),
    ...(r.metadata.recognitionResourceId
      ? { recognitionResourceId: r.metadata.recognitionResourceId }
      : {}),
  });
  async function entry(tx, owner, eid, { deleted = false } = {}) {
    requireId(eid);
    const e = (
      await tx.query(
        "SELECT * FROM qinban_private.entries WHERE owner_id=$1 AND id=$2 FOR UPDATE",
        [owner, eid],
      )
    ).rows[0];
    if (!e || (!deleted && e.deleted_at)) throw missing();
    return e;
  }
  async function mutation(owner, operation, key, input, fn) {
    if (typeof key !== "string" || key.length < 16 || key.length > 128)
      throw fail("IDEMPOTENCY_REQUIRED", "请重新提交操作。", 428);
    return ownerTx(owner, async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        owner + ":mutation:" + key,
      ]);
      const hash = digest(input),
        r = (
          await tx.query(
            "SELECT * FROM qinban_private.receipts WHERE owner_id=$1 AND operation=$2 AND idempotency_key=$3",
            [owner, operation, key],
          )
        ).rows[0];
      if (r) {
        if (r.request_hash !== hash)
          throw fail("IDEMPOTENCY_CONFLICT", "同一操作标识对应不同内容。", 409);
        return r.response;
      }
      const result = await fn(tx);
      await tx.query(
        "INSERT INTO qinban_private.receipts VALUES($1,$2,$3,$4,$5,$6)",
        [owner, operation, key, hash, JSON.stringify(result), date()],
      );
      await audit(
        tx,
        owner,
        operation,
        result.entryId || result.summary?.entryId || result.resourceId || "",
        date(),
      );
      return result;
    });
  }
  async function hydrate(tx, owner, payload) {
    const assets = [];
    let originalFile;
    for (const a of payload.assets) {
      const r = await resource(tx, owner, a.resourceId),
        data = (await files.read(owner, r.id)).toString("base64");
      if (a.role === "original")
        originalFile = {
          name: r.metadata.name || "source",
          mimeType: r.mime_type,
          data,
        };
      else
        assets.push({
          id: a.assetId,
          page: a.page,
          system: a.system,
          mimeType: r.mime_type,
          data,
        });
    }
    return { assets, originalFile };
  }
  async function payloadInput(tx, owner, input) {
    if (
      !input ||
      !Number.isInteger(input.expectedRevision) ||
      input.expectedRevision < 0
    )
      throw fail("REVISION_REQUIRED", "保存需要当前修订号。", 428);
    if (
      !Array.isArray(input.assets) ||
      input.assets.length > 1000 ||
      !Array.isArray(input.sourceGroupIds) ||
      input.sourceGroupIds.length > 100
    )
      throw fail("INVALID_LIBRARY_DATA", "曲库资源列表无效。");
    const assets = [],
      assetIds = new Set();
    for (const a of input.assets) {
      if (
        !a ||
        !["original", "source_image", "crop"].includes(a.role) ||
        typeof a.assetId !== "string" ||
        !a.assetId ||
        assetIds.has(a.assetId)
      )
        throw fail("INVALID_ASSET", "资源引用无效。");
      assetIds.add(a.assetId);
      const r = await resource(tx, owner, a.resourceId);
      if (a.role !== "original" && !r.mime_type.startsWith("image/"))
        throw fail("INVALID_ASSET", "原图必须为已验证的图片。");
      assets.push({
        resourceId: r.id,
        assetId: a.assetId,
        role: a.role,
        ...(a.page ? { page: a.page } : {}),
        ...(a.system ? { system: a.system } : {}),
      });
    }
    const sourceGroupIds = [...new Set(input.sourceGroupIds)];
    for (const gid of sourceGroupIds) {
      requireId(gid);
      if (
        !(
          await tx.query(
            "SELECT id FROM qinban_private.source_groups WHERE owner_id=$1 AND id=$2",
            [owner, gid],
          )
        ).rows.length
      )
        throw missing();
    }
    const bits = await hydrate(tx, owner, { assets });
    const record = normalizeLibraryRecord(
      {
        document: input.document,
        sourceNotation: input.sourceNotation || null,
        assets: bits.assets,
        ...(bits.originalFile ? { originalFile: bits.originalFile } : {}),
        warnings: input.warnings || [],
        reviewStatus: { status: "unreviewed", humanConfirmed: false },
      },
      undefined,
      date(),
    );
    record.document = validateScoreDocument(record.document);
    return {
      document: record.document,
      sourceNotation: record.sourceNotation,
      assets,
      sourceGroupIds,
      warnings: record.warnings,
      reviewStatus: { status: "unreviewed", humanConfirmed: false },
    };
  }
  async function saveTx(tx, owner, eid, input) {
    const current = eid ? await entry(tx, owner, eid) : null;
    const expected = input?.expectedRevision;
    if (!Number.isInteger(expected) || expected < 0)
      throw fail("REVISION_REQUIRED", "保存需要当前修订号。", 428);
    if (current && current.revision !== expected)
      throw fail(
        "REVISION_CONFLICT",
        "乐谱已更新；请保留草稿并重新载入或另存。",
        409,
      );
    if (!current && expected !== 0)
      throw fail("REVISION_CONFLICT", "新曲谱的修订号应为 0。", 409);
    const payload = await payloadInput(tx, owner, input),
      doc = payload.document;
    let sourceKind = "digital";
    if (payload.sourceGroupIds.length)
      sourceKind = (
        await tx.query(
          "SELECT kind FROM qinban_private.source_groups WHERE owner_id=$1 AND id=$2",
          [owner, payload.sourceGroupIds[0]],
        )
      ).rows[0].kind;
    if (current && doc.id !== current.document_id)
      throw fail("DOCUMENT_ID_CHANGED", "修改版请使用另存副本。");
    if (!current) {
      const prior = await tx.query(
        "SELECT id FROM qinban_private.entries WHERE owner_id=$1 AND document_id=$2",
        [owner, doc.id],
      );
      if (prior.rows.length)
        throw fail(
          "REVISION_CONFLICT",
          "已有同 ID 曲谱，请更新或另存副本。",
          409,
        );
      eid = id();
      await tx.query(
        "INSERT INTO qinban_private.entries(id,owner_id,document_id,revision,title,instrument,source_kind,created_at,updated_at) VALUES($1,$2,$3,1,$4,$5,$6,$7,$7)",
        [
          eid,
          owner,
          doc.id,
          doc.title,
          doc.instrument || "piano",
          sourceKind,
          date(),
        ],
      );
    }
    return writeRevision(tx, owner, eid, expected + 1, payload, sourceKind);
  }
  async function writeRevision(tx, owner, eid, rev, payload, sourceKind) {
    const doc = payload.document;
    await tx.query(
      "INSERT INTO qinban_private.revisions VALUES($1,$2,$3,$4,$5,$6)",
      [owner, eid, rev, JSON.stringify(payload), digest(payload), date()],
    );
    for (const rid of new Set(payload.assets.map((a) => a.resourceId)))
      await tx.query(
        "INSERT INTO qinban_private.revision_resources VALUES($1,$2,$3,$4)",
        [owner, eid, rev, rid],
      );
    for (const gid of payload.sourceGroupIds)
      await tx.query(
        "INSERT INTO qinban_private.revision_sources VALUES($1,$2,$3,$4)",
        [owner, eid, rev, gid],
      );
    await tx.query(
      "UPDATE qinban_private.entries SET revision=$1,title=$2,instrument=$3,updated_at=$4,deleted_at=NULL,source_kind=$7 WHERE owner_id=$5 AND id=$6",
      [
        rev,
        doc.title,
        doc.instrument || "piano",
        date(),
        owner,
        eid,
        sourceKind,
      ],
    );
    const e = (
      await tx.query(
        "SELECT * FROM qinban_private.entries WHERE owner_id=$1 AND id=$2",
        [owner, eid],
      )
    ).rows[0];
    return {
      summary: summary(e),
      document: payload.document,
      sourceNotation: payload.sourceNotation,
      sourceGroupIds: payload.sourceGroupIds,
      assets: payload.assets,
      warnings: payload.warnings,
    };
  }
  const api = {
    // The shelf only needs the four latest progress summaries. Avoid loading
    // recognition payloads, source images, attempts or individual job details.
    async recentRecognitionJobs(owner) {
      return ownerTx(owner, async (tx) => {
        const { rows } = await tx.query(
          `SELECT j.id, j.title, j.state, count(r.region_id)::int AS total,
                  count(*) FILTER (WHERE r.state='complete')::int AS complete
           FROM (
             SELECT id, owner_id, manifest->>'title' AS title, state, created_at
             FROM qinban_private.recognition_jobs WHERE owner_id=$1
             ORDER BY created_at DESC, id DESC LIMIT 4
           ) j
           LEFT JOIN qinban_private.recognition_regions r
             ON r.owner_id=j.owner_id AND r.job_id=j.id
           GROUP BY j.id, j.title, j.state, j.created_at
           ORDER BY j.created_at DESC, j.id DESC`,
          [owner],
        );
        return {
          jobs: rows.map(({ id: jobId, title, state, total, complete }) => ({
            jobId,
            title,
            state,
            progress: { total, complete },
          })),
        };
      });
    },
    /**
     * @param {string} owner
     * @param {{ cursor?: string | null, limit?: number | string | null, deleted?: boolean, query?: string | null, recent?:boolean }} [options]
     */
    async list(
      owner,
      { cursor, limit = 30, deleted = false, query = "", recent = false } = {},
    ) {
      limit = Math.min(100, Math.max(1, Math.floor(Number(limit) || 30)));
      query = (query || "").trim();
      if (query.length > 100)
        throw fail("INVALID_QUERY", "请输入 100 字以内的曲名。");
      // Existing API consumers keep their UUID cursor. The home shelf uses
      // a stable (timestamp,id) boundary even if the last row is renamed.
      const [cursorId, at, extra] =
        recent && cursor ? cursor.split("~") : [cursor];
      const time = at && new Date(at);
      if (
        cursor &&
        (!uuid(cursorId) ||
          (recent &&
            (!time ||
              !Number.isFinite(time.valueOf()) ||
              time.toISOString() !== at ||
              extra !== undefined)))
      )
        throw fail("INVALID_CURSOR", "分页位置无效。");
      const order = recent ? "e.updated_at DESC, e.id DESC" : "e.id";
      const after = recent
        ? "(e.updated_at,e.id)<($6::timestamptz,$3::uuid)"
        : "e.id>$3::uuid";
      return ownerTx(owner, async (tx) => {
        const r = await tx.query(
          `SELECT e.*, jsonb_strip_nulls(jsonb_build_object(
              'composer', r.payload->'document'->'composer',
              'tempo', r.payload->'document'->'tempo',
              'mode', r.payload->'document'->'mode',
              'timeSignature', r.payload->'document'->'timeSignature',
              'keySignature', r.payload->'document'->'keySignature'
            )) AS music
           FROM (SELECT * FROM qinban_private.entries e
             WHERE e.owner_id=$1 AND (e.deleted_at IS NOT NULL)=$2 AND ($3::uuid IS NULL OR ${after})
               AND ($5::text = '' OR strpos(lower(e.title),lower($5))>0)
             ORDER BY ${order} LIMIT $4) e
           JOIN qinban_private.revisions r ON (r.owner_id,r.entry_id,r.revision)=(e.owner_id,e.id,e.revision)
           ORDER BY ${order}`,
          [
            owner,
            deleted,
            cursorId || null,
            limit + 1,
            query,
            ...(recent ? [at || null] : []),
          ],
        );
        const last = r.rows[limit - 1];
        return {
          records: r.rows
            .slice(0, limit)
            .map((row) => ({ ...summary(row), music: row.music })),
          nextCursor:
            r.rows.length > limit
              ? recent
                ? last.id + "~" + iso(last.updated_at)
                : last.id
              : null,
        };
      });
    },
    async read(owner, eid, revision) {
      return ownerTx(owner, async (tx) => {
        const e = await entry(tx, owner, eid);
        const r = (
          await tx.query(
            "SELECT * FROM qinban_private.revisions WHERE owner_id=$1 AND entry_id=$2 AND revision=$3",
            [owner, eid, revision || e.revision],
          )
        ).rows[0];
        if (!r) throw missing();
        return {
          summary: { ...summary(e), revision: r.revision },
          ...r.payload,
        };
      });
    },
    save: (owner, eid, input, key) =>
      mutation(owner, "save:" + String(eid || "new"), key, input, (tx) =>
        saveTx(tx, owner, eid, input),
      ),
    rename: (owner, eid, input, key) =>
      mutation(owner, "rename:" + eid, key, input, async (tx) => {
        const current = await entry(tx, owner, eid);
        if (!Number.isInteger(input?.expectedRevision))
          throw fail("REVISION_REQUIRED", "改名需要当前修订号。", 428);
        if (current.revision !== input.expectedRevision)
          throw fail(
            "REVISION_CONFLICT",
            "乐谱已更新，请刷新曲库后再改名。",
            409,
          );
        const title = typeof input.title === "string" ? input.title.trim() : "";
        if (!title || title.length > 200 || /[\u0000-\u001f]/u.test(title))
          throw fail("INVALID_TITLE", "请输入 1 至 200 个字符的单行曲名。");
        if (title === current.title) return summary(current);
        const { payload } = (
          await tx.query(
            "SELECT payload FROM qinban_private.revisions WHERE owner_id=$1 AND entry_id=$2 AND revision=$3",
            [owner, eid, current.revision],
          )
        ).rows[0];
        payload.document.title = title;
        const saved = await writeRevision(
          tx,
          owner,
          eid,
          current.revision + 1,
          payload,
          current.source_kind,
        );
        return saved.summary;
      }),
    async revisions(owner, eid, { cursor = 0, limit = 30 } = {}) {
      return ownerTx(owner, async (tx) => {
        await entry(tx, owner, eid, { deleted: true });
        const r = await tx.query(
          "SELECT revision,snapshot_hash,created_at FROM qinban_private.revisions WHERE owner_id=$1 AND entry_id=$2 AND revision>$3 ORDER BY revision LIMIT $4",
          [
            owner,
            eid,
            Number(cursor) || 0,
            Math.min(100, Number(limit) || 30) + 1,
          ],
        );
        const rows = r.rows.slice(0, limit);
        return {
          revisions: rows.map((x) => ({
            revision: x.revision,
            snapshotHash: x.snapshot_hash,
            createdAt: iso(x.created_at),
          })),
          nextCursor:
            r.rows.length > limit ? String(rows.at(-1).revision) : null,
        };
      });
    },
    remove: (owner, eid, expected, key) =>
      mutation(
        owner,
        "remove:" + eid,
        key,
        { expectedRevision: expected },
        async (tx) => {
          const e = await entry(tx, owner, eid);
          if (!Number.isInteger(expected))
            throw fail("REVISION_REQUIRED", "删除需要当前修订号。", 428);
          if (e.revision !== expected)
            throw fail("REVISION_CONFLICT", "曲谱已更新，请刷新后重试。", 409);
          const r = (
            await tx.query(
              "SELECT payload FROM qinban_private.revisions WHERE owner_id=$1 AND entry_id=$2 AND revision=$3",
              [owner, eid, expected],
            )
          ).rows[0];
          const next = await saveTx(tx, owner, eid, {
            ...r.payload,
            expectedRevision: expected,
          });
          await tx.query(
            "UPDATE qinban_private.entries SET deleted_at=$1 WHERE owner_id=$2 AND id=$3",
            [date(), owner, eid],
          );
          return {
            entryId: eid,
            revision: next.summary.revision,
            deletedAt: date(),
            purgeAfter: new Date(now() + 30 * 86400000).toISOString(),
          };
        },
      ),
    restore: (owner, eid, input, key) =>
      mutation(owner, "restore:" + eid, key, input, async (tx) => {
        if (!Number.isInteger(input?.expectedRevision))
          throw fail("REVISION_REQUIRED", "恢复需要当前修订号。", 428);
        const e = await entry(tx, owner, eid, { deleted: true });
        if (e.revision !== input.expectedRevision)
          throw fail("REVISION_CONFLICT", "曲谱已更新，请刷新后重试。", 409);
        const r = (
          await tx.query(
            "SELECT payload FROM qinban_private.revisions WHERE owner_id=$1 AND entry_id=$2 AND revision=$3",
            [owner, eid, input.targetRevision || e.revision],
          )
        ).rows[0];
        if (!r) throw missing();
        await tx.query(
          "UPDATE qinban_private.entries SET deleted_at=NULL WHERE owner_id=$1 AND id=$2",
          [owner, eid],
        );
        return saveTx(tx, owner, eid, {
          ...r.payload,
          expectedRevision: e.revision,
        });
      }),
    stage: (owner, input, key) =>
      mutation(owner, "upload", key, input, async (tx) => {
        if (
          !input ||
          typeof input.name !== "string" ||
          input.name.length > 250 ||
          !/^[a-f0-9]{64}$/.test(input.sha256) ||
          !Number.isInteger(input.bytes) ||
          input.bytes < 1 ||
          !["source", "digital", "backup"].includes(input.purpose)
        )
          throw fail("INVALID_UPLOAD", "上传信息无效。");
        const maximum =
          input.purpose === "backup"
            ? 512 * 1024 * 1024
            : input.mimeType?.startsWith("image/")
              ? 20 * 1024 * 1024
              : 50 * 1024 * 1024;
        if (input.bytes > maximum)
          throw fail("FILE_TOO_LARGE", "文件超过允许大小。", 413);
        await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          owner + ":quota",
        ]);
        const used = Number(
          (
            await tx.query(
              "SELECT COALESCE(SUM(byte_size),0) AS used FROM qinban_private.resources WHERE owner_id=$1 AND state NOT IN ('quarantined','duplicate')",
              [owner],
            )
          ).rows[0].used,
        );
        if (used + input.bytes > quotaBytes)
          throw fail("STORAGE_QUOTA", "账号存储空间不足。", 429);
        const rid = id(),
          uploadId = id(),
          expiresAt = new Date(now() + 86400000).toISOString();
        await tx.query(
          "INSERT INTO qinban_private.resources VALUES($1,$2,NULL,$3,$4,'staging',$5,$6)",
          [
            rid,
            owner,
            input.mimeType,
            input.bytes,
            JSON.stringify({
              name: input.name.replace(/[\u0000-\u001f]/g, ""),
            }),
            date(),
          ],
        );
        await tx.query(
          "INSERT INTO qinban_private.uploads VALUES($1,$2,$3,$4,'staging',$5)",
          [uploadId, owner, rid, JSON.stringify(input), expiresAt],
        );
        return { uploadId, expiresAt, maxBytes: maximum };
      }),
    async receive(owner, uploadId, bytes) {
      requireId(uploadId);
      return ownerTx(owner, async (tx) => {
        const u = (
          await tx.query(
            "SELECT * FROM qinban_private.uploads WHERE owner_id=$1 AND id=$2 FOR UPDATE",
            [owner, uploadId],
          )
        ).rows[0];
        if (
          !u ||
          !["staging", "received", "complete"].includes(u.state) ||
          new Date(u.expires_at).getTime() <= now()
        )
          throw missing();
        if (bytes.length !== u.payload.bytes)
          throw fail("UPLOAD_SIZE", "上传字节数与声明不一致。");
        if (sha(bytes) !== u.payload.sha256)
          throw fail("UPLOAD_HASH", "上传文件完整性检查失败。");
        if (u.state !== "staging") return null;
        await files.write(owner, u.resource_id, bytes);
        await tx.query(
          "UPDATE qinban_private.uploads SET state='received' WHERE owner_id=$1 AND id=$2",
          [owner, uploadId],
        );
        return null;
      });
    },
    complete: (owner, uploadId, input, key) =>
      mutation(owner, "complete:" + uploadId, key, input, async (tx) => {
        const u = (
          await tx.query(
            "SELECT * FROM qinban_private.uploads WHERE owner_id=$1 AND id=$2 FOR UPDATE",
            [owner, requireId(uploadId)],
          )
        ).rows[0];
        if (
          !u ||
          u.state !== "received" ||
          new Date(u.expires_at).getTime() <= now()
        )
          throw missing();
        const bytes = await files.read(owner, u.resource_id);
        if (input.sha256 !== sha(bytes) || input.sha256 !== u.payload.sha256)
          throw fail("UPLOAD_HASH", "上传文件完整性检查失败。");
        const metadata = await validatePrivateFile(bytes, u.payload);
        await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          owner + ":quota",
        ]);
        const same = (
          await tx.query(
            "SELECT * FROM qinban_private.resources WHERE owner_id=$1 AND sha256=$2 AND state='ready' LIMIT 1",
            [owner, input.sha256],
          )
        ).rows[0];
        if (same) {
          await tx.query(
            "UPDATE qinban_private.resources SET state='duplicate',byte_size=0 WHERE owner_id=$1 AND id=$2",
            [owner, u.resource_id],
          );
          await tx.query(
            "UPDATE qinban_private.uploads SET state='complete' WHERE owner_id=$1 AND id=$2",
            [owner, uploadId],
          );
          return resourceView(same);
        }
        if ((metadata.orientation ?? 1) > 1) {
          const rotated = await sharp(bytes, { limitInputPixels: 40000000 })
            .rotate()
            .png()
            .toBuffer({ resolveWithObject: true });
          const used = Number(
            (
              await tx.query(
                "SELECT COALESCE(SUM(byte_size),0) AS used FROM qinban_private.resources WHERE owner_id=$1 AND state NOT IN ('quarantined','duplicate')",
                [owner],
              )
            ).rows[0].used,
          );
          if (used + rotated.data.length > quotaBytes)
            throw fail("STORAGE_QUOTA", "图片方向规范化后超过存储额度。", 429);
          const rid = id();
          await files.write(owner, rid, rotated.data);
          await tx.query(
            "INSERT INTO qinban_private.resources VALUES($1,$2,$3,'image/png',$4,'ready',$5,$6)",
            [
              rid,
              owner,
              sha(rotated.data),
              rotated.data.length,
              JSON.stringify({
                name: "normalized-" + u.payload.name,
                width: rotated.info.width,
                height: rotated.info.height,
                sourceResourceId: u.resource_id,
                exifOrientation: metadata.orientation,
              }),
              date(),
            ],
          );
          metadata.recognitionResourceId = rid;
        }
        await tx.query(
          "UPDATE qinban_private.resources SET sha256=$1,state='ready',metadata=$2 WHERE owner_id=$3 AND id=$4",
          [sha(bytes), JSON.stringify(metadata), owner, u.resource_id],
        );
        await tx.query(
          "UPDATE qinban_private.uploads SET state='complete' WHERE owner_id=$1 AND id=$2",
          [owner, uploadId],
        );
        return resourceView(await resource(tx, owner, u.resource_id));
      }),
    sourceGroup: (owner, input, key, { trustedImport = false } = {}) =>
      mutation(owner, "source-group", key, input, async (tx) => {
        if (
          !["pdf", "images", "digital"].includes(input.kind) ||
          !Array.isArray(input.pages) ||
          !input.pages.length ||
          input.pages.length > 6
        )
          throw fail("INVALID_SOURCE_GROUP", "来源类型或页数无效。");
        const refs = new Set(),
          pages = [];
        for (const [pIndex, p] of input.pages.entries()) {
          if (
            p.ordinal !== pIndex + 1 ||
            !["full_page", "excerpt", "unknown"].includes(p.scope)
          )
            throw fail("PAGE_ORDER", "页序必须从 1 开始连续，且明确谱面范围。");
          const r = await resource(tx, owner, p.originalResourceId);
          if (input.kind === "images" && !r.mime_type.startsWith("image/"))
            throw fail("INVALID_SOURCE_GROUP", "图片组必须使用真实图片。");
          if (
            input.kind === "pdf" &&
            (r.mime_type !== "application/pdf" ||
              input.pages.length !== r.metadata.pages ||
              input.pages.some((page) => page.originalResourceId !== r.id))
          )
            throw fail(
              "INVALID_SOURCE_GROUP",
              "PDF组必须按原文件的实际页数完整保存。",
            );
          let recognitionResourceId =
            p.recognitionResourceId || r.metadata.recognitionResourceId;
          if (recognitionResourceId) {
            const derived = await resource(tx, owner, recognitionResourceId);
            if (
              !trustedImport &&
              derived.id !== r.id &&
              derived.metadata.sourceResourceId !== r.id
            )
              throw fail("INVALID_DERIVATION", "识别图与原图的来源关系无效。");
          }
          const rotation = p.rotation || 0;
          if (![0, 90, 180, 270].includes(rotation))
            throw fail("INVALID_ROTATION", "图片方向无效。");
          if (rotation && !(trustedImport && recognitionResourceId)) {
            if (!r.mime_type.startsWith("image/"))
              throw fail("INVALID_ROTATION", "仅支持图片方向调整。");
            await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
              owner + ":quota",
            ]);
            const base = await files.read(owner, recognitionResourceId || r.id),
              rotated = await sharp(base, { limitInputPixels: 40000000 })
                .rotate(rotation)
                .png()
                .toBuffer({ resolveWithObject: true }),
              rid = id();
            const used = Number(
              (
                await tx.query(
                  "SELECT COALESCE(SUM(byte_size),0) AS used FROM qinban_private.resources WHERE owner_id=$1 AND state NOT IN ('quarantined','duplicate')",
                  [owner],
                )
              ).rows[0].used,
            );
            if (used + rotated.data.length > quotaBytes)
              throw fail("STORAGE_QUOTA", "图片方向调整后超过存储额度。", 429);
            await files.write(owner, rid, rotated.data);
            await tx.query(
              "INSERT INTO qinban_private.resources VALUES($1,$2,$3,'image/png',$4,'ready',$5,$6)",
              [
                rid,
                owner,
                sha(rotated.data),
                rotated.data.length,
                JSON.stringify({
                  name: "rotated-source.png",
                  width: rotated.info.width,
                  height: rotated.info.height,
                  sourceResourceId: r.id,
                  manualRotation: rotation,
                }),
                date(),
              ],
            );
            recognitionResourceId = rid;
          }
          refs.add(r.id);
          if (recognitionResourceId) refs.add(recognitionResourceId);
          if (
            p.firstCompleteSystem &&
            (!Number.isInteger(p.firstCompleteSystem) ||
              !Number.isInteger(p.lastCompleteSystem) ||
              p.lastCompleteSystem < p.firstCompleteSystem)
          )
            throw fail("INVALID_SCOPE", "完整谱行范围无效。");
          pages.push({
            ordinal: p.ordinal,
            originalResourceId: r.id,
            scope: p.scope,
            rotation,
            ...(recognitionResourceId ? { recognitionResourceId } : {}),
            ...(p.firstCompleteSystem
              ? {
                  firstCompleteSystem: p.firstCompleteSystem,
                  lastCompleteSystem: p.lastCompleteSystem,
                }
              : {}),
          });
        }
        const gid = id(),
          manifestHash = digest({ kind: input.kind, pages });
        await tx.query(
          "INSERT INTO qinban_private.source_groups(id,owner_id,kind,pages,manifest_hash,created_at) VALUES($1,$2,$3,$4,$5,$6)",
          [gid, owner, input.kind, JSON.stringify(pages), manifestHash, date()],
        );
        for (const rid of refs)
          await tx.query(
            "INSERT INTO qinban_private.group_resources VALUES($1,$2,$3)",
            [owner, gid, rid],
          );
        return { sourceGroupId: gid, kind: input.kind, pages, manifestHash };
      }),
    async uploadLimit(owner, uploadId) {
      return ownerTx(owner, async (tx) => {
        if (!uuid(uploadId)) throw missing();
        const u = (
          await tx.query(
            "SELECT * FROM qinban_private.uploads WHERE owner_id=$1 AND id=$2",
            [owner, uploadId],
          )
        ).rows[0];
        if (!u || new Date(u.expires_at).getTime() <= now()) throw missing();
        return Number(u.payload.bytes);
      });
    },
    async groups(owner) {
      return ownerTx(owner, async (tx) => ({
        groups: (
          await tx.query(
            "SELECT * FROM qinban_private.source_groups WHERE owner_id=$1 AND pinned=true ORDER BY created_at DESC LIMIT 100",
            [owner],
          )
        ).rows.map((g) => ({
          sourceGroupId: g.id,
          kind: g.kind,
          pages: g.pages,
          createdAt: iso(g.created_at),
        })),
      }));
    },
    removeGroup: (owner, gid, key) =>
      mutation(owner, "remove-group:" + gid, key, {}, async (tx) => {
        requireId(gid);
        const used = await tx.query(
          "SELECT 1 FROM qinban_private.revision_sources WHERE owner_id=$1 AND group_id=$2 UNION ALL SELECT 1 FROM qinban_private.recognition_jobs WHERE owner_id=$1 AND source_group_id=$2 LIMIT 1",
          [owner, gid],
        );
        if (used.rows.length)
          throw fail("SOURCE_IN_USE", "原图已关联曲谱历史，请保留。", 409);
        const r = await tx.query(
          "DELETE FROM qinban_private.source_groups WHERE owner_id=$1 AND id=$2 RETURNING id",
          [owner, gid],
        );
        if (!r.rows.length) throw missing();
        return { sourceGroupId: gid, removed: true };
      }),
    async readResource(owner, rid) {
      return ownerTx(owner, async (tx) => {
        const r = await resource(tx, owner, rid);
        if (
          r.metadata.expiresAt &&
          new Date(r.metadata.expiresAt).getTime() <= now()
        )
          throw missing();
        const bytes = await files.read(owner, r.id);
        if (sha(bytes) !== r.sha256)
          throw fail("RESOURCE_CORRUPTED", "私有文件完整性检查失败。", 503);
        return {
          info: resourceView(r),
          bytes,
          backup: r.metadata.backup === true,
        };
      });
    },
    async readGroup(owner, gid) {
      return ownerTx(owner, async (tx) => {
        const r = (
          await tx.query(
            "SELECT * FROM qinban_private.source_groups WHERE owner_id=$1 AND id=$2",
            [owner, requireId(gid)],
          )
        ).rows[0];
        if (!r) throw missing();
        return {
          sourceGroupId: r.id,
          kind: r.kind,
          pages: r.pages,
          manifestHash: r.manifest_hash,
        };
      });
    },
    async portableRecord(owner, eid, revision) {
      return ownerTx(owner, async (tx) => {
        const e = await entry(tx, owner, eid);
        const r = (
          await tx.query(
            "SELECT payload FROM qinban_private.revisions WHERE owner_id=$1 AND entry_id=$2 AND revision=$3",
            [owner, eid, revision || e.revision],
          )
        ).rows[0];
        if (!r) throw missing();
        const bits = await hydrate(tx, owner, r.payload);
        return normalizeLibraryRecord(
          {
            document: r.payload.document,
            sourceNotation: r.payload.sourceNotation,
            assets: bits.assets,
            originalFile: bits.originalFile,
            reviewStatus: r.payload.reviewStatus,
            warnings: r.payload.warnings,
          },
          undefined,
          date(),
        );
      });
    },
  };
  return { ...api, mutation, saveTx, resource, hydrate };
}
