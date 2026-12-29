import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PUBLIC_SCORE_IDS, EXERCISE_ID } from "../lib/discovery-catalog.mjs";
import { storeEditions, checkStoreBundle } from "../scripts/store-assets.mjs";

const read = async (file) =>
  JSON.parse(await readFile("public/cloud-library/" + file, "utf8"));
test("store builds only package the selected digital editions, even if the working catalogue grows", async () => {
  const index = await read("index.json");
  index.scores.push({ id: "private-draft", file: "scores/private-draft.json" });
  const items = storeEditions(index);
  assert.deepEqual(
    items.map((item) => item.id),
    PUBLIC_SCORE_IDS.filter((id) => id !== EXERCISE_ID),
  );
  for (const item of items) checkStoreBundle(item, await read(item.file));
  const [first, ...rest] = items;
  for (const scores of [
    rest,
    [first, first, ...rest],
    ...[
      { file: "../draft.json" },
      { hasOriginal: true },
      { reviewRequired: true },
      { license: "Public Domain pending" },
      { license: "" },
    ].map((change) => [{ ...first, ...change }, ...rest]),
  ])
    assert.throws(() => storeEditions({ version: 1, scores }), /请复核/);
});
test("a matching catalogue entry cannot unlock scans, unreviewed transcriptions or a different edition", async () => {
  const [item] = storeEditions(await read("index.json"));
  const raw = await read(item.file);
  for (const change of [
    { version: 2 },
    { assets: [{ id: "scan" }] },
    { assets: {} },
    { sourceNotation: {} },
  ])
    assert.throws(
      () => checkStoreBundle(item, { ...raw, ...change }),
      /不一致/,
    );
  for (const key of ["document", "score"]) {
    const entry = raw[key];
    for (const change of [
      { id: "other" },
      { source: null },
      ...[
        { kind: "full-score-ai-draft" },
        { license: "none" },
        { reviewRequired: true },
      ].map((patch) => ({ source: { ...entry.source, ...patch } })),
    ])
      assert.throws(
        () =>
          checkStoreBundle(item, { ...raw, [key]: { ...entry, ...change } }),
        /不一致/,
      );
  }
});
