import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { recordTap } from "../src/tap-tempo.js";
import {
  noteEventsToScore,
  estimateTempo,
  resolveAudioSegment,
  resampleMono,
  transcribeSamples,
  TRANSCRIPTION_SAMPLE_RATE,
} from "../lib/transcription.mjs";

const event = (
  pitchMidi,
  startTimeSeconds,
  durationSeconds = 0.5,
  amplitude = 0.8,
) => ({ pitchMidi, startTimeSeconds, durationSeconds, amplitude });

test("quantization preserves real pitches, both hands and rests without adding accompaniment", () => {
  const events = [
    event(48, 0.51, 1.04),
    event(60, 0.51),
    event(64, 0.52),
    event(67, 0.51),
    event(72, 2.03, 0.23),
  ];
  const { score, warnings } = noteEventsToScore(events, {
    tempo: 120,
    duration: 3,
    grid: "1/16",
  });
  assert.deepEqual(
    score.notes.map((n) => n.midi).sort((a, b) => a - b),
    [48, 60, 64, 67, 72],
  );
  assert.equal(score.notes[0].beat, 1);
  assert.equal(score.notes[0].hand, "left");
  assert.equal(score.notes.find((n) => n.midi === 72).beat, 4);
  assert.ok(
    score.notes.filter((n) => n.beat > 2 && n.beat < 4).length === 0,
    "the rest remains a rest",
  );
  assert.equal(score.source.kind, "audio-transcription");
  assert.ok(warnings.some((warning) => warning.includes("校对")));
});

test("melody mode selects actual high notes and never fabricates a low accompaniment", () => {
  const { score } = noteEventsToScore(
    [event(48, 0), event(60, 0), event(67, 0), event(72, 0.5)],
    { tempo: 120, duration: 2, mode: "melody" },
  );
  assert.deepEqual(
    score.notes.map((n) => n.midi),
    [67, 72],
  );
  assert.ok(score.notes.every((n) => n.hand === "right"));
});

test("near-simultaneous attacks share a grid position and the last note stays inside the clip", () => {
  const events = [
    event(67, 0.076, 0.4),
    event(60, 0.058, 0.4),
    event(64, 0.067, 0.4),
    event(72, 0.98, 0.3),
    event(74, 1, 0.3),
  ];
  const options = { tempo: 120, duration: 1, id: "test-clip" };
  const { score } = noteEventsToScore(events, options);
  assert.deepEqual(
    score.notes.map((n) => n.beat),
    [0.25, 0.25, 0.25, 1.75],
  );
  assert.equal(score.durationBeats, 2);
  assert.deepEqual(
    noteEventsToScore([...events].reverse(), options).score,
    score,
  );
  assert.equal(
    noteEventsToScore([event(60, 0.06, 0.31)], options).score.durationBeats,
    0.75,
  );
  const short = noteEventsToScore([event(60, 0)], {
    duration: 0.25,
    grid: "1/8",
  });
  assert.equal(short.analysis.grid, "1/16");
  assert.equal(short.score.durationBeats, 0.25);
});

test("manual meter and key override estimates without changing pitches", () => {
  const events = [62, 64, 66, 67, 69, 71, 73, 74].map((midi, i) =>
    event(midi, i * 0.5),
  );
  const auto = noteEventsToScore(events, { tempo: 120 });
  assert.equal(auto.score.keySignature, 2);
  assert.equal(auto.score.mode, "major");
  assert.equal(auto.analysis.keyEstimated, true);
  assert.equal(auto.events, undefined);
  for (const meter of ["4/4", "3/4", "2/4", "6/8"]) {
    const manual = noteEventsToScore(events, {
      tempo: 120,
      meter,
      keySignature: 0,
    });
    assert.deepEqual(manual.score.timeSignature, meter.split("/").map(Number));
    assert.equal(manual.score.keySignature, 0);
    assert.equal(manual.analysis.keyEstimated, false);
    assert.deepEqual(manual.score.notes, auto.score.notes);
  }
  for (const keySignature of [-7, 7])
    assert.equal(
      noteEventsToScore(events, { keySignature }).score.keySignature,
      keySignature,
    );
  for (const keySignature of [-8, 8, 1.5, "0"])
    assert.throws(() => noteEventsToScore(events, { keySignature }), /调号/);
  assert.throws(() => noteEventsToScore(events, { meter: "5/4" }), /拍号/);
  const minor = [69, 71, 72, 74, 76, 77, 79, 81].map((midi, i) =>
    event(midi, i * 0.5),
  );
  assert.equal(noteEventsToScore(minor).score.mode, "minor");
});

test("sparse pitch evidence stays neutral and faint overtones do not replace a melody", () => {
  const single = noteEventsToScore([event(61, 0)]);
  assert.equal(single.score.keySignature, 0);
  assert.equal(single.score.mode, undefined);
  assert.equal(single.analysis.keyConfidence, 0);
  const input = [event(60, 0), event(72, 0.01, 0.3, 0.16), event(74, 0.5)];
  const melody = noteEventsToScore(input, { mode: "melody", tempo: 120 });
  assert.deepEqual(
    melody.score.notes.map((n) => n.midi),
    [60, 74],
  );
  assert.deepEqual(
    noteEventsToScore(input).score.notes.map((n) => n.midi),
    [60, 72, 74],
  );
});

test("segment selection is bounded before running a model and silence produces no score", async () => {
  assert.deepEqual(resolveAudioSegment(300, 50, 80), {
    start: 50,
    end: 80,
    duration: 30,
  });
  assert.throws(() => resolveAudioSegment(300, 0, 121), /120/);
  assert.throws(() => resolveAudioSegment(300, 0, 120.0005), /120/);
  assert.throws(() => resolveAudioSegment(0.25, 0.009, 0.259), /0.25/);
  assert.equal(resolveAudioSegment(120, 0, 120.005).end, 120);
  assert.throws(() => resolveAudioSegment(10, 5, 4), /起止时间/);
  await assert.rejects(transcribeSamples(new Float32Array(5512)), /0.25/);
  await assert.rejects(
    transcribeSamples(new Float32Array(5513), { duration: 0.25 }),
    /静音/,
  );
  await assert.rejects(
    transcribeSamples(new Float32Array(5513), { duration: 1 }),
    /选区时长/,
  );
  await assert.rejects(
    transcribeSamples(new Float32Array(TRANSCRIPTION_SAMPLE_RATE)),
    /静音/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    transcribeSamples(new Float32Array(TRANSCRIPTION_SAMPLE_RATE), {
      signal: controller.signal,
    }),
    { name: "AbortError" },
  );
});

test("Basic Pitch postprocessing retains the highest piano key and permits local re-engraving", async () => {
  const { tensor3d } = await import("@tensorflow/tfjs");
  // Fake only the neural output, so this checks the real token-to-note boundary.
  const model = {
    execute() {
      const frames = new Float32Array(172 * 88);
      const onsets = new Float32Array(172 * 88);
      for (let i = 20; i < 40; i++) frames[i * 88 + 87] = 0.9;
      onsets[20 * 88 + 87] = 0.9;
      return [
        tensor3d(frames, [1, 172, 88]),
        tensor3d(onsets, [1, 172, 88]),
        tensor3d(frames, [1, 172, 88]),
      ];
    },
  };
  const result = await transcribeSamples(new Float32Array(22050).fill(0.1), {
    backend: "cpu",
    model,
    tempo: 120,
    returnEvents: true,
  });
  const { events, analysis, score } = structuredClone(result);
  assert.equal(events.length, 1);
  assert.equal(events[0].pitchMidi, 108);
  assert.deepEqual(Object.keys(events[0]).sort(), [
    "amplitude",
    "durationSeconds",
    "pitchMidi",
    "startTimeSeconds",
  ]);
  const revised = noteEventsToScore(events, {
    id: score.id,
    duration: analysis.duration,
    engine: analysis.engine,
    tempo: 90,
    meter: "6/8",
    keySignature: -2,
  });
  assert.equal(revised.score.id, score.id);
  assert.equal(revised.score.notes[0].midi, 108);
  assert.deepEqual(revised.score.timeSignature, [6, 8]);
  assert.equal(revised.score.keySignature, -2);
  assert.equal(revised.events, undefined);
});

test("tempo is a labeled estimate and resampling downmixes channels", () => {
  const estimate = estimateTempo(
    Array.from({ length: 9 }, (_, index) => event(60, index * 0.5)),
  );
  assert.ok(Math.abs(estimate.tempo - 120) <= 1);
  assert.ok(estimate.confidence > 0.8);
  assert.equal(estimateTempo([event(60, 0)]).confidence, 0);
  const mixed = resampleMono(
    [Float32Array.from([1, 0, -1, 0]), Float32Array.from([0, 1, 0, -1])],
    4,
    2,
  );
  assert.deepEqual([...mixed], [0.5, -0.5]);
});

test("tap tempo measures four taps, tolerates a missed beat and ignores accidental double clicks", () => {
  const tap = (...series) =>
    series.reduce((prev, time) => recordTap(prev.times, time), { times: [] });
  assert.equal(tap(0, 500, 1000).tempo, undefined);
  assert.equal(tap(0, 500, 1000, 1500).tempo, 120);
  assert.equal(tap(88, 713, 1963, 2588).tempo, 96);
  assert.equal(tap(0, 100, 500, 1000, 1500).tempo, 120);
  assert.equal(tap(0, 500, 1000, 1500, 7200).times.length, 1);
  assert.equal(tap(0, 250, 500, 750).tempo, 240);
  assert.equal(tap(0, 3000, 6000, 9000).tempo, 20);
  assert.equal(tap(0, 200, 400, 600).tempo, undefined);
  assert.equal(tap(0, 500, 1500, 3500).tempo, undefined);
  assert.equal(
    tap(...Array.from({ length: 50 }, (_, i) => i * 600)).times.length,
    9,
  );
});

test("a steady pulse stays on the same grid across a long, slightly uneven recording", () => {
  // Basic Pitch reports times on its frame grid, not at exact clock ticks.
  const frame = 256 / TRANSCRIPTION_SAMPLE_RATE;
  for (const [tempo, jitter] of [
    [60, 0],
    [96, 0.01],
    [144, 0.022],
    [176, 0.022],
  ]) {
    let seed = 71;
    const pulses = Array.from(
      { length: Math.floor((119 * tempo) / 60) },
      (_, i) => {
        seed = (seed * 16807) % 2147483647;
        const offset = 0.039 + ((2 * seed) / 2147483647 - 1) * jitter;
        const t = (60 * i) / tempo + offset;
        return event(69, Math.round(t / frame) * frame, 0.25);
      },
    );
    const { score } = noteEventsToScore(pulses, {
      grid: "1/8",
      duration: 120,
      id: "steady",
    });
    assert.equal(score.tempo, tempo);
    assert.ok(score.notes.every((n, i) => n.beat === i));
    assert.equal(score.notes.length, pulses.length);
    const manual = noteEventsToScore(pulses, {
      tempo: 91,
      duration: 120,
      id: "override",
    });
    assert.equal(manual.score.tempo, 91);
  }
});

test("steady eighth notes, rests and rolled chord attacks do not pull tempo to half speed", () => {
  const events = [];
  for (let i = 0; i < 132; i++) {
    if (i % 8 === 5) continue;
    const t = 0.19 + (i * 60) / 126;
    events.push(event(48, t), event(60, t + 0.013));
    if (i % 4 === 2) events.push(event(64, t + 30 / 126));
  }
  assert.equal(estimateTempo(events).tempo, 126);
});

/** Deterministic struck-string PCM fixture, not note events passed to a fake model. */
function pianoFixture() {
  const samples = new Float32Array(Math.round(2.5 * TRANSCRIPTION_SAMPLE_RATE));
  for (const [midi, onset, duration, volume] of [
    [48, 0.2, 1.8, 0.18],
    [60, 0.2, 0.75, 0.2],
    [64, 0.2, 0.75, 0.18],
    [67, 0.2, 0.75, 0.18],
    [72, 1.25, 0.65, 0.24],
  ]) {
    const frequency = 440 * 2 ** ((midi - 69) / 12);
    const begin = Math.round(onset * TRANSCRIPTION_SAMPLE_RATE),
      length = Math.round(duration * TRANSCRIPTION_SAMPLE_RATE);
    for (let offset = 0; offset < length; offset++) {
      const t = offset / TRANSCRIPTION_SAMPLE_RATE;
      const envelope =
        Math.min(1, t / 0.008) *
        Math.min(1, (duration - t) / 0.08) *
        Math.exp(-t * 1.9);
      let value = 0;
      for (let harmonic = 1; harmonic <= 5; harmonic++)
        value +=
          (1 / harmonic ** 2.3) *
          Math.sin(2 * Math.PI * frequency * harmonic * t);
      samples[begin + offset] += value * envelope * volume;
    }
  }
  return samples;
}

test(
  "official local neural model recognizes a PCM piano chord and later high note",
  { timeout: 180000 },
  async () => {
    const require = createRequire(import.meta.url);
    const modelDirectory = join(
      dirname(require.resolve("@spotify/basic-pitch/package.json")),
      "model",
    );
    const json = JSON.parse(
      await readFile(join(modelDirectory, "model.json"), "utf8"),
    );
    const bytes = await readFile(join(modelDirectory, "group1-shard1of1.bin"));
    const stages = [];
    const result = await transcribeSamples(pianoFixture(), {
      backend: "cpu",
      tempo: 120,
      grid: "1/16",
      title: "回归用原创和弦",
      onProgress: (progress) => stages.push(progress.stage),
      modelArtifacts: {
        ...json,
        weightSpecs: json.weightsManifest.flatMap((g) => g.weights),
        weightData: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
      },
    });
    const early = new Set(
      result.score.notes.filter((n) => n.beat < 1.5).map((n) => n.midi),
    );
    assert.ok(
      early.has(60) && early.has(64) && early.has(67),
      `expected C-major chord, received ${[...early]}`,
    );
    assert.ok(
      result.score.notes.some((n) => n.midi === 72 && n.beat >= 2),
      "the later C5 is detected from audio",
    );
    assert.ok(result.analysis.engine.includes("Spotify Basic Pitch"));
    assert.ok(stages.includes("inference") && stages.at(-1) === "done");
  },
);

test(
  "the same real piano chord runs on the local WASM model without CPU fallback",
  { timeout: 180000 },
  async () => {
    const require = createRequire(import.meta.url);
    const modelDirectory = join(
      dirname(require.resolve("@spotify/basic-pitch/package.json")),
      "model",
    );
    const json = JSON.parse(
      await readFile(join(modelDirectory, "model.json"), "utf8"),
    );
    const bytes = await readFile(join(modelDirectory, "group1-shard1of1.bin"));
    const result = await transcribeSamples(pianoFixture(), {
      backend: "wasm",
      tempo: 120,
      wasmPath: `${dirname(require.resolve("@tensorflow/tfjs-backend-wasm/package.json"))}/dist/`,
      modelArtifacts: {
        ...json,
        weightSpecs: json.weightsManifest.flatMap((g) => g.weights),
        weightData: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
      },
    });
    assert.ok(
      result.analysis.engine.includes("WASM"),
      "the accelerated backend must complete the model, not quietly fall back",
    );
    const chord = new Set(
      result.score.notes.filter((n) => n.beat < 1.5).map((n) => n.midi),
    );
    assert.ok(
      [60, 64, 67].every((midi) => chord.has(midi)),
      `expected C-major chord, received ${[...chord]}`,
    );
    assert.ok(result.score.notes.some((n) => n.midi === 72 && n.beat >= 2));
  },
);
test(
  "a late attack in the final second of a two-minute clip survives window stitching without growing tensor memory",
  { timeout: 30000 },
  async () => {
    const tf = await import("@tensorflow/tfjs");
    await tf.setBackend("cpu");
    const base = tf.memory().numTensors;
    let windows = 0,
      highWater = 0;
    const model = {
      execute(input) {
        highWater = Math.max(highWater, tf.memory().numTensors - base);
        assert.deepEqual(input.shape, [1, 43844, 1]);
        const frames = new Float32Array(172 * 88);
        const onsets = new Float32Array(172 * 88);
        if (windows === 72) {
          for (let i = 15 + 114; i < 15 + 136; i++) frames[i * 88 + 48] = 0.9;
          onsets[(15 + 114) * 88 + 48] = 0.9;
        }
        windows++;
        return [
          tf.tensor3d(frames, [1, 172, 88]),
          tf.tensor3d(onsets, [1, 172, 88]),
          tf.tensor3d(frames, [1, 172, 88]),
        ];
      },
    };
    const { events } = await transcribeSamples(
      new Float32Array(120 * 22050).fill(0.1),
      {
        backend: "cpu",
        model,
        tempo: 96,
        returnEvents: true,
      },
    );
    assert.equal(windows, 74);
    assert.equal(events.length, 1);
    assert.equal(events[0].pitchMidi, 69);
    assert.ok(
      Math.abs(events[0].startTimeSeconds - (72 * 36164 + 114 * 256) / 22050) <
        0.00001,
    );
    assert.ok(events[0].startTimeSeconds + events[0].durationSeconds <= 120);
    assert.ok(highWater < 10, "temporary tensors are scoped to one window");
    assert.equal(tf.memory().numTensors, base);
  },
);
test("manual checks target a single chord tone and leave the raw recording, title, timing and other pitches intact", async () => {
  const { createTranscriptionCorrections } =
    await import("../lib/transcription-corrections.mjs");
  const result = noteEventsToScore(
    [
      event(60, 0),
      event(64, 0),
      event(67, 0),
      event(84, 0),
      event(69, 1.8, 0.2),
    ],
    {
      returnEvents: true,
      startSeconds: 12.5,
      duration: 2,
      tempo: 120,
      title: "练习",
    },
  );
  const original = structuredClone(result);
  const review = createTranscriptionCorrections(result);
  const high = result.score.notes.find((n) => n.midi === 84).id;
  const bass = result.score.notes[0].id;
  assert.deepEqual(review.recordingAt(high), { start: 12.5, duration: 1.3 });
  const tail = review.recordingAt(result.score.notes.at(-1).id);
  assert.ok(tail.start >= 12.5 && tail.start + tail.duration <= 14.5);
  review.correct(high, "remove");
  assert.equal(result.analysis.noteCount, 4);
  assert.deepEqual(
    result.score.notes.map((n) => n.midi),
    [60, 64, 67, 69],
  );
  assert.equal(review.changed, true);
  result.score.title = "我的练习";
  assert.equal(review.undo(), high);
  assert.equal(result.score.title, "我的练习");
  assert.equal(result.analysis.noteCount, 5);
  review.correct(high, -12);
  assert.throws(() => review.correct(high, -12), /相同音高/);
  assert.equal(review.byId(high).midi, 72);
  review.correct(bass, -1);
  assert.equal(review.byId(bass).hand, "left");
  assert.equal(review.byId(bass).beat, 0);
  review.undo();
  review.undo();
  assert.equal(review.changed, false);
  assert.deepEqual(result.score.notes, original.score.notes);
  assert.deepEqual(result.events, original.events);
});
test("correction respects keyboard limits, non-empty scores and melody hand", async () => {
  const { createTranscriptionCorrections } =
    await import("../lib/transcription-corrections.mjs");
  const result = noteEventsToScore([event(21, 0, 0.22)], {
    mode: "melody",
    duration: 0.25,
    tempo: 120,
  });
  const review = createTranscriptionCorrections(result);
  const id = result.score.notes[0].id;
  assert.throws(() => review.correct(id, -1), /音域/);
  assert.throws(() => review.correct(id, "remove"), /保留/);
  assert.throws(() => review.correct("wrong", 1), /选择/);
  assert.equal(review.changed, false);
  review.correct(id, 12);
  assert.equal(review.byId(id).hand, "right");
  assert.equal(review.recordingAt(id).duration, 0.25);
});
test("a stable attack offset aligns the pulse without deleting the initial rest or shifting playback", async () => {
  const { createTranscriptionCorrections } =
    await import("../lib/transcription-corrections.mjs");
  const notes = Array.from({ length: 8 }, (_, i) =>
    event(60, (i + 1) * 0.5 + 0.068, 0.4),
  );
  const result = noteEventsToScore(notes, {
    tempo: 120,
    startSeconds: 12,
    duration: 5,
  });
  assert.equal(result.analysis.onsetOffsetSeconds, 0.068);
  assert.deepEqual(
    result.score.notes.map((n) => n.beat),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  const cue = createTranscriptionCorrections(result).recordingAt(
    result.score.notes[0].id,
  );
  assert.ok(Math.abs(cue.start - (12 + 0.568 - 0.22)) < 1e-7);
  const early = noteEventsToScore(
    [
      event(64, 0, 0.2, 0.3),
      ...notes.map((n) => event(60, n.startTimeSeconds - 0.136, 0.4)),
    ],
    { tempo: 120 },
  );
  assert.equal(early.analysis.onsetOffsetSeconds, -0.068);
  assert.equal(early.score.notes[0].beat, 0);
  assert.ok(early.score.notes.every((n) => n.beat >= 0));
});

test("sparse, irregular and intentional offbeat attacks keep their phase", () => {
  const roll = (offsets) =>
    offsets.map((offset, i) => event(60, i * 0.5 + offset, 0.25));
  for (const offsets of [
    Array(7).fill(0.068),
    Array(10).fill(0.125),
    [0.065, 0.138, 0.065, 0, 0.065, 0.07, 0.004, 0.093, 0, 0.143],
  ]) {
    const { score, analysis } = noteEventsToScore(roll(offsets), {
      tempo: 120,
    });
    assert.equal(analysis.onsetOffsetSeconds, 0);
    assert.equal(score.notes[0].beat, 0.25);
  }
});

test("weak partials and their short fragments can be restored, distinct or sustained octaves remain", () => {
  const notes = [
    event(60, 0, 0.55, 0.7),
    event(72, 0, 0.08, 0.34),
    event(94, 0.01, 0.12, 0.34),
    event(72, 0.25, 0.07, 0.31),
    event(60, 1, 0.55, 0.7),
    event(72, 1.25, 0.07, 0.31),
    event(60, 2, 0.55, 0.7),
    event(72, 2, 0.5, 0.65),
    event(60, 3, 0.55, 0.7),
    event(72, 3, 0.72, 0.3),
  ];
  const reduced = noteEventsToScore(notes, {
    tempo: 120,
    reduceOvertones: true,
    returnEvents: true,
  });
  assert.deepEqual(
    reduced.score.notes.map((n) => n.midi),
    [60, 60, 72, 60, 72, 60, 72],
  );
  assert.equal(reduced.analysis.reducedOvertones, 3);
  assert.equal(reduced.analysis.reducedPreAttacks, 0);
  assert.equal(
    noteEventsToScore(reduced.events, { tempo: 120, reduceOvertones: false })
      .score.notes.length,
    notes.length,
  );
});

test("pre-echo filtering requires acoustic evidence and preserves quiet repetitions without caching PCM", () => {
  const rate = TRANSCRIPTION_SAMPLE_RATE;
  function tone(early, late = 0.32) {
    const hz = 440 * 2 ** ((48 - 69) / 12);
    return Float32Array.from(
      { length: rate },
      (_, i) =>
        (i / rate < 0.25 ? early : late) *
        Math.sin((i / rate) * 2 * Math.PI * hz),
    );
  }
  const notes = [event(48, 0.25, 0.47, 0.74), event(48, 0.125, 0.11, 0.45)];
  const options = { tempo: 120, reduceOvertones: true, returnEvents: true };
  const r = noteEventsToScore(notes, { ...options, pcm: tone(0.0001) });
  assert.equal(r.analysis.reducedPreAttacks, 1);
  assert.equal(r.analysis.reducedOvertones, 0);
  assert.equal(r.score.notes.length, 1);
  assert.equal(r.score.notes[0].beat, 0.5);
  assert.equal(notes[1].weakPreAttack, undefined);
  assert.deepEqual(r.events, [{ ...notes[1], weakPreAttack: true }, notes[0]]);
  assert.equal("pcm" in r || "pcm" in r.analysis, false);
  assert.equal(noteEventsToScore(r.events, options).score.notes.length, 1);
  assert.equal(
    noteEventsToScore(r.events, { tempo: 120, reduceOvertones: false }).score
      .notes.length,
    2,
  );
  for (const pcm of [
    undefined,
    tone(0.006),
    tone(0, 0.008),
    tone(0.21),
    tone(0).subarray(0, 6300),
  ]) {
    const repeat = noteEventsToScore(notes, { ...options, pcm });
    assert.equal(repeat.score.notes.length, 2);
    assert.equal(repeat.analysis.reducedPreAttacks, 0);
  }
});
test("a short pickup before a long attack cannot shift the pulse to half tempo", () => {
  const times = [
    0.046, 0.58, 1.115, 2.116, 2.627, 3.161, 4.139, 4.209, 4.72, 5.222, 6.255,
    6.804, 7.292, 8.317, 8.839, 9.385, 10.409, 10.897, 11.443,
  ];
  const pulses = times.map((time, i) =>
    i === 6 ? event(64, time, 0.07, 0.51) : event(60, time, 0.47),
  );
  const result = noteEventsToScore(pulses, { reduceOvertones: true });
  assert.equal(result.score.tempo, 116);
  assert.equal(result.score.notes.length, times.length);
  assert.ok(result.score.notes.some((n) => n.midi === 64));
  assert.equal(
    estimateTempo(Array.from({ length: 20 }, (_, i) => event(60, i / 2, 0.07)))
      .tempo,
    120,
  );
});

test("a chord with repeated weak octave copies leaves strong, sustained and isolated upper voices alone", () => {
  const chord = [
    event(55, 0, 0.6, 0.58),
    event(59, 0.01, 0.63, 0.54),
    event(62, 0.02, 0.6, 0.66),
  ];
  const upper = [event(67, 0, 0.58, 0.4), event(71, 0.01, 0.61, 0.41)];
  const pitches = (notes) =>
    noteEventsToScore([...chord, ...notes], {
      tempo: 100,
      reduceOvertones: true,
    }).score.notes.map((n) => n.midi);
  assert.deepEqual(pitches(upper), [55, 59, 62]);
  assert.deepEqual(pitches(upper.slice(0, 1)), [55, 59, 62, 67]);
  assert.deepEqual(
    pitches(upper.map((n) => ({ ...n, amplitude: 0.55 }))),
    [55, 59, 62, 67, 71],
  );
  assert.deepEqual(
    pitches(upper.map((n) => ({ ...n, durationSeconds: 1 }))),
    [55, 59, 62, 67, 71],
  );
  assert.deepEqual(
    pitches(upper.map((n) => ({ ...n, startTimeSeconds: 0.25 }))),
    [55, 59, 62, 67, 71],
  );
});

test("weak note navigation wraps, skips deleted notes and follows undo without changing any notes", async () => {
  const { createTranscriptionCorrections } =
    await import("../lib/transcription-corrections.mjs");
  const result = noteEventsToScore(
    [
      event(48, 0, 0.25, 0.3),
      event(60, 0),
      event(65, 1),
      event(67, 2, 0.25, 0.35),
    ],
    { tempo: 120 },
  );
  const [first, second, third, last] = result.score.notes.map((n) => n.id);
  const review = createTranscriptionCorrections(result);
  assert.deepEqual(review.weakCue(first), { current: 1, count: 2, next: last });
  assert.equal(review.weakCue(second).next, first);
  assert.equal(review.weakCue(third).next, last);
  assert.deepEqual(review.weakCue(last), { current: 2, count: 2, next: first });
  assert.equal(review.changed, false);
  review.correct(first, "remove");
  assert.deepEqual(review.weakCue(last), { current: 1, count: 1, next: last });
  review.correct(last, "remove");
  assert.equal(review.weakCue(second), null);
  review.undo();
  review.undo();
  assert.equal(review.weakCue(last).next, first);
});
