import { assetURL } from "../lib/asset-url.mjs";
import {
  EXERCISE_ID,
  isPublicScoreId,
  PUBLIC_SCORE_IDS,
} from "../lib/discovery-catalog.mjs";
import { starterScore } from "../lib/starter-score.mjs";
import { validateScore } from "../lib/score.mjs";

export function shortTitle(title) {
  const [name, part] = String(title || "").split(/\s*·\s*/);
  return part?.includes("乐章") ? `${name} · ${part}` : name;
}

export function shortComposer(name) {
  return (
    String(name || "").match(/[\u3400-\u9fff]+$/u)?.[0] ||
    name ||
    "作曲者未标注"
  );
}

const tags = new Map([
  ["intermediate-beethoven-woo59", "致愛麗絲 爱丽丝 elise fur 贝多芬"],
  ["intermediate-beethoven-op13-m2", "悲怆 悲愴 贝多芬"],
]);
const normalize = (text) =>
  String(text)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\p{P}\p{Z}\s]+/gu, "");

export function catalogueItems(data) {
  if (data?.version !== 1 || !Array.isArray(data.scores))
    throw Error("曲目目录格式有误，请重新加载。");
  const entries = new Map(
    data.scores.filter((r) => r && isPublicScoreId(r.id)).map((r) => [r.id, r]),
  );
  entries.set(EXERCISE_ID, starterScore);
  return PUBLIC_SCORE_IDS.flatMap((id, index) => {
    const r = entries.get(id);
    if (
      !r ||
      (id !== EXERCISE_ID &&
        (r.file !== `scores/${id}.json` || r.reviewRequired || !r.license))
    )
      return [];
    if (
      typeof r.title !== "string" ||
      !r.title.trim() ||
      !Number.isFinite(r.tempo) ||
      r.tempo <= 0 ||
      !Array.isArray(r.timeSignature) ||
      r.timeSignature.length !== 2 ||
      !r.timeSignature.every((n) => Number.isInteger(n) && n > 0)
    )
      return [];
    const level =
      r.instrument === "guitar"
        ? "吉他"
        : id.startsWith("intermediate-")
          ? "进阶"
          : "入门";
    return [
      {
        id,
        title: shortTitle(r.title),
        fullTitle: r.title,
        composer: shortComposer(r.composer),
        tempo: r.tempo,
        meter: r.timeSignature.join("/"),
        level,
        art: index % 9,
        search: normalize(
          [r.title, r.composer, tags.get(id) || "", level].join(" "),
        ),
      },
    ];
  });
}

export function matchingScores(items, query, category, favourites) {
  const words = query.trim().split(/\s+/).map(normalize);
  return items.filter(
    (item) =>
      (category === "推荐" ||
        category === item.level ||
        (category === "收藏" && favourites.has(item.id))) &&
      words.every((word) => item.search.includes(word)),
  );
}

async function readJSON(path, signal) {
  const response = await fetch(assetURL(path), {
    signal,
    credentials: "same-origin",
  });
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? "这份乐谱暂时不可用，请选择其他曲目。"
        : "乐谱加载失败，请检查网络后重试。",
    );
  return response.json();
}
export async function loadCatalogue(signal = AbortSignal.timeout(15000)) {
  const items = catalogueItems(
    await readJSON("/cloud-library/index.json", signal),
  );
  if (items.length <= 1) throw Error("曲目目录暂时不可用，请稍后重试。");
  return items;
}
export async function loadPublicScore(id, signal = AbortSignal.timeout(20000)) {
  if (!isPublicScoreId(id)) throw Error("没有找到这份公开乐谱，请返回选谱。");
  if (id === EXERCISE_ID) return starterScore;
  const raw = await readJSON(`/cloud-library/scores/${id}.json`, signal);
  if (
    raw?.score?.id !== id ||
    (raw.document && raw.document.id !== id) ||
    raw.score.source?.reviewRequired ||
    raw.document?.source?.reviewRequired
  )
    throw Error("乐谱内容与所选曲目不符，请重新加载。");
  return validateScore(raw.document || raw.score);
}

const key = "qinban-public-hearts-v1";
export function readFavourites() {
  try {
    const ids = JSON.parse(localStorage.getItem(key));
    return new Set(Array.isArray(ids) ? ids.filter(isPublicScoreId) : []);
  } catch {
    return new Set();
  }
}
export function toggleFavourite(id) {
  if (!isPublicScoreId(id)) throw Error("仅支持收藏公开乐谱。");
  const next = readFavourites();
  if (next.has(id)) next.delete(id);
  else next.add(id);
  try {
    localStorage.setItem(key, JSON.stringify([...next]));
  } catch {
    throw Error("未能保存收藏，请允许此设备使用本地存储。");
  }
  return next;
}
export function lastPublicScore() {
  try {
    const id = localStorage.getItem("qinban-last-public-score");
    return isPublicScoreId(id) ? id : null;
  } catch {
    return null;
  }
}
export function recordPublicScore(id) {
  if (!isPublicScoreId(id)) return;
  try {
    localStorage.setItem("qinban-last-public-score", id);
  } catch {}
}
