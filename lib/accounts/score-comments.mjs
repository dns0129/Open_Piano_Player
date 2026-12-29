// @ts-check
import { isPublicScoreId } from "../discovery-catalog.mjs";
import {
  canonical,
  digest,
  fail,
  id,
  iso,
  missing,
  sha,
  uuid,
} from "./common.mjs";

const invalid = () => fail("INVALID_COMMENT", "请检查评论内容或操作选项。");
const forbidden = () =>
  fail("OPERATOR_REQUIRED", "此功能仅向运营账号开放。", 403);
const tooMany = () =>
  fail("COMMENT_RATE_LIMIT", "操作太频繁，请稍后再试。", 429);

function score(value) {
  if (typeof value !== "string" || uuid(value) || !isPublicScoreId(value))
    throw missing();
  return value;
}

function textOf(value) {
  if (typeof value !== "string" || value.length > 2000) throw invalid();
  canonical(value);
  const text = value.trim().normalize("NFC");
  if (!text || Array.from(text).length > 500)
    throw fail("COMMENT_LENGTH", "请输入 1 至 500 个字。");
  const normalized = text.normalize("NFKC").toLowerCase();
  const compact = normalized.replace(/[\s\p{P}\p{S}]/gu, "");
  if (
    /[\p{Cc}\p{Cf}<>]/u.test(normalized.replace(/\n/g, "")) ||
    /@|https?:|www\.|[a-z0-9-]+\.(?:com|cn|net|org|io|app|me)\b|[a-f0-9]{8}(?:-?[a-f0-9]{4}){3}-?[a-f0-9]{12}/i.test(
      normalized,
    ) ||
    /\d{7,}/.test(compact) ||
    /(?:微信|加群|博彩|赌博|色情|约炮|代练|刷单|傻逼|去死|操你|fuck|viagra|telegram|whatsapp|wechat|加qq|qq号)/u.test(
      compact,
    ) ||
    /(.)(?:\1){11}/u.test(normalized)
  )
    throw fail(
      "COMMENT_FILTERED",
      "请移除联系方式、链接、辱骂或重复内容后再提交。",
    );
  return text;
}

function author(row) {
  return {
    authorId: row.author_id,
    authorName: "琴友 " + row.author_id.slice(0, 8).toUpperCase(),
  };
}

function view(row, owner) {
  return {
    id: row.id,
    scoreId: row.score_id,
    ...author(row),
    text: row.body,
    createdAt: iso(row.created_at),
    status: row.status,
    mine: row.user_id === owner,
    reported: row.reported === true,
  };
}

function page(params, authorsOnly = false) {
  const raw = params.get("limit") ?? "20";
  const cursor = params.get("cursor");
  if (!/^[1-9]\d?$/.test(raw) || Number(raw) > 50)
    throw fail("INVALID_LIMIT", "每页可读取 1 至 50 条。");
  let time = null,
    last = null;
  if (cursor !== null) {
    [time, last] = authorsOnly ? [null, cursor] : cursor.split("_");
    if (
      !uuid(last) ||
      (!authorsOnly &&
        (!/^\d{4}-/.test(time) ||
          !Number.isFinite(Date.parse(time)) ||
          iso(time) !== time ||
          cursor !== time + "_" + last))
    )
      throw fail("INVALID_CURSOR", "分页标识无效，请重新加载。");
  }
  const limit = Number(raw);
  return {
    time,
    last,
    limit,
    result(rows, format) {
      const items = rows.slice(0, limit);
      const tail = items.at(-1);
      return {
        items: items.map(format),
        nextCursor:
          rows.length <= limit
            ? null
            : authorsOnly
              ? tail.author_id
              : iso(tail.created_at) + "_" + tail.id,
      };
    },
  };
}

const comments = `SELECT c.*,a.user_id,a.muted,
  EXISTS (SELECT 1 FROM qinban_identity.score_comment_reports r
          WHERE r.comment_id=c.id AND r.user_id=$1) AS reported
  FROM qinban_identity.score_comments c
  JOIN qinban_identity.score_comment_authors a ON a.author_id=c.author_id
  JOIN qinban_identity.users u ON u.id=a.user_id AND u.state='active'`;

// Include membership as well as counts: a deleted reporter can be replaced
// by another reporter with the same reason. Only digests leave the database.
async function reportSnapshots(tx, commentIds) {
  if (!commentIds.length) return new Map();
  const { rows } = await tx.query(
    `SELECT comment_id,reason,count(*)::int AS count,
       encode(sha256(convert_to(string_agg(user_id::text,',' ORDER BY user_id),'UTF8')),'hex') AS members
     FROM qinban_identity.score_comment_reports
     WHERE comment_id=ANY($1::uuid[]) AND NOT resolved
     GROUP BY comment_id,reason ORDER BY reason`,
    [commentIds],
  );
  return new Map(
    commentIds.map((commentId) => {
      const groups = rows.filter((row) => row.comment_id === commentId);
      return [
        commentId,
        {
          reports: groups.map(({ reason, count }) => ({ reason, count })),
          reportVersion: digest({ commentId, groups }),
        },
      ];
    }),
  );
}

export function createScoreComments({ db, identity, now = () => Date.now() }) {
  async function operator(tx, session, write) {
    const user = await identity.currentSession(tx, session, {
      requireRecent: write,
    });
    if (!user.is_operator) throw forbidden();
  }

  // The session check locks the account before any receipt, comment or author
  // changes. Concurrent retries and account deletion therefore serialize.
  async function write(
    session,
    key,
    operation,
    input,
    apply,
    moderation = false,
  ) {
    if (typeof key !== "string" || key.length < 16 || key.length > 128)
      throw fail("IDEMPOTENCY_REQUIRED", "操作需要唯一标识，请重试。", 428);
    const owner = session.userId;
    const keyHash = sha(key);
    const requestHash = digest({ operation, input });
    return db.identity(async (tx) => {
      if (moderation) await operator(tx, session, true);
      else await identity.currentSession(tx, session);
      const prior = (
        await tx.query(
          "SELECT request_hash,result_id FROM qinban_identity.score_comment_receipts WHERE user_id=$1 AND key_hash=$2",
          [owner, keyHash],
        )
      ).rows[0];
      if (prior && prior.request_hash !== requestHash)
        throw fail("IDEMPOTENCY_CONFLICT", "操作标识已使用，请重新提交。", 409);
      const at = new Date(now()).toISOString();
      let result = prior?.result_id;
      if (!prior) {
        if (operation === "publish" || operation === "report") {
          const counts = (
            await tx.query(
              `SELECT count(*) AS total,
              count(*) FILTER (WHERE created_at>=$3::timestamptz-interval '1 minute') AS recent,
              bool_or(request_hash=$4) AS duplicate
             FROM qinban_identity.score_comment_receipts
             WHERE user_id=$1 AND operation=$2 AND created_at>=$3::timestamptz-interval '1 day'`,
              [owner, operation, at, requestHash],
            )
          ).rows[0];
          if (
            Number(counts.total) >= (operation === "publish" ? 10 : 30) ||
            Number(counts.recent) >= 3
          )
            throw tooMany();
          if (operation === "publish" && counts.duplicate)
            throw fail("COMMENT_DUPLICATE", "今天已提交过相同评论。", 409);
        }
        result = await apply(tx, owner, at);
        await tx.query(
          "INSERT INTO qinban_identity.score_comment_receipts VALUES($1,$2,$3,$4,$5,$6)",
          [owner, keyHash, operation, requestHash, result ?? null, at],
        );
      }
      if (operation === "publish") {
        const row = (
          await tx.query(comments + " WHERE a.user_id=$1 AND c.id=$2", [
            owner,
            result,
          ])
        ).rows[0];
        if (!row) throw missing();
        return view(row, owner);
      }
    });
  }

  return {
    async list(session, params) {
      const scoreId = score(params.get("scoreId"));
      const p = page(params);
      const owner = session?.userId ?? null;
      return db.identity(async (tx) => {
        if (session) await identity.currentSession(tx, session);
        const rows = (
          await tx.query(
            comments +
              ` WHERE c.score_id=$2 AND (a.user_id=$1 OR (c.status='approved' AND NOT a.muted))
          AND NOT EXISTS (SELECT 1 FROM qinban_identity.score_comment_blocks b
                          WHERE b.user_id=$1 AND b.author_id=a.author_id)
          AND ($3::timestamptz IS NULL OR (c.created_at,c.id)<($3,$4::uuid))
          ORDER BY c.created_at DESC,c.id DESC LIMIT $5`,
            [owner, scoreId, p.time, p.last, p.limit + 1],
          )
        ).rows;
        const muted =
          owner &&
          (
            await tx.query(
              "SELECT muted FROM qinban_identity.score_comment_authors WHERE user_id=$1",
              [owner],
            )
          ).rows[0]?.muted;
        return {
          ...p.result(rows, (row) => view(row, owner)),
          muted: muted === true,
        };
      });
    },
    publish(session, key, input) {
      const scoreId = score(input?.scoreId);
      const text = textOf(input?.text);
      return write(
        session,
        key,
        "publish",
        { scoreId, text },
        async (tx, owner, at) => {
          const profile = (
            await tx.query(
              `INSERT INTO qinban_identity.score_comment_authors(user_id,author_id) VALUES($1,$2)
           ON CONFLICT(user_id) DO UPDATE SET user_id=EXCLUDED.user_id RETURNING author_id,muted`,
              [owner, id()],
            )
          ).rows[0];
          if (profile.muted)
            throw fail("COMMENT_MUTED", "你的评论权限已暂停。", 403);
          const commentId = id();
          await tx.query(
            "INSERT INTO qinban_identity.score_comments(id,author_id,score_id,body,created_at) VALUES($1,$2,$3,$4,$5)",
            [commentId, profile.author_id, scoreId, text, at],
          );
          return commentId;
        },
      );
    },
    remove(session, key, commentId) {
      if (!uuid(commentId)) throw missing();
      return write(session, key, "remove", commentId, async (tx, owner) => {
        const result = await tx.query(
          `DELETE FROM qinban_identity.score_comments c USING qinban_identity.score_comment_authors a
           WHERE c.author_id=a.author_id AND a.user_id=$1 AND c.id=$2 RETURNING c.id`,
          [owner, commentId],
        );
        if (!result.rows.length) throw missing();
      });
    },
    report(session, key, commentId, input) {
      if (!uuid(commentId)) throw missing();
      const reason = input?.reason;
      if (!["spam", "abuse", "privacy", "other"].includes(reason))
        throw invalid();
      return write(
        session,
        key,
        "report",
        { commentId, reason },
        async (tx, owner) => {
          const row = (
            await tx.query(
              comments +
                ` WHERE c.id=$2 AND c.status='approved' AND NOT a.muted AND a.user_id<>$1
          AND NOT EXISTS (SELECT 1 FROM qinban_identity.score_comment_blocks b
                          WHERE b.user_id=$1 AND b.author_id=a.author_id)
          FOR UPDATE OF c`,
              [owner, commentId],
            )
          ).rows[0];
          if (!row) throw missing();
          score(row.score_id);
          await tx.query(
            "INSERT INTO qinban_identity.score_comment_reports(comment_id,user_id,reason) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
            [commentId, owner, reason],
          );
        },
      );
    },
    blocks(session) {
      return db.identity(async (tx) => {
        await identity.currentSession(tx, session);
        const rows = (
          await tx.query(
            "SELECT author_id FROM qinban_identity.score_comment_blocks WHERE user_id=$1 ORDER BY author_id",
            [session.userId],
          )
        ).rows;
        return { items: rows.map(author) };
      });
    },
    block(session, key, authorId, blocked) {
      if (!uuid(authorId)) throw missing();
      return write(
        session,
        key,
        blocked ? "block" : "unblock",
        authorId,
        async (tx, owner) => {
          if (!blocked) {
            await tx.query(
              "DELETE FROM qinban_identity.score_comment_blocks WHERE user_id=$1 AND author_id=$2",
              [owner, authorId],
            );
            return;
          }
          const result = await tx.query(
            `INSERT INTO qinban_identity.score_comment_blocks(user_id,author_id)
           SELECT $1,a.author_id FROM qinban_identity.score_comment_authors a
           JOIN qinban_identity.users u ON u.id=a.user_id AND u.state='active'
           WHERE a.author_id=$2 AND a.user_id<>$1 AND NOT a.muted
           AND EXISTS (SELECT 1 FROM qinban_identity.score_comments c WHERE c.author_id=a.author_id AND c.status='approved')
           ON CONFLICT DO NOTHING RETURNING author_id`,
            [owner, authorId],
          );
          if (!result.rows.length) {
            const existing = await tx.query(
              "SELECT 1 FROM qinban_identity.score_comment_blocks WHERE user_id=$1 AND author_id=$2",
              [owner, authorId],
            );
            if (!existing.rows.length) throw missing();
          }
        },
      );
    },
    queue(session, params) {
      const status = params.get("status") ?? "pending";
      if (
        !["pending", "approved", "rejected", "reported", "muted"].includes(
          status,
        )
      )
        throw invalid();
      const p = page(params, status === "muted");
      return db.identity(async (tx) => {
        await operator(tx, session, false);
        if (status === "muted") {
          const rows = (
            await tx.query(
              `SELECT a.author_id FROM qinban_identity.score_comment_authors a
             JOIN qinban_identity.users u ON u.id=a.user_id AND u.state='active'
             WHERE a.muted AND ($1::uuid IS NULL OR a.author_id>$1)
             ORDER BY a.author_id LIMIT $2`,
              [p.last, p.limit + 1],
            )
          ).rows;
          return p.result(rows, (row) => ({ ...author(row), muted: true }));
        }
        const rows = (
          await tx.query(
            comments +
              ` WHERE (c.status=$2 OR ($2='reported' AND EXISTS (
            SELECT 1 FROM qinban_identity.score_comment_reports r WHERE r.comment_id=c.id AND NOT r.resolved)))
            AND ($3::timestamptz IS NULL OR (c.created_at,c.id)<($3,$4::uuid))
            ORDER BY c.created_at DESC,c.id DESC LIMIT $5`,
            [session.userId, status, p.time, p.last, p.limit + 1],
          )
        ).rows;
        const snapshots = await reportSnapshots(
          tx,
          rows.map((row) => row.id),
        );
        return p.result(rows, (row) => ({
          ...view(row, session.userId),
          ...snapshots.get(row.id),
          muted: row.muted,
        }));
      });
    },
    review(session, key, commentId, input) {
      const action = input?.action;
      if (!uuid(commentId)) throw missing();
      if (!["approve", "reject", "dismiss"].includes(action)) throw invalid();
      const version =
        typeof input?.reportVersion === "string" &&
        /^[a-f0-9]{64}$/.test(input.reportVersion)
          ? input.reportVersion
          : null;
      return write(
        session,
        key,
        action,
        action === "dismiss" ? { commentId, version } : commentId,
        async (tx, owner) => {
          const row = (
            await tx.query(
              comments + " WHERE c.id=$2 AND a.user_id<>$1 FOR UPDATE OF c",
              [owner, commentId],
            )
          ).rows[0];
          if (!row) throw missing();
          // Report submission also locks this comment. Compare after taking
          // the lock and before resolving anything in the same transaction.
          if (action === "dismiss") {
            const current = (await reportSnapshots(tx, [row.id])).get(row.id);
            if (!current.reports.length || current.reportVersion !== version)
              throw fail(
                "REPORTS_CHANGED",
                "举报信息已更新，请刷新后重新处理。",
                409,
              );
          }
          if (action === "approve") score(row.score_id);
          if (action !== "dismiss")
            await tx.query(
              "UPDATE qinban_identity.score_comments SET status=$2 WHERE id=$1",
              [commentId, action === "approve" ? "approved" : "rejected"],
            );
          // A stale approval must not dismiss a report submitted since the
          // operator last loaded the queue.
          if (action !== "approve")
            await tx.query(
              "UPDATE qinban_identity.score_comment_reports SET resolved=true WHERE comment_id=$1 AND NOT resolved",
              [commentId],
            );
        },
        true,
      );
    },
    mute(session, key, authorId, input) {
      if (!uuid(authorId)) throw missing();
      const muted = input?.muted;
      if (typeof muted !== "boolean") throw invalid();
      return write(
        session,
        key,
        muted ? "mute" : "unmute",
        authorId,
        async (tx, owner) => {
          const result = await tx.query(
            `UPDATE qinban_identity.score_comment_authors SET muted=$3
           WHERE author_id=$2 AND user_id<>$1 RETURNING author_id`,
            [owner, authorId, muted],
          );
          if (!result.rows.length) throw missing();
        },
        true,
      );
    },
  };
}
