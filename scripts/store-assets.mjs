import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { EXERCISE_ID, PUBLIC_SCORE_IDS } from "../lib/discovery-catalog.mjs";

export function storeEditions(index) {
  if (index?.version !== 1 || !Array.isArray(index.scores))
    throw Error("公开曲谱目录格式有误。");
  return PUBLIC_SCORE_IDS.filter((id) => id !== EXERCISE_ID).map((id) => {
    const matches = index.scores.filter((entry) => entry?.id === id);
    const item = matches[0];
    if (
      matches.length !== 1 ||
      item.file !== `scores/${id}.json` ||
      item.reviewRequired ||
      item.hasOriginal ||
      typeof item.license !== "string" ||
      !/^(Public Domain(?: · |$)|琴伴原创，CC0-1\.0(?:；|$))/u.test(
        item.license,
      )
    ) {
      throw new Error(`请复核公开曲谱及许可：${id}`);
    }
    return item;
  });
}

export function checkStoreBundle(item, bundle) {
  const kind = item.license.startsWith("Public Domain")
    ? "mutopia-midi"
    : "original-guitar-study";
  if (
    bundle?.version !== 1 ||
    !Array.isArray(bundle.assets) ||
    bundle.assets.length ||
    bundle.sourceNotation ||
    [bundle.score, bundle.document].some(
      (entry) =>
        entry?.id !== item.id ||
        entry.source?.license !== item.license ||
        entry.source.kind !== kind ||
        entry.source.reviewRequired,
    )
  )
    throw Error(`曲谱与公开目录不一致：${item.id}`);
}

// The development public/ folder includes experiments, scans and superseded
// editions. Only copy app assets and explicitly selected editions to the store.
export async function copyStoreAssets(outDir, source = resolve("public")) {
  const dir = join(outDir, "cloud-library");
  const scores = storeEditions(
    JSON.parse(
      await readFile(join(source, "cloud-library/index.json"), "utf8"),
    ),
  );
  await mkdir(join(dir, "scores"), { recursive: true });
  await Promise.all([
    ...[
      "images",
      "audio",
      "models",
      "pdfjs",
      "favicon.svg",
      "commercial-sw.js",
      "commercial.webmanifest",
      "apple-touch-icon.png",
      "icon-192.png",
      "icon-512.png",
    ].map((file) =>
      cp(join(source, file), join(outDir, file), { recursive: true }),
    ),
    ...scores.map(async (item) => {
      const file = join(source, "cloud-library", item.file);
      const raw = await readFile(file, "utf8");
      checkStoreBundle(item, JSON.parse(raw));
      await writeFile(join(dir, item.file), raw);
    }),
  ]);
  await writeFile(
    join(dir, "index.json"),
    JSON.stringify({ version: 1, scores }),
  );
}
