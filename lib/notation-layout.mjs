import {
  beatsPerMeasure,
  scoreMeasureBounds,
  scoreMeasureIndex,
  scoreKeySignature,
} from "./score.mjs";

import { spellMidi } from "./pitch-spelling.mjs";
import { notationDuration } from "./notation-rhythm.mjs";
export { spellMidi } from "./pitch-spelling.mjs";
const letters = ["C", "D", "E", "F", "G", "A", "B"];

export function numberedPitch(midi, keySignature = 0, written) {
  const spelling = written
    ? {
        letter: written.step,
        accidental: written.alter,
        octave: written.octave,
      }
    : spellMidi(midi, keySignature);
  // Fixed do: the written letter sets the digit; key signatures only guide
  // spelling when source pitch metadata is absent. Show every alteration.
  return {
    degree: letters.indexOf(spelling.letter) + 1,
    octave: spelling.octave - 4,
    accidental: spelling.accidental,
  };
}

/** Quantization is for engraving only. The audio transport always uses the original events. */
export function measureSegments(score, measureIndex, hand) {
  const { start, end } = scoreMeasureBounds(score, measureIndex);
  const notes = score.notes
    .filter(
      (n) =>
        (n.staff || (n.hand === "left" ? 2 : 1)) === (hand === "left" ? 2 : 1),
    )
    .map((n) => ({
      ...n,
      start: Math.round(n.beat * 4) / 4,
      end: Math.max(
        Math.round((n.beat + n.duration) * 4) / 4,
        Math.round(n.beat * 4) / 4 + 0.25,
      ),
    }))
    .filter((n) => n.start < end - 0.0001 && n.end > start + 0.0001);
  const boundaries = [
    ...new Set([
      start,
      end,
      ...notes.flatMap((n) => [Math.max(start, n.start), Math.min(end, n.end)]),
    ]),
  ].sort((a, b) => a - b);
  const segments = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const beat = boundaries[i],
      stop = boundaries[i + 1];
    const active = notes
      .filter((n) => n.start < stop - 0.0001 && n.end > beat + 0.0001)
      .sort((a, b) => a.midi - b.midi);
    const previous = segments.at(-1);
    if (
      previous &&
      previous.notes.map((n) => n.id).join("|") ===
        active.map((n) => n.id).join("|")
    )
      previous.duration += stop - beat;
    else segments.push({ beat, duration: stop - beat, notes: active });
  }
  return segments.flatMap((segment) => {
    let remaining = segment.duration,
      beat = segment.beat;
    const output = [];
    for (const duration of [6, 4, 3, 2, 1.5, 1, 0.75, 0.5, 0.25]) {
      while (remaining >= duration - 0.00001) {
        output.push({ ...segment, beat, duration });
        remaining -= duration;
        beat += duration;
      }
    }
    return output;
  });
}

export const durationGlyph = (duration) =>
  ({
    6: ["w", 1],
    4: ["w", 0],
    3: ["h", 1],
    2: ["h", 0],
    1.5: ["q", 1],
    1: ["q", 0],
    0.75: ["8", 1],
    0.5: ["8", 0],
    0.25: ["16", 0],
  })[duration];

// Jianpu prints one column per written quarter. A dotted half spans three
// columns. Any fractional remainder is dotted only on the final column.
export function numberedDuration({ printedBeats, dots }) {
  if (printedBeats < 2) return { length: 1, dots };
  const length = Math.floor(printedBeats);
  return {
    length,
    dots: printedBeats === length ? 0 : -Math.log2(1 - (printedBeats - length)),
  };
}

// Both hands share the same columns. Rests, ties and prolongation dashes
// occupy space even when there is no new MIDI attack at that position.
export function numberedColumns(
  segments,
  keySignature,
  { compact = false } = {},
) {
  const columns = new Map();
  const tick = (beat) => Math.round(beat * 1e6);
  function reserve(beat, left, right) {
    const t = tick(beat);
    const column = columns.get(t) || { t, left: 0, right: 0 };
    column.left = Math.max(column.left, left);
    column.right = Math.max(column.right, right);
    columns.set(t, column);
  }
  for (const segment of segments) {
    const { beat, duration, notes, rhythm } = segment;
    const engraving = notationDuration(duration, rhythm);
    const { printedBeats } = engraving;
    const { length, dots } = numberedDuration(engraving);
    const accidentals = notes.some(
      (note) => numberedPitch(note.midi, keySignature, note.pitch).accidental,
    );
    const endPad = dots ? 10 + dots * 5 : 8;
    reserve(beat, accidentals ? 18 : 8, length < 2 ? endPad : 8);
    for (let k = 1; k < length; k++)
      reserve(
        beat + (k * duration) / printedBeats,
        9,
        k === length - 1 ? endPad : 9,
      );
  }
  // On a dense tablet page take space out of the gaps only. Keep full
  // clearance for each digit, accidental, duration dot and barline.
  const gap = compact ? 4 : 11;
  let x = 8;
  for (const col of [...columns.values()].sort((a, b) => a.t - b.t)) {
    col.x = x + col.left;
    x = col.x + col.right + gap;
  }
  const width = Math.max(42, x - gap + 8);
  return {
    width,
    position(beat, bar) {
      const column = columns.get(tick(beat));
      const fraction = (beat - bar.start) / bar.length;
      const extra = bar.width - bar.prefix - width;
      return (
        bar.x + bar.prefix + (column?.x ?? width * fraction) + extra * fraction
      );
    },
  };
}

/** Pack adjacent bars into continuous, justified systems. Every x is a system-local SVG coordinate. */
export function planSystems(
  score,
  availableWidth,
  mode = "staff",
  { compact = false, numberedWidth, measuresPerLine = 0 } = {},
) {
  const width = Math.max(240, Math.floor(Number(availableWidth) || 800));
  const length = beatsPerMeasure(score),
    count =
      score.measureMap?.length ||
      Math.max(1, Math.ceil(score.durationBeats / length));
  const density = Array(count).fill(1);
  const onsets = Array.from({ length: count }, () => new Set());
  for (const note of score.notes) {
    const bar = scoreMeasureIndex(score, note.beat);
    if (bar < count) onsets[bar].add(Math.round(note.beat * 1e6) / 1e6);
    const lastBar = Math.min(
      count - 1,
      scoreMeasureIndex(score, note.beat + note.duration - 0.00001),
    );
    for (let i = Math.max(0, bar); i <= lastBar; i++)
      density[i] = Math.max(density[i], onsets[i].size);
  }
  for (let i = 0; i < count; i++)
    density[i] = Math.max(density[i], onsets[i].size);
  const numbered = mode === "numbered" && numberedWidth;
  const fixed = Number.isInteger(measuresPerLine) && measuresPerLine > 0;
  const cap = fixed
    ? measuresPerLine
    : width >= 1100
      ? 5
      : width >= 780
        ? 4
        : width >= 560
          ? 3
          : width >= 390 || numbered
            ? 2
            : 1;
  const margin = numbered ? 8 : 16,
    usable = width - margin * 2;
  const systems = [];
  let index = 0;
  while (index < count) {
    const prefix =
      mode === "staff"
        ? 48 +
          Math.abs(scoreKeySignature(score, index)) * 9 +
          (index === 0 ? 24 : 0)
        : numbered
          ? 38
          : 43;
    const bars = [];
    let total = prefix;
    while (index < count && bars.length < cap) {
      const key = scoreKeySignature(score, index),
        previousKey = index ? scoreKeySignature(score, index - 1) : key;
      const keySpace =
        bars.length && key !== previousKey
          ? mode === "staff"
            ? (Math.abs(previousKey) + Math.abs(key)) * 10 + 18
            : 58
          : 0;
      // `compact` (phone-width rows) packs onsets closer, so a bar of
      // sixteenths still fits one row at a readable size.
      const ideal = numbered
        ? numberedWidth(index)
        : Math.max(
            mode === "staff" ? 115 : 120,
            density[index] * (mode === "staff" ? (compact ? 20 : 25) : 29) + 32,
          ) + keySpace;
      // In a paged score the row break is musical. Keep the space needed
      // by every onset and scale the complete system into its page slot.
      if (!fixed && bars.length && total + ideal > usable) break;
      bars.push({
        ...scoreMeasureBounds(score, index),
        index,
        weight: ideal,
        prefix: bars.length ? 0 : prefix,
      });
      total += ideal;
      index++;
    }
    const system = {
      index: systems.length,
      bars,
      firstMeasure: bars[0].index,
      lastMeasure: bars.at(-1).index,
    };
    spaceSystem(system, width, margin);
    systems.push(system);
  }
  return systems;
}

// Redistribute only the space between notes. A landscape page needs a
// wider engraving coordinate system, not vertically squeezed noteheads.
export function spaceSystem(system, width, margin) {
  const { bars } = system;
  const prefix = bars[0].prefix;
  const weights = bars.reduce((sum, b) => sum + b.weight, 0);
  system.width = Math.max(
    Math.ceil(width),
    Math.ceil(prefix + weights + margin * 2),
  );
  const musicWidth = Math.max(40, system.width - margin * 2 - prefix);
  let x = margin;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    bar.x = x;
    bar.width =
      i === bars.length - 1
        ? system.width - margin - x
        : bar.prefix + (musicWidth * bar.weight) / weights;
    x += bar.width;
    bar.endX = x;
  }
}
