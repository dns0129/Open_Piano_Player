import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createScorePreview } from "../src/score-preview.js";
import { PUBLIC_SCORE_IDS, EXERCISE_ID } from "../lib/discovery-catalog.mjs";
import { catalogueItems, matchingScores } from "../src/public-scores.js";
import {
  createScoreShelf,
  practiceLink,
  sameTitleLabels,
} from "../src/score-shelf.js";
import { deviceScoreCards } from "../src/device-library.js";

const [first, second] = PUBLIC_SCORE_IDS;

test("same-title takes retain their names, distinct open/listen labels and unambiguous update times", () => {
  const rows = ["练习", "练习 ", "练习", "练习", "单独一首"].map(
    (title, i) => ({
      id: "recording-" + i,
      title,
      updatedAt: [
        new Date(2025, 2, 3, 7, 4, 2),
        new Date(2025, 2, 3, 7, 4, 2),
        new Date(2025, 2, 3, 7, 4, 4),
        undefined,
        undefined,
      ][i],
    }),
  );
  const labels = sameTitleLabels(rows);
  assert.equal(labels.size, 4);
  assert.equal(new Set(labels.values()).size, 4);
  assert.match(labels.get(rows[0]), /07:04:02 · 同名 1\/4/);
  assert.match(labels.get(rows[2]), /07:04:04$/);
  assert.equal(labels.get(rows[3]), "同名 4/4");
  const html = deviceScoreCards(
    rows.map(({ id, title }) => ({ id, title })),
    { records: rows },
  );
  assert.match(html, /aria-label="试听练习，[^"]+07:04:02 · 同名 1\/4"/);
  assert.match(html, /aria-label="打开练习 练习，[^"]+07:04:04"/);
  assert.match(html, /aria-label="删除本地乐谱 练习，同名 4\/4"/);
  assert.match(html, /aria-label="试听单独一首"/);
  const names = [];
  const hosted = createScoreShelf().items(rows, practiceLink, {
    preview: (row, name) => names.push(name),
  });
  assert.equal(new Set(names).size, 5);
  assert.equal(names[1], "练习，" + labels.get(rows[1]));
  assert.match(hosted, /aria-label="改名 练习，[^"]+07:04:02 · 同名 2\/4"/);
  assert.match(hosted, /aria-label="打开练习 练习，同名 4\/4"/);
  assert.match(hosted, /data-title="练习 "/);
  assert.equal(
    sameTitleLabels([{ ...rows[0], title: "另一份" }, rows[1]]).size,
    0,
  );
  assert.equal(rows[1].title, "练习 ");
});

test("discovery validates each row independently and supports the Chinese and original titles", async () => {
  const data = JSON.parse(
    await readFile("public/cloud-library/index.json", "utf8"),
  );
  const rows = catalogueItems(data);
  assert.deepEqual(
    rows.map((x) => x.id),
    PUBLIC_SCORE_IDS,
  );
  const ids = (...args) => matchingScores(rows, ...args).map((r) => r.id);
  assert.equal(ids("爱丽丝 贝多芬", "推荐")[0], first);
  assert.deepEqual(ids("FÜR ELISE", "推荐"), [first]);
  assert.ok(ids("", "入门").includes(EXERCISE_ID));
  assert.deepEqual(ids("", "收藏", new Set([second, first])), [first, second]);
  assert.ok(ids("", "吉他").every((id) => id.startsWith("guitar-")));
  const source = data.scores.find((r) => r.id === first);
  for (const bad of [
    { timeSignature: null },
    { file: "../draft.json" },
    { license: "" },
    { title: false },
    { tempo: -1 },
    { reviewRequired: true },
  ]) {
    const result = catalogueItems({
      version: 1,
      scores: [null, {}, ...data.scores, { ...source, ...bad }],
    });
    assert.equal(result.length, rows.length - 1);
    assert.ok(!result.some((x) => x.id === first));
  }
});

function setup({
  read = async (id) => ({ id }),
  unlock,
  timeoutMs,
  fail,
} = {}) {
  const plays = [],
    states = [],
    positions = [],
    instruments = [];
  class Fake {
    elapsedSeconds = 35;
    durationSeconds = 70;
    constructor({ onStateChange }) {
      this.notify = onStateChange;
    }
    async unlock() {
      await unlock?.();
    }
    setScore(value) {
      this.score = value;
      this.notify("stopped");
    }
    async play() {
      plays.push(this.score.id);
      this.notify("playing");
    }
    pause() {
      this.notify("paused");
    }
    async setInstrument(id) {
      instruments.push(id);
      if (fail && id !== "synth") throw Error("音色不可用");
      this.instrument = id;
    }
  }
  const preview = createScorePreview({
    Player: Fake,
    timeoutMs,
    read,
    change: (state) => states.push(state),
    frame: (...args) => positions.push(args),
  });
  return { preview, plays, states, positions, instruments };
}

test("switching scores aborts the old request even if the server ignores cancellation", async () => {
  const gate = Promise.withResolvers();
  let signal;
  const { preview, plays } = setup({
    read: (id, controller) => {
      if (id === first) {
        signal = controller;
        return gate.promise;
      }
      return { id };
    },
  });
  const old = preview.toggle(first);
  assert.equal(preview.state, "loading");
  await preview.toggle(second);
  assert.ok(signal.aborted);
  assert.equal(preview.state, "playing");
  gate.resolve({ id: first });
  await old;
  assert.deepEqual(plays, [second]);
  preview.pause(true);
  assert.equal(preview.state, "idle");
  assert.equal(preview.id, null);
});

test("tapping the waiting control cancels without playing, pause/resume keeps position and reuses the same score", async () => {
  const gate = Promise.withResolvers();
  let reads = 0;
  const { preview, plays, positions, instruments } = setup({
    read: async (id) => ({ id, n: ++reads }),
    unlock: () => gate.promise,
  });
  const pending = preview.toggle(first);
  await preview.toggle(first);
  assert.equal(preview.state, "idle");
  gate.resolve();
  await pending;
  assert.equal(plays.length, 0);
  await preview.toggle(second);
  preview.pause();
  assert.equal(preview.state, "paused");
  assert.deepEqual(positions.at(-1), [35, 70]);
  await preview.toggle(second);
  assert.deepEqual(plays, [second, second]);
  assert.equal(reads, 2);
  await preview.toggle("guitar-test");
  assert.equal(instruments.at(-1), "nylon-guitar");
});

test("a stalled audio unlock times out and can be retried with an available instrument", async () => {
  const gate = Promise.withResolvers();
  const { preview, states, plays, instruments } = setup({
    unlock: () => gate.promise,
    timeoutMs: 30,
    fail: true,
  });
  await preview.toggle(first);
  assert.equal(preview.state, "error");
  assert.match(states.at(-1).message, /超时/);
  assert.equal(plays.length, 0);
  gate.resolve();
  await preview.toggle(first);
  assert.equal(preview.state, "playing");
  assert.deepEqual(plays, [first]);
  assert.equal(instruments.at(-1), "synth");
});
