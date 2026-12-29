import { validateScore } from "./score.mjs";

export const TRANSCRIPTION_SAMPLE_RATE = 22050;
export const MAX_TRANSCRIPTION_SECONDS = 120;
const MIN_TRANSCRIPTION_SECONDS = 0.25;
export const BASIC_PITCH_VERSION = "1.0.1";
export const MODEL_SHA256 = Object.freeze({
  "model.json":
    "1ed1aaee3409ec1dc098c8b01f430c0911f6fe9412e7af8086750f9e8f302f68",
  "group1-shard1of1.bin":
    "b142a95737a52e1e412d5f92e73d8bb80dfe8d04941acc0702f11f4524fb377c",
});
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const round = (n) => Math.round(n * 1000000) / 1000000;
const abort = (signal) => {
  if (signal?.aborted) throw new DOMException("已取消音频转谱。", "AbortError");
};

export function resolveAudioSegment(
  duration,
  startSeconds = 0,
  endSeconds = duration,
) {
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error("音频没有可读取的时长。");
  const start = Number(startSeconds ?? 0),
    requestedEnd = Number(endSeconds ?? duration),
    end = Math.min(requestedEnd, duration);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(requestedEnd) ||
    start < 0 ||
    requestedEnd > duration + 0.01 ||
    end <= start
  ) {
    throw new Error("请选择音频时长以内有效的起止时间。");
  }
  if (end - start > MAX_TRANSCRIPTION_SECONDS + 1e-9)
    throw new Error("每次最多转谱 120 秒，请先选择音频片段。");
  if (end - start < MIN_TRANSCRIPTION_SECONDS - 1e-9)
    throw new Error("请选择至少 0.25 秒的音频片段。");
  return { start, end, duration: end - start };
}

/** Pure fallback for browsers without OfflineAudioContext; channels are clipped first. */
export function resampleMono(
  channels,
  sourceRate,
  targetRate = TRANSCRIPTION_SAMPLE_RATE,
) {
  if (
    !channels.length ||
    !channels[0].length ||
    sourceRate <= 0 ||
    targetRate <= 0
  )
    throw new Error("音频采样数据无效。");
  const length = channels[0].length;
  const output = new Float32Array(
    Math.round((length * targetRate) / sourceRate),
  );
  const ratio = sourceRate / targetRate;
  for (let i = 0; i < output.length; i++) {
    const position = i * ratio,
      left = Math.floor(position),
      fraction = position - left;
    let value = 0;
    for (const channel of channels)
      value +=
        channel[left] * (1 - fraction) +
        channel[Math.min(left + 1, channel.length - 1)] * fraction;
    output[i] = value / channels.length;
  }
  return output;
}

// Circular concentration of attack times on a beat grid, independent of where
// the recording starts. Include the half-beat so intervening eighth notes need
// not agree with the quarter-note phase. Compute both with one sin/cos pair.
function pulseAgreement(attacks, tempo) {
  let x = 0,
    y = 0,
    x2 = 0,
    y2 = 0;
  const radians = (tempo * Math.PI) / 30;
  for (const onset of attacks) {
    const c = Math.cos(onset * radians),
      s = Math.sin(onset * radians);
    x += c;
    y += s;
    x2 += c * c - s * s;
    y2 += 2 * s * c;
  }
  return Math.max(Math.hypot(x, y), Math.hypot(x2, y2)) / attacks.length;
}

/** Estimate pulse from model note onsets. Half/double-time ambiguity is reported. */
export function estimateTempo(events) {
  // An isolated grace note or detector blip just before a longer attack can
  // shift the measured pulse. Within the minimum interval, let the longer
  // note mark the beat. This affects tempo estimation only.
  const ordered = events
    .filter((n) => Number.isFinite(n.startTimeSeconds))
    .sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
  const attacks = [];
  for (let i = 0; i < ordered.length; i++) {
    const note = ordered[i],
      next = ordered[i + 1];
    const time = note.startTimeSeconds;
    if (i && time - ordered[i - 1].startTimeSeconds <= 0.055) continue;
    if (
      note.durationSeconds <= 0.1 &&
      next?.durationSeconds >= 0.2 &&
      next.startTimeSeconds - time > 0.055 &&
      next.startTimeSeconds - time < 0.12
    )
      continue;
    attacks.push(time);
  }
  const intervals = [];
  for (let i = 1; i < attacks.length; i++) {
    const delta = attacks[i] - attacks[i - 1];
    if (delta >= 0.12 && delta <= 2.4) intervals.push(delta);
  }
  if (intervals.length < 3)
    return {
      tempo: 90,
      confidence: 0,
      reason: "有效起音较少，默认使用 90 BPM",
    };
  const long = intervals.length >= 12 && attacks.at(-1) - attacks[0] >= 8;
  let best = { tempo: 90, score: -Infinity, confidence: 0 };
  for (let tempo = 55; tempo <= 180; tempo++) {
    let fit = 0,
      single = 0;
    for (const delta of intervals) {
      const beats = (delta * tempo) / 60;
      const half = Math.round(beats * 2) / 2;
      const error = Math.abs(beats - half);
      const fullBeat = Math.abs(half - Math.round(half)) < 0.001;
      const weight = Math.exp(-((error / 0.065) ** 2));
      fit += weight * (fullBeat ? 1 : 0.77);
      if (half === 1 && error < 0.15) single++;
    }
    fit /= intervals.length;
    const confidence = fit;
    if (long) {
      // Local jitter can move the best interval fit by 1 BPM and introduce
      // two beats of drift in a two-minute clip. Only trust coherent grids.
      // Prefer one pulse per attack only when over two thirds of intervals
      // support it. Otherwise a pattern with eighth notes can double the BPM.
      const agreement = pulseAgreement(attacks, tempo);
      const dominant = Math.max(0, (single * 3) / intervals.length - 2);
      fit += agreement ** 2 * (0.13 + 0.16 * dominant);
    }
    fit -= Math.abs(Math.log2(tempo / 100)) * 0.045;
    if (fit > best.score) best = { tempo, score: fit, confidence };
  }
  return {
    tempo: best.tempo,
    // Keep ranking bonuses separate from the published interval fit.
    confidence: clamp(best.confidence, 0, 1),
    reason: "由识别音符的起音间隔估计，可能有半速或倍速歧义",
  };
}

/** Krumhansl pitch-class correlation; it never modifies recognized pitches. */
export function estimateKeySignature(events) {
  const histogram = Array(12).fill(0);
  for (const n of events)
    histogram[((n.pitchMidi % 12) + 12) % 12] +=
      n.durationSeconds * (n.amplitude || 0.5);
  const profiles = [
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
  ];
  const correlation = (a, b) => {
    const am = a.reduce((s, x) => s + x, 0) / 12,
      bm = b.reduce((s, x) => s + x, 0) / 12;
    let cross = 0,
      av = 0,
      bv = 0;
    for (let i = 0; i < 12; i++) {
      const x = a[i] - am,
        y = b[i] - bm;
      cross += x * y;
      av += x * x;
      bv += y * y;
    }
    return cross / Math.sqrt(av * bv || 1);
  };
  const candidates = [];
  for (let minor = 0; minor < 2; minor++)
    for (let tonic = 0; tonic < 12; tonic++) {
      const profile = Array.from(
        { length: 12 },
        (_, pc) => profiles[minor][(pc - tonic + 12) % 12],
      );
      const score = correlation(histogram, profile);
      candidates.push({ score, tonic, minor: Boolean(minor) });
    }
  candidates.sort((a, b) => b.score - a.score);
  const [best, alternative] = candidates;
  // A single strong note or a triad can match a profile without identifying a key.
  if (
    histogram.filter((weight) => weight > 0).length < 4 ||
    best.score < 0.6 ||
    best.score - alternative.score < 0.05
  )
    return { keySignature: 0, confidence: 0, minor: false };
  const relativeMajor = (best.tonic + (best.minor ? 3 : 0)) % 12;
  const fifths = [0, -5, 2, -3, 4, -1, -6, 1, -4, 3, -2, 5][relativeMajor];
  return {
    keySignature: fifths,
    confidence: clamp(best.score, 0, 1),
    minor: best.minor,
  };
}

// Group near-simultaneous attacks before snapping to the grid. Compare with the
// first attack, so a chain of slightly staggered notes cannot swallow a run.
function groupAttacks(events, tolerance = 0.035) {
  const groups = [];
  for (const event of events) {
    const current = groups.at(-1);
    if (
      current &&
      event.startTimeSeconds - current[0].startTimeSeconds <= tolerance
    )
      current.push(event);
    else groups.push([event]);
  }
  return groups;
}

// Only compensate a consistent small delay on a clear pulse. Preserve the
// initial rest, pickups and any deliberate offset of a whole grid division.
function gridOffset(groups, beatsPerSecond) {
  const offsets = [];
  for (const group of groups) {
    if (!group.some((note) => note.amplitude >= 0.5)) continue;
    const beat =
      group[Math.floor(group.length / 2)].startTimeSeconds * beatsPerSecond;
    offsets.push(beat - Math.round(beat * 2) / 2);
  }
  if (offsets.length < 8) return 0;
  offsets.sort((a, b) => a - b);
  const median = offsets[Math.floor(offsets.length / 2)];
  if (Math.abs(median) > 0.16 || Math.abs(median) < 0.03) return 0;
  const agree = offsets.filter((offset) => Math.abs(offset - median) <= 0.06);
  const shift = median / beatsPerSecond;
  return agree.length >= offsets.length * 0.75 && Math.abs(shift) <= 0.09
    ? round(shift)
    : 0;
}

// Nearest semitone of each partial from the second through the eighth.
const partialIntervals = new Set([12, 19, 24, 28, 31, 34, 36]);

// With a full chord, multiple weak octave copies of its individual
// notes can be more prominent than a single partial. Keep isolated
// octaves and any strong, delayed or sustained upper voice.
function chordPartials(events) {
  const partials = new Set();
  for (const group of groupAttacks(events, 0.055)) {
    if (group.length < 5) continue;
    const strong = new Map(
      group.filter((n) => n.amplitude >= 0.45).map((n) => [n.pitchMidi, n]),
    );
    if (strong.size < 3) continue;
    const copies = group.filter((n) => {
      const base = strong.get(n.pitchMidi - 12);
      return (
        base &&
        n.amplitude < 0.45 &&
        base.amplitude - n.amplitude >= 0.1 &&
        n.durationSeconds <= base.durationSeconds + 0.05
      );
    });
    if (new Set(copies.map((n) => n.pitchMidi)).size >= 2)
      for (const note of copies) partials.add(note);
  }
  return partials;
}

// Keep all original detector events for re-scoring with filtering turned off.
function likelyPartial(note, index, events, partials) {
  if (note.amplitude > 0.44) return false;
  const fragment = note.amplitude <= 0.35 && note.durationSeconds <= 0.09;
  for (const direction of [-1, 1]) {
    for (let i = index + direction; events[i]; i += direction) {
      const lower = events[i];
      const lag = note.startTimeSeconds - lower.startTimeSeconds;
      if (lag < -0.05 || lag > (fragment ? 0.5 : 0.05)) break;
      const interval = note.pitchMidi - lower.pitchMidi;
      if (!partialIntervals.has(interval)) continue;
      const gap = lower.durationSeconds - lag - note.durationSeconds;
      if (
        lag <= 0.05 &&
        lower.amplitude >= 0.5 &&
        note.amplitude < 0.65 * lower.amplitude &&
        gap >= -0.04
      ) {
        if (!partials.has(lower)) partials.set(lower, new Set());
        partials.get(lower).add(interval);
        return true;
      }
      // Reverb can split a partial into a second very short event within
      // the sustain. Require a partial at the original attack as well.
      if (
        fragment &&
        lag > 0.05 &&
        lower.amplitude >= 0.6 &&
        (interval >= 24
          ? partials.has(lower)
          : partials.get(lower)?.has(interval)) &&
        note.amplitude < 0.55 * lower.amplitude &&
        gap > 0.06
      )
        return true;
    }
  }
  return false;
}

// A detector can anticipate a strong attack by one short, spurious note.
// Keep real repetitions, even quiet ones, unless the fundamental in the
// earlier window is over 40 dB below that of the following note.
function weakPreAttack(samples, early, next) {
  const delta = next.startTimeSeconds - early.startTimeSeconds;
  if (
    delta < 0.07 ||
    delta > 0.2 ||
    early.durationSeconds > 0.16 ||
    Math.abs(delta - early.durationSeconds) > 0.045 ||
    next.durationSeconds < 0.16 ||
    next.amplitude < 0.6 ||
    early.amplitude >= 0.65 ||
    early.amplitude >= 0.9 * next.amplitude
  )
    return false;
  const rate = TRANSCRIPTION_SAMPLE_RATE;
  const size = Math.floor(
    Math.min(0.11, early.durationSeconds, delta - 0.01) * rate,
  );
  const hz = 440 * 2 ** ((early.pitchMidi - 69) / 12);
  if (size * hz < 4 * rate) return false;
  const phase = (2 * Math.PI * hz) / rate;
  // Compare Hann-windowed amplitudes at the candidate pitch, not the
  // loudness of the entire chord. Never store or return the PCM.
  function level(time) {
    const start = Math.round(time * rate);
    if (start < 0 || start + size > samples.length) return NaN;
    let re = 0,
      im = 0;
    for (let i = 0; i < size; i++) {
      const v =
        samples[start + i] * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
      re += v * Math.cos(i * phase);
      im += v * Math.sin(i * phase);
    }
    return (2 * Math.hypot(re, im)) / size;
  }
  const after = level(next.startTimeSeconds);
  return after >= 0.02 && level(early.startTimeSeconds) < after * 0.01;
}

function markPreAttacks(events, samples) {
  const following = new Map();
  for (let i = events.length - 1; i >= 0; i--) {
    const note = events[i],
      next = following.get(note.pitchMidi);
    if (next && weakPreAttack(samples, note, next))
      events[i] = { ...note, weakPreAttack: true };
    following.set(note.pitchMidi, note);
  }
}

export function noteEventsToScore(events, options = {}) {
  const duration = options.duration;
  if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0))
    throw new Error("音频片段时长无效。");
  const usable = events
    .filter(
      (n) =>
        Number.isFinite(n.startTimeSeconds) &&
        Number.isFinite(n.durationSeconds) &&
        n.durationSeconds >= 0.055 &&
        Number.isInteger(n.pitchMidi) &&
        n.pitchMidi >= 21 &&
        n.pitchMidi <= 108 &&
        Number.isFinite(n.amplitude) &&
        n.amplitude >= 0.12 &&
        n.startTimeSeconds >= 0 &&
        (!duration || n.startTimeSeconds < duration),
    )
    .sort(
      (a, b) =>
        a.startTimeSeconds - b.startTimeSeconds || a.pitchMidi - b.pitchMidi,
    );
  if (!usable.length)
    throw new Error(
      "没有识别到稳定的钢琴音符。请尝试更清晰的独奏片段，或缩短选择范围。",
    );
  if (!["1/8", "1/16", undefined].includes(options.grid))
    throw new Error("量化网格只能选择八分或十六分音符。");
  if (!["piano", "melody", undefined].includes(options.mode))
    throw new Error("转谱模式无效。");
  const meter = options.meter ?? "4/4";
  if (!["4/4", "3/4", "2/4", "6/8"].includes(meter))
    throw new Error("拍号只能选择 4/4、3/4、2/4 或 6/8。");
  const manualKey = options.keySignature != null;
  if (
    manualKey &&
    (!Number.isInteger(options.keySignature) ||
      Math.abs(options.keySignature) > 7)
  )
    throw new Error("调号须为 −7 到 7 的整数。");
  if (options.pcm instanceof Float32Array) markPreAttacks(usable, options.pcm);
  const candidates =
    options.reduceOvertones === true
      ? usable.filter((note) => note.weakPreAttack !== true)
      : usable;
  const partials = new Map();
  const doubled =
    options.reduceOvertones === true ? chordPartials(candidates) : new Set();
  const selected =
    options.reduceOvertones === true
      ? candidates.filter(
          (note, i) =>
            !doubled.has(note) && !likelyPartial(note, i, candidates, partials),
        )
      : candidates;
  const estimate = estimateTempo(selected);
  const requestedTempo = Number(options.tempo || 0);
  if (
    requestedTempo !== 0 &&
    (!Number.isFinite(requestedTempo) ||
      requestedTempo < 20 ||
      requestedTempo > 240)
  )
    throw new Error("速度须为 20–240 BPM，或使用自动估计。");
  const tempo = requestedTempo || estimate.tempo;
  const beatsPerSecond = tempo / 60;
  const clipBeats =
    duration === undefined ? Infinity : duration * beatsPerSecond;
  if (clipBeats < 0.25 - 1e-9)
    throw new Error("当前速度下片段不足一个十六分音符，请延长选区或提高速度。");
  const step = options.grid === "1/8" && clipBeats >= 0.5 - 1e-9 ? 0.5 : 0.25;
  const grid = step === 0.5 ? "1/8" : "1/16";
  const attacks = groupAttacks(selected);
  const onsetOffsetSeconds = gridOffset(attacks, beatsPerSecond);
  const snap = (seconds) =>
    Math.max(
      0,
      Math.round(((seconds - onsetOffsetSeconds) * beatsPerSecond) / step) *
        step,
    );
  // Never place a new attack on the right edge of the selected interval.
  const lastBeat = Math.floor((clipBeats + 1e-9) / step) * step;
  const unique = new Map();
  let longNoteClipped = false;
  for (const group of attacks) {
    const onset = group[Math.floor(group.length / 2)].startTimeSeconds;
    // A note already sounding at the clip boundary has no leading rest.
    const beat =
      group[0].startTimeSeconds === 0
        ? 0
        : Math.min(lastBeat - step, snap(onset));
    for (const event of group) {
      const stop = Math.min(
        lastBeat,
        snap(event.startTimeSeconds + event.durationSeconds),
      );
      if (stop - beat > 256) longNoteClipped = true;
      const key = `${beat}:${event.pitchMidi}`;
      const note = {
        id: `audio-note-${unique.size}`,
        beat,
        duration: clamp(stop - beat, step, 256),
        midi: event.pitchMidi,
        hand: event.pitchMidi < 60 ? "left" : "right",
        velocity: round(clamp(event.amplitude, 0.15, 1)),
      };
      const previous = unique.get(key);
      if (previous) {
        previous.duration = Math.max(previous.duration, note.duration);
        previous.velocity = Math.max(previous.velocity, note.velocity);
      } else unique.set(key, note);
    }
  }
  let notes = [...unique.values()].sort(
    (a, b) => a.beat - b.beat || a.midi - b.midi,
  );
  if (options.mode === "melody") {
    const byOnset = new Map();
    for (const note of notes) {
      const previous = byOnset.get(note.beat);
      // Avoid choosing a faint overtone over its much stronger fundamental.
      if (
        !previous ||
        !(
          [12, 19, 24].includes(note.midi - previous.midi) &&
          note.velocity < previous.velocity / 2
        )
      )
        byOnset.set(note.beat, note);
    }
    notes = [...byOnset.values()].sort((a, b) => a.beat - b.beat);
    notes.forEach((note, index) => {
      const next = notes[index + 1];
      if (next) note.duration = Math.min(note.duration, next.beat - note.beat);
      note.hand = "right";
    });
  }
  // Repeated attacks of the same key cannot overlap after quantization.
  const lastPitch = new Map();
  for (const note of notes) {
    const previous = lastPitch.get(note.midi);
    if (previous && previous.beat + previous.duration > note.beat)
      previous.duration = round(note.beat - previous.beat);
    lastPitch.set(note.midi, note);
  }
  if (notes.length > 10000)
    throw new Error("识别结果超过 10000 个音符，请缩短片段后再试。");
  const key = estimateKeySignature(
    notes.map((note) => ({
      pitchMidi: note.midi,
      durationSeconds: note.duration / beatsPerSecond,
      amplitude: note.velocity,
    })),
  );
  const keySignature = manualKey ? options.keySignature : key.keySignature;
  const keyEstimated = !manualKey && key.confidence > 0;
  const keyLabel = manualKey
    ? "使用指定调号"
    : keyEstimated
      ? "调号按音高分布估计"
      : "调号依据不足，暂用无升降号";
  const warnings = [
    "这是对原音频的自动转写；复杂和弦、踏板、混响和人声可能造成漏音、错音或多余音符，请对照原音频校对。",
    `拍号${options.meter ? "设为" : "暂设"} ${meter}；${keyLabel}，节奏已量化到${step === 0.5 ? "八分" : "十六分"}音符。`,
    options.mode === "melody"
      ? "主旋律模式优先保留每次起音的最高音，略过疑似泛音；请对照原音频核对旋律。"
      : "左右手按中央 C 的音区启发式划分，并非真实指法或演奏分手。",
  ];
  if (!requestedTempo)
    warnings.push(
      `速度估计为 ${tempo} BPM；${estimate.reason}，可手动设置后重新转谱。`,
    );
  if (options.grid === "1/8" && grid === "1/16")
    warnings.push("片段不足一个八分音符，已使用十六分音符网格。");
  if (selected.length < usable.length)
    warnings.push(
      `已略去 ${usable.length - selected.length} 个疑似误音，请留意较轻的八度音和重复音。`,
    );
  if (longNoteClipped)
    warnings.push("单音时值超过 256 拍，已截短，请核对长音。");
  const score = validateScore({
    version: 1,
    id:
      options.id ||
      `audio-${globalThis.crypto?.randomUUID?.() || Date.now().toString(36)}`,
    title: options.title || "音频钢琴转谱",
    composer: "",
    tempo,
    timeSignature: meter.split("/").map(Number),
    keySignature,
    ...(keyEstimated && { mode: key.minor ? "minor" : "major" }),
    source: {
      kind: "audio-transcription",
      label: "用户音频 · 自动转谱，需校对",
    },
    notes,
    durationBeats: Math.max(...notes.map((n) => round(n.beat + n.duration))),
  });
  return {
    score,
    warnings,
    ...(options.returnEvents === true && {
      events: usable.map(
        ({
          pitchMidi,
          startTimeSeconds,
          durationSeconds,
          amplitude,
          weakPreAttack,
        }) => ({
          pitchMidi,
          startTimeSeconds,
          durationSeconds,
          amplitude,
          ...(weakPreAttack === true && { weakPreAttack: true }),
        }),
      ),
    }),
    analysis: {
      duration,
      tempo,
      meter,
      keySignature,
      keyEstimated,
      keyConfidence: key.confidence,
      grid,
      mode: options.mode || "piano",
      noteCount: notes.length,
      detectedNoteCount: usable.length,
      reducedOvertones: candidates.length - selected.length,
      reducedPreAttacks: usable.length - candidates.length,
      onsetOffsetSeconds,
      tempoEstimated: !requestedTempo,
      tempoConfidence: estimate.confidence,
      startSeconds: options.startSeconds || 0,
      endSeconds: (options.startSeconds || 0) + (duration || 0),
      engine: options.engine || `Spotify Basic Pitch ${BASIC_PITCH_VERSION}`,
    },
  };
}

async function verifiedModelArtifacts(modelUrl, signal, onProgress) {
  const base = new URL(".", modelUrl);
  if (globalThis.location?.origin && base.origin !== globalThis.location.origin)
    throw new Error("模型必须从本应用本地资源加载。");
  const read = async (name) => {
    const response = await fetch(new URL(name, base), { signal });
    if (!response.ok)
      throw new Error("本地转谱模型尚未准备好，请重新启动应用完成资源准备。");
    const bytes = await response.arrayBuffer();
    if (!globalThis.crypto?.subtle)
      throw new Error(
        "转谱模型校验需要安全浏览器环境，请通过 localhost 或 HTTPS 打开应用。",
      );
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    const hash = Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    if (hash !== MODEL_SHA256[name])
      throw new Error("本地音频转谱模型校验失败，请重新准备模型资源。");
    return bytes;
  };
  const json = JSON.parse(new TextDecoder().decode(await read("model.json")));
  onProgress?.({
    stage: "model",
    progress: 0.13,
    message: "正在校验本地模型权重…",
  });
  const weights = await read("group1-shard1of1.bin");
  return {
    ...json,
    weightSpecs: json.weightsManifest.flatMap((group) => group.weights),
    weightData: weights,
  };
}

/** Real neural-network transcription; Float32Array must contain 22050 Hz mono audio. */
export async function transcribeSamples(samples, options = {}) {
  const { signal, onProgress } = options;
  abort(signal);
  const onsetThreshold = Number(options.onsetThreshold ?? 0.5);
  const frameThreshold = Number(options.frameThreshold ?? 0.3);
  if (
    ![onsetThreshold, frameThreshold].every(
      (value) => Number.isFinite(value) && value >= 0.1 && value <= 0.9,
    )
  ) {
    throw new Error("识别阈值须为 0.10–0.90。");
  }
  if (
    !(samples instanceof Float32Array) ||
    samples.length <
      Math.round(TRANSCRIPTION_SAMPLE_RATE * MIN_TRANSCRIPTION_SECONDS) ||
    samples.length > TRANSCRIPTION_SAMPLE_RATE * MAX_TRANSCRIPTION_SECONDS + 1
  )
    throw new Error("转谱音频须为 0.25–120 秒的 22050 Hz 单声道数据。");
  const sampleDuration = samples.length / TRANSCRIPTION_SAMPLE_RATE;
  // Preserve the selected interval when resampling rounds to a whole sample.
  const duration =
    options.duration ?? Math.min(sampleDuration, MAX_TRANSCRIPTION_SECONDS);
  if (
    !Number.isFinite(duration) ||
    duration < MIN_TRANSCRIPTION_SECONDS - 1e-9 ||
    duration > MAX_TRANSCRIPTION_SECONDS + 1e-9 ||
    Math.abs(duration - sampleDuration) > 1 / TRANSCRIPTION_SAMPLE_RATE + 1e-9
  )
    throw new Error("选区时长与音频采样数据不一致，请重新选择片段。");
  let peak = 0,
    sum = 0;
  for (const value of samples) {
    if (!Number.isFinite(value)) throw new Error("音频采样数据含无效数值。");
    peak = Math.max(peak, Math.abs(value));
    sum += value * value;
  }
  if (peak < 0.0001 || Math.sqrt(sum / samples.length) < 0.00003)
    throw new Error("这个片段接近静音，无法识别出乐谱。");
  const tfNamespace = await import("@tensorflow/tfjs");
  const tf = tfNamespace.tensor ? tfNamespace : tfNamespace.default;
  let backend = options.backend || "wasm";
  if (backend === "wasm") {
    try {
      const wasm = await import("@tensorflow/tfjs-backend-wasm");
      wasm.setWasmPaths(
        options.wasmPath ||
          new URL(
            ".",
            options.modelUrl ||
              `${globalThis.location.origin}/models/basic-pitch/model.json`,
          ).href,
      );
      if (!(await tf.setBackend("wasm")))
        throw new Error("WASM backend unavailable");
      await tf.ready();
    } catch {
      backend = "cpu";
      onProgress?.({
        stage: "model",
        progress: 0.1,
        message: "当前设备使用本地 CPU 识别，处理时间可能较长…",
      });
    }
  }
  if (backend !== "wasm") await tf.setBackend(backend);
  await tf.ready();
  abort(signal);
  onProgress?.({
    stage: "model",
    progress: 0.11,
    message: "正在加载本地 Basic Pitch 音符识别模型…",
  });
  const artifacts =
    options.modelArtifacts ||
    (!options.model
      ? await verifiedModelArtifacts(options.modelUrl, signal, onProgress)
      : null);
  const wasmFailure = (error) =>
    tf.getBackend() === "wasm" &&
    error.name !== "AbortError" &&
    /kernel|dtype|not implemented|unsupported|wasm|memory access|unreachable/i.test(
      error.message,
    );
  const fallbackCPU = async (error) => {
    console.debug(
      "[音频转谱] WASM compatibility fallback:",
      error.stack || error.message,
    );
    onProgress?.({
      stage: "model",
      progress: 0.16,
      message: "设备加速器不支持此模型运算，正在改用本地 CPU…",
    });
    await tf.setBackend("cpu");
    await tf.ready();
  };
  const loadModel = async () => {
    const candidate = new tf.GraphModel(tf.io.fromMemory(artifacts));
    try {
      await candidate.load();
      return candidate;
    } catch (error) {
      try {
        candidate.dispose();
      } catch {
        /* partially loaded graph */
      }
      throw error;
    }
  };
  let model = options.model;
  if (!model) {
    try {
      model = await loadModel();
    } catch (error) {
      if (!wasmFailure(error)) throw error;
      abort(signal);
      await fallbackCPU(error);
      model = await loadModel();
    }
  }
  const packageNamespace = await import("@spotify/basic-pitch");
  const { BasicPitch, outputToNotesPoly } = packageNamespace.BasicPitch
    ? packageNamespace
    : packageNamespace.default;
  const predictor = new BasicPitch(Promise.resolve(model));
  const frames = [],
    onsets = [];
  // Basic Pitch 1.0.1 keeps 142 frames per overlapping window. Rounding
  // to 86 frames/second across the whole clip cuts off its last ~0.8 s
  // at 120 s. Anchor each window to its actual sample offset instead.
  const frameSamples = 256;
  const windowSamples = TRANSCRIPTION_SAMPLE_RATE * 2 - frameSamples;
  const leadingSamples = 15 * frameSamples;
  const hopSamples = windowSamples - 2 * leadingSamples;
  const framesPerHop = Math.ceil(hopSamples / frameSamples);
  const frameTime = (frame) =>
    Math.min(
      duration,
      (Math.floor(frame / framesPerHop) * hopSamples +
        (frame % framesPerHop) * frameSamples) /
        TRANSCRIPTION_SAMPLE_RATE,
    );
  const evaluate = async () => {
    const count = Math.ceil(samples.length / hopSamples);
    const packed = new Float32Array(windowSamples);
    for (let window = 0; window < count; window++) {
      abort(signal);
      const start = window * hopSamples;
      const origin = start - leadingSamples;
      const first = Math.max(0, origin);
      packed.fill(0);
      packed.set(
        samples.subarray(first, origin + windowSamples),
        first - origin,
      );
      // Scope one window, including unused pitch contours, at a time. Supplying
      // typed float32 padding also avoids TFJS 3.21's WASM Fill dtype error.
      tf.engine().startScope();
      try {
        const input = tf.tensor3d(packed, [1, windowSamples, 1], "float32");
        const [activations, attacks] = await predictor.evaluateSingleFrame(
          input,
          0,
        );
        const rows = predictor.unwrapOutput(activations);
        const hits = predictor.unwrapOutput(attacks);
        if (rows.shape[0] !== framesPerHop || hits.shape[0] !== framesPerHop)
          throw new Error("音频模型的时间分辨率不匹配，请更新模型资源。");
        const needed = Math.min(
          framesPerHop,
          Math.ceil((samples.length - start) / frameSamples),
        );
        frames.push(...(await rows.array()).slice(0, needed));
        onsets.push(...(await hits.array()).slice(0, needed));
      } finally {
        tf.engine().endScope();
      }
      const p = (window + 1) / count;
      onProgress?.({
        stage: "inference",
        progress: 0.18 + p * 0.67,
        message: `本地识别音符 ${Math.round(p * 100)}% · ${tf.getBackend().toUpperCase()}`,
      });
    }
  };
  try {
    try {
      await evaluate();
    } catch (error) {
      if (!wasmFailure(error)) throw error;
      abort(signal);
      frames.length = 0;
      onsets.length = 0;
      await fallbackCPU(error);
      await evaluate();
    }
    abort(signal);
    onProgress?.({
      stage: "notation",
      progress: 0.9,
      message: "正在提取和弦、量化节奏并生成钢琴谱…",
    });
    const noteEvents = outputToNotesPoly(
      frames,
      onsets,
      onsetThreshold,
      frameThreshold,
      5,
      true,
      // The model already spans MIDI 21–108. Basic Pitch's frequency cap
      // clears its upper bound inclusively, dropping C8 at 4186.1 Hz.
      null,
      null,
      true,
    ).map(({ startFrame, durationFrames, pitchMidi, amplitude }) => {
      const startTimeSeconds = frameTime(startFrame);
      return {
        pitchMidi,
        amplitude,
        startTimeSeconds,
        durationSeconds:
          frameTime(startFrame + durationFrames) - startTimeSeconds,
      };
    });
    const result = noteEventsToScore(noteEvents, {
      ...options,
      pcm: samples,
      duration,
      engine: `Spotify Basic Pitch ${BASIC_PITCH_VERSION} · TensorFlow.js ${tf.getBackend().toUpperCase()} · 本地多音识别`,
    });
    onProgress?.({
      stage: "done",
      progress: 1,
      message: `已识别 ${result.score.notes.length} 个音符，等待校对。`,
    });
    return result;
  } finally {
    if (!options.model) model.dispose();
  }
}
