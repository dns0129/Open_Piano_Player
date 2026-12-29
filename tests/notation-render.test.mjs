import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { Element, Articulation } from "vexflow";
import { fontsReady, renderNotation } from "../src/notation.js";

test("the numbered playhead crosses the glyph center at each triplet onset", () => {
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 800 });
    renderer = renderNotation(
      host,
      {
        tempo: 63,
        timeSignature: [4, 4],
        keySignature: 0,
        durationBeats: 4,
        notes: [0, 1, 2].map((i) => ({
          id: `note-${i}`,
          beat: i / 3,
          duration: 1 / 3,
          midi: 60 + i,
          hand: "right",
        })),
      },
      { mode: "numbered", autoScroll: false, showFingering: false },
    );
    const cursor = host.querySelector(".notation-cursor");
    const note = host.querySelector('[data-note-ids="note-1"]');
    const center = Number(note.nextElementSibling.getAttribute("x"));
    renderer.setBeat(1 / 3 - 0.002);
    assert.ok(!note.classList.contains("is-active"));
    assert.ok(Number(cursor.getAttribute("x1")) < center);
    renderer.setBeat(1 / 3);
    assert.ok(note.classList.contains("is-active"));
    assert.ok(Math.abs(Number(cursor.getAttribute("x1")) - center) < 0.01);
    renderer.setBeat(2 / 3);
    assert.ok(!note.classList.contains("is-active"));
  } finally {
    renderer?.destroy();
    Object.assign(globalThis, saved);
    dom.window.close();
  }
});

test("multi-note chord ties at both system boundaries render without dropping either staff", async () => {
  await fontsReady;
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const savedError = console.error,
    errors = [],
    measurementCanvas = Element.getTextMeasurementCanvas();
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      font: "",
      measureText: (text) => ({
        width: String(text).length * 8,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    });
    Element.setTextMeasurementCanvas(document.createElement("canvas"));
    console.error = (...args) => errors.push(args);
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 360 });
    const score = {
      tempo: 90,
      timeSignature: [4, 4],
      keySignature: 7,
      durationBeats: 8,
      notes: [
        ...[61, 65, 68].map((midi) => ({
          id: `right-${midi}`,
          beat: 0,
          duration: 8,
          midi,
          hand: "right",
        })),
        ...[37, 41].map((midi) => ({
          id: `left-${midi}`,
          beat: 0,
          duration: 8,
          midi,
          hand: "left",
        })),
      ],
    };
    renderer = renderNotation(host, score, {
      mode: "staff",
      autoScroll: false,
    });
    assert.equal(
      host.querySelectorAll(".notation-error").length,
      0,
      errors.map((args) => args.map(String).join(" ")).join("\n"),
    );
    assert.equal(host.querySelectorAll(".notation-system svg").length, 2);
    assert.equal(
      host.querySelectorAll(".notation-hit").length,
      4,
      "both hands keep their seek targets in both systems",
    );
  } finally {
    renderer?.destroy();
    console.error = savedError;
    Element.setTextMeasurementCanvas(measurementCanvas);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    dom.window.close();
  }
});

test("piano roll preserves exact triplet and independent overlap timing and seeks an individual note", () => {
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  let renderer, selected;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    const score = {
      tempo: 90,
      timeSignature: [4, 4],
      keySignature: 0,
      durationBeats: 4,
      notes: [
        { id: "r", midi: 72, beat: 1 / 3, duration: 1 / 3, hand: "right" },
        { id: "l", midi: 48, beat: 0, duration: 4, hand: "left" },
      ],
    };
    const host = document.querySelector("#host");
    renderer = renderNotation(host, score, {
      mode: "roll",
      autoScroll: false,
      onSelectNotes: (ids) => {
        selected = ids;
      },
    });
    assert.equal(host.querySelectorAll(".notation-error").length, 0);
    assert.equal(host.querySelectorAll(".notation-roll-note").length, 2);
    const r = host.querySelector('[data-note-id="r"]');
    assert.equal(Number(r.dataset.start), 1 / 3);
    assert.equal(Number(r.dataset.duration), 1 / 3);
    assert.equal(Number(r.dataset.midi), 72);
    r.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.deepEqual(selected, ["r"]);
    renderer.setBeat(0.5);
    assert.ok(r.classList.contains("is-active"));
  } finally {
    renderer?.destroy();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
    dom.window.close();
  }
});

test("effects engrave on both written formats; the roll shows actual ornament pitches and arpeggio offsets", () => {
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  let renderer;
  const canvas = Element.getTextMeasurementCanvas();
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      font: "",
      measureText: (text) => ({
        width: String(text).length * 8,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    });
    Element.setTextMeasurementCanvas(document.createElement("canvas"));
    const score = {
      tempo: 90,
      timeSignature: [4, 4],
      keySignature: 0,
      durationBeats: 8,
      notes: [
        {
          id: "a",
          beat: 0,
          duration: 1,
          midi: 60,
          hand: "right",
          dynamic: "p",
          accent: "accent",
          articulation: "tenuto",
          tieTo: "b",
        },
        { id: "b", beat: 1, duration: 1, midi: 60, hand: "right" },
        {
          id: "tr",
          beat: 2,
          duration: 1,
          midi: 64,
          hand: "right",
          ornament: "trill",
          ornamentInterval: 2,
        },
        {
          id: "mo",
          beat: 3,
          duration: 1,
          midi: 64,
          hand: "right",
          ornament: "mordent-lower",
          ornamentInterval: 1,
        },
        ...[60, 64, 67].map((midi, i) => ({
          id: `arp${i}`,
          beat: 4,
          duration: 1,
          midi,
          hand: "right",
          arpeggio: "up",
        })),
      ],
    };
    const host = document.querySelector("#host");
    for (const mode of ["staff", "numbered"]) {
      renderer = renderNotation(host, score, { mode, autoScroll: false });
      assert.equal(
        host.querySelectorAll(".notation-error").length,
        0,
        host.textContent,
      );
      assert.ok(host.querySelectorAll(".notation-effects").length >= 3);
      if (mode === "staff") {
        assert.ok(host.querySelector(".notation-arpeggio"));
        assert.equal(host.querySelector(".notation-dynamic").textContent, "p");
      } else assert.ok(host.querySelector(".notation-tie"));
      renderer.destroy();
    }
    renderer = renderNotation(host, score, { mode: "roll", autoScroll: false });
    assert.ok(
      host.querySelector('.notation-roll-note[data-midi="66"]'),
      "the custom trill auxiliary F sharp is an actual played note",
    );
    const arp = host.querySelector('[data-note-id="arp2"]');
    assert.equal(Number(arp.dataset.start), 4.24);
    assert.equal(
      host.querySelectorAll('[data-note-id="b"]').length,
      0,
      "the tied continuation has no new attack",
    );
  } finally {
    renderer?.destroy();
    Element.setTextMeasurementCanvas(canvas);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
    dom.window.close();
  }
});

test("both written formats follow a mid-system key change and repeat the active key on the next system", async () => {
  await fontsReady;
  const dom = new JSDOM('<div id="host"></div>'),
    saved = {
      document: globalThis.document,
      window: globalThis.window,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
    };
  const canvas = Element.getTextMeasurementCanvas();
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      font: "",
      measureText: (text) => ({
        width: String(text).length * 8,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    });
    Element.setTextMeasurementCanvas(document.createElement("canvas"));
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 800 });
    const score = {
      tempo: 95,
      timeSignature: [4, 4],
      keySignature: -3,
      durationBeats: 20,
      measureMap: Array.from({ length: 5 }, (_, i) => ({
        beat: i * 4,
        duration: 4,
        ...(i === 1 ? { keySignature: 4 } : {}),
      })),
      notes: Array.from({ length: 5 }, (_, i) =>
        [70, 74].map((midi) => ({
          id: "n" + i + "_" + midi,
          midi,
          beat: i * 4,
          duration: 4,
          hand: "right",
          accent: "accent",
        })),
      ).flat(),
    };
    for (const mode of ["staff", "numbered"]) {
      renderer = renderNotation(host, score, {
        mode,
        showNoteNames: true,
        autoScroll: false,
      });
      assert.equal(
        host.querySelectorAll(".notation-error").length,
        0,
        host.textContent,
      );
      assert.deepEqual(
        [...host.querySelectorAll(".notation-measure")].map(
          (e) => e.dataset.keySignature,
        ),
        ["-3", "4", "4", "4", "4"],
      );
      assert.match(host.querySelector('[data-measure="0"]').textContent, /B♭4/);
      assert.match(host.querySelector('[data-measure="1"]').textContent, /A♯4/);
      if (mode === "staff")
        assert.equal(
          [...host.querySelectorAll("svg text")].filter(
            (t) => t.textContent === new Articulation("a>").getText(),
          ).length,
          5,
          "one printed accent per chord, while both notes retain accented playback",
        );
      if (mode === "numbered")
        assert.match(
          host.querySelector('[data-measure="1"] .notation-key-label')
            .textContent,
          /1 = C/,
        );
      renderer.destroy();
    }
  } finally {
    renderer?.destroy();
    Element.setTextMeasurementCanvas(canvas);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
    dom.window.close();
  }
});

test("paper rendering includes every offscreen system without waiting for intersections", async () => {
  await fontsReady;
  const dom = new JSDOM('<div id="host"></div>');
  const saved = Object.fromEntries(
    ["document", "window", "cancelAnimationFrame", "IntersectionObserver"].map(
      (key) => [key, globalThis[key]],
    ),
  );
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    // Never fire an intersection: print rendering must explicitly include the end.
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 694 });
    const score = {
      tempo: 80,
      timeSignature: [4, 4],
      keySignature: 0,
      durationBeats: 160,
      notes: Array.from({ length: 40 }, (_, i) => ({
        id: `note-${i}`,
        beat: i * 4,
        duration: 4,
        midi: 60,
        hand: "right",
      })),
    };
    renderer = renderNotation(host, score, {
      mode: "numbered",
      autoScroll: false,
    });
    const count = host.querySelectorAll(".notation-system").length;
    assert.ok(count > 3);
    assert.equal(host.querySelectorAll(".notation-system > svg").length, 3);
    renderer.destroy();
    renderer = renderNotation(host, score, {
      mode: "numbered",
      autoScroll: false,
      renderAll: true,
    });
    assert.equal(host.querySelectorAll(".notation-system > svg").length, count);
    assert.equal(
      host.querySelector(".notation-system:last-child").dataset.lastMeasure,
      "39",
    );
    assert.equal(host.querySelectorAll(".notation-error").length, 0);
  } finally {
    renderer?.destroy();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    dom.window.close();
  }
});

test("extended glyphs, rests, compound duplets, nested tuplets and real imported passages engrave in both formats", async () => {
  await fontsReady;
  const { readFile } = await import("node:fs/promises");
  const dom = new JSDOM('<div id="host"></div>'),
    saved = {
      document: globalThis.document,
      window: globalThis.window,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
    },
    canvas = Element.getTextMeasurementCanvas();
  let renderer;
  const errors = [],
    priorError = console.error;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      font: "",
      measureText: (t) => ({
        width: String(t).length * 8,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    });
    Element.setTextMeasurementCanvas(document.createElement("canvas"));
    console.error = (...e) => errors.push(e.join(" "));
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 1100 });
    const fixtures = [];
    for (const n of [3, 5, 7, 9, 11, 13])
      fixtures.push({
        id: "group" + n,
        tempo: 90,
        timeSignature: [1, 4],
        durationBeats: 1,
        notes: Array.from({ length: n }, (_, i) => ({
          id: "n" + i,
          beat: i / n,
          duration: 1 / n,
          midi: 60 + (i % 7),
          hand: "right",
        })),
      });
    fixtures.push({
      id: "nested",
      tempo: 90,
      timeSignature: [1, 4],
      durationBeats: 1,
      notes: Array.from({ length: 9 }, (_, i) => ({
        id: "n" + i,
        beat: i / 9,
        duration: 1 / 9,
        midi: 60 + (i % 7),
        hand: "right",
        rhythm: {
          type: "16th",
          dots: 0,
          tuplets: [
            { actual: 3, normal: 2, group: "outer" },
            { actual: 3, normal: 2, group: "inner" + Math.floor(i / 3) },
          ],
        },
      })),
    });
    fixtures.push({
      id: "duplet",
      tempo: 90,
      timeSignature: [6, 8],
      durationBeats: 3,
      notes: Array.from({ length: 4 }, (_, i) => ({
        id: "d" + i,
        beat: i * 0.75,
        duration: 0.75,
        midi: 60 + i,
        hand: "right",
        rhythm: {
          type: "eighth",
          dots: 0,
          tuplets: [{ actual: 2, normal: 3 }],
        },
      })),
    });
    for (const duration of [8, 7, 3.5, 1.875, 0.109375, 0.015625])
      fixtures.push({
        id: "duration" + duration,
        tempo: 90,
        timeSignature: [4, 4],
        durationBeats: duration,
        notes: [{ id: "a", beat: 0, duration, midi: 60, hand: "right" }],
      });
    for (const [id, measure] of [
      ["intermediate-beethoven-op27-2-m1", 0],
      ["intermediate-beethoven-op13-m2", 20],
      ["beginner-schumann-op68-18", 0],
      ["intermediate-beethoven-op49-1-m2", 3],
    ]) {
      const { score } = JSON.parse(
        await readFile(
          new URL(
            "../public/cloud-library/scores/" + id + ".json",
            import.meta.url,
          ),
        ),
      );
      const { scoreMeasureBounds } = await import("../lib/score.mjs");
      const { start, end, length, timeSignature } = scoreMeasureBounds(
        score,
        measure,
      );
      fixtures.push({
        ...score,
        id,
        timeSignature,
        measureMap: [{ beat: 0, duration: length, timeSignature }],
        durationBeats: length,
        notes: score.notes
          .filter((n) => n.beat < end && n.beat + n.duration > start)
          .map((n) => ({
            ...n,
            beat: Math.max(0, n.beat - start),
            duration:
              Math.min(end, n.beat + n.duration) - Math.max(start, n.beat),
          })),
        rests: [],
      });
    }
    for (const fixture of fixtures)
      for (const mode of ["staff", "numbered"]) {
        renderer = renderNotation(host, fixture, {
          mode,
          autoScroll: false,
          renderAll: true,
        });
        assert.equal(
          host.querySelectorAll(".notation-error").length,
          0,
          fixture.id + " " + mode + " " + errors.join("\n"),
        );
        const ids = new Set(
          [...host.querySelectorAll(".notation-hit")].flatMap((el) =>
            el.dataset.noteIds.split(" "),
          ),
        );
        for (const note of fixture.notes)
          assert.ok(ids.has(note.id), fixture.id + " lost " + note.id);
        if (fixture.id === "duplet" && mode === "numbered")
          assert.match(
            host.querySelector(".notation-tuplet").textContent,
            /2:3/,
          );
        if (fixture.id === "nested" && mode === "numbered")
          assert.equal(host.querySelectorAll(".notation-tuplet").length, 4);
        renderer.destroy();
      }
    assert.deepEqual(errors, []);
  } finally {
    renderer?.destroy();
    console.error = priorError;
    Element.setTextMeasurementCanvas(canvas);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
    dom.window.close();
  }
});

test("revision markers identify changed and uncertain bars in all three notation views and escape descriptions", async () => {
  await fontsReady;
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const measurementCanvas = Element.getTextMeasurementCanvas();
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      font: "",
      measureText: (text) => ({
        width: String(text).length * 8,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    });
    Element.setTextMeasurementCanvas(document.createElement("canvas"));
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 720 });
    const score = {
      tempo: 80,
      timeSignature: [4, 4],
      keySignature: 0,
      durationBeats: 12,
      notes: [
        { id: "r", beat: 0, duration: 12, midi: 60, hand: "right" },
        { id: "l", beat: 0, duration: 12, midi: 48, hand: "left" },
      ],
      measureMap: [
        {
          beat: 0,
          duration: 4,
          timeSignature: [4, 4],
          revision: {
            changed: true,
            uncertain: true,
            summary: "<script>unsafe</script>半拍修订",
          },
        },
        {
          beat: 4,
          duration: 4,
          timeSignature: [4, 4],
          revision: {
            missingSource: true,
            uncertain: true,
            summary: "来源缺失，静音仅占位",
          },
        },
        { beat: 8, duration: 4, timeSignature: [4, 4] },
      ],
    };
    for (const mode of ["staff", "numbered", "roll"]) {
      renderer = renderNotation(host, score, { mode, autoScroll: false });
      const mark = host.querySelector(".notation-revision-mark");
      assert(mark, mode);
      assert.equal(mark.childNodes[0].textContent, "修订·待核");
      assert.match(mark.getAttribute("aria-label"), /第1小节/);
      assert.equal(host.querySelectorAll("script").length, 0);
      assert.equal(host.querySelectorAll(".notation-revision-mark").length, 2);
      assert.match(
        host.querySelectorAll(".notation-revision-mark")[1].textContent,
        /缺谱·待核/,
      );
      renderer.destroy();
      renderer = null;
    }
  } finally {
    renderer?.destroy();
    Element.setTextMeasurementCanvas(measurementCanvas);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    dom.window.close();
  }
});

test("numbered rendering uses fixed do and repeats key and chromatic accidentals on every note", () => {
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 800 });
    for (const fixture of [
      {
        keySignature: 1,
        mode: "major",
        pitches: [
          ["G", 0, 67],
          ["F", 1, 66],
          ["F", 1, 66],
          ["F", 0, 65],
        ],
        expected: ["5", "4", "♯", "4", "♯", "4"],
      },
      {
        keySignature: -1,
        mode: "minor",
        pitches: [
          ["B", -1, 70],
          ["B", -1, 70],
          ["C", 1, 61],
          ["D", -1, 61],
        ],
        expected: ["7", "♭", "7", "♭", "1", "♯", "2", "♭"],
      },
      {
        keySignature: 0,
        mode: "minor",
        pitches: [
          ["G", 1, 68],
          ["F", 2, 67],
          ["B", -2, 69],
          ["A", 0, 69],
        ],
        expected: ["5", "♯", "4", "𝄪", "7", "𝄫", "6"],
      },
    ]) {
      const score = {
        tempo: 90,
        timeSignature: [4, 4],
        durationBeats: 4,
        keySignature: fixture.keySignature,
        mode: fixture.mode,
        notes: fixture.pitches.map(([step, alter, midi], beat) => ({
          id: `n${beat}`,
          beat,
          midi,
          duration: 1,
          hand: "right",
          pitch: { step, alter, octave: 4, provenance: "source" },
        })),
      };
      renderer = renderNotation(host, score, {
        mode: "numbered",
        autoScroll: false,
        showFingering: false,
      });
      assert.deepEqual(
        [...host.querySelectorAll(".notation-pitch:not(.notation-rest)")]
          .map((el) => el.textContent)
          .filter((text) => text !== "—"),
        fixture.expected,
      );
      assert.match(
        host.querySelector(".notation-help").textContent,
        /固定唱名/,
      );
      assert.doesNotMatch(host.textContent, /以 6 为小调主音/);
      assert.ok(
        [...host.querySelectorAll(".notation-key-label")].every(
          (el) => el.textContent === "1 = C",
        ),
      );
      renderer.destroy();
    }
  } finally {
    renderer?.destroy();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    dom.window.close();
  }
});

test("rehearsal and words render as safe measure headers in staff, numbered and roll views", async () => {
  await fontsReady;
  const dom = new JSDOM('<div id="host"></div>');
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const canvas = Element.getTextMeasurementCanvas();
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      font: "",
      measureText: (text) => ({
        width: String(text).length * 8,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      }),
    });
    Element.setTextMeasurementCanvas(document.createElement("canvas"));
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 800 });
    const score = {
      tempo: 61,
      timeSignature: [4, 4],
      keySignature: 2,
      durationBeats: 8,
      notes: [{ id: "r", midi: 69, beat: 0, duration: 8, hand: "right" }],
      directions: [
        { type: "words", text: "自由速度 <script>", beat: 0, staff: 1 },
        { type: "rehearsal", text: "副歌", beat: 4, staff: 1 },
      ],
    };
    for (const mode of ["staff", "numbered", "roll"]) {
      const renderer = renderNotation(host, score, { mode, autoScroll: false });
      try {
        assert.equal(host.querySelectorAll(".notation-error").length, 0);
        assert.equal(host.querySelectorAll(".notation-direction").length, 2);
        assert.equal(
          host.querySelector(".notation-direction").getAttribute("aria-label"),
          "自由速度 <script>",
        );
        assert.equal(host.querySelectorAll("script").length, 0);
        assert.equal(
          host
            .querySelector('[data-measure="1"] .notation-direction')
            .getAttribute("data-beat"),
          "4",
        );
      } finally {
        renderer.destroy();
        host.replaceChildren();
      }
    }
  } finally {
    Element.setTextMeasurementCanvas(canvas);
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
    dom.window.close();
  }
});
test("phone-sized numbered transcriptions omit empty hands and reserve room between dots, beams, fingerings and adjacent taps", () => {
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 350 });
    const score = {
      source: { kind: "audio-transcription" },
      tempo: 96,
      keySignature: 0,
      timeSignature: [4, 4],
      durationBeats: 4,
      notes: [60, 64, 67].map((midi, i) => ({
        id: "chord" + i,
        beat: 0,
        duration: 1,
        midi,
        hand: "right",
      })),
    };
    const draw = (notes, options = {}) => {
      renderer?.destroy();
      renderer = renderNotation(
        host,
        { ...score, notes },
        {
          mode: "numbered",
          autoScroll: false,
          showFingering: false,
          ...options,
        },
      );
      return Array.from(host.querySelectorAll(".notation-row-label")).map(
        (el) => el.textContent,
      );
    };
    const read = (node, key) => Number(node.getAttribute(key));
    assert.deepEqual(draw(score.notes), ["右手"]);
    const pitches = () =>
      Array.from(
        host.querySelectorAll(
          'text.notation-pitch:not(.notation-rest)[text-anchor="middle"]',
        ),
      ).filter((node) => /^[1-7]$/.test(node.textContent));
    const steps = pitches().map((el) => read(el, "y"));
    assert.equal(steps.length, 3);
    assert.equal(steps[0] - steps[1], 30);
    assert.equal(steps[1] - steps[2], 30);
    const low = score.notes.slice(0, 2).map((note, i) => ({
      ...note,
      midi: i ? 36 : 24,
      hand: "left",
      duration: 0.25,
    }));
    assert.deepEqual(
      draw(low, {
        showFingering: true,
        fingerings: new Map([["chord0", { source: "written", finger: 5 }]]),
      }),
      ["左手"],
    );
    const lowerY = read(pitches()[0], "y"),
      upperY = read(pitches()[1], "y");
    const dots = Array.from(host.querySelectorAll('circle[r="1.45"]')).map(
      (dot) => read(dot, "cy"),
    );
    assert.ok(
      dots.includes(upperY + 15) && dots.includes(upperY + 20),
      "two low dots remain below the two beams",
    );
    assert.ok(
      upperY + 20 < read(host.querySelector(".notation-fingering"), "y") - 10,
    );
    assert.ok(lowerY - upperY > 45);
    const run = [60, 61, 62, 64].map((midi, i) => ({
      beat: i * 0.25,
      duration: 0.25,
      id: "run" + i,
      hand: "right",
      midi,
    }));
    let sought;
    assert.deepEqual(
      draw(run, {
        onSeek: (beat) => {
          sought = beat;
        },
      }),
      ["旋律"],
    );
    const targets = [...host.querySelectorAll(".notation-hit")];
    for (let i = 0; i < targets.length; i++) {
      const x = read(targets[i], "x"),
        width = read(targets[i], "width");
      assert.ok(width > 0);
      if (i + 1 < targets.length)
        assert.ok(Math.abs(x + width - read(targets[i + 1], "x")) < 0.001);
    }
    targets[1].dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Enter" }),
    );
    assert.equal(sought, 0.25);
    const both = draw([...run, { ...low[0], beat: 0.25, id: "bass" }]);
    assert.deepEqual(both, ["右手", "左手"]);
    assert.equal(
      read(
        host.querySelector('[data-note-ids="bass"]').nextElementSibling,
        "x",
      ),
      read(
        host.querySelector('[data-note-ids="run1"]').nextElementSibling,
        "x",
      ),
    );
    const glyphs = () =>
      [...host.querySelectorAll('.notation-pitch[text-anchor="middle"]')]
        .map((n) => n.textContent)
        .join("");
    draw([{ ...score.notes[0], duration: 3 }]);
    assert.equal(
      glyphs(),
      "1——0",
      "a three-beat note occupies three written beats",
    );
    assert.equal(host.querySelectorAll(".notation-duration-dot").length, 0);
    draw([{ ...score.notes[0], duration: 1.5 }]);
    assert.equal(
      host.querySelectorAll(".notation-duration-dot:not(.notation-rest)")
        .length > 0,
      true,
    );
    score.durationBeats = 8;
    draw([
      { ...score.notes[0], duration: 4 },
      { ...low[0], id: "lowEnd", beat: 4, duration: 2 },
    ]);
    assert.equal(
      host.querySelectorAll(".notation-rest").length,
      10,
      "the empty measures use four zeros and a half rest uses two",
    );
    assert.equal(
      [...host.querySelectorAll(".notation-rest")].every(
        (n) => n.textContent === "0",
      ),
      true,
    );
    assert.equal(
      glyphs().split("—").length - 1,
      4,
      "only pitched notes get prolongation dashes",
    );
  } finally {
    renderer?.destroy();
    Object.assign(globalThis, saved);
    dom.window.close();
  }
});
test("numbered ties stay level when a lower chord tone ends or enters under held pitches", () => {
  const dom = new JSDOM('<div id="host"></div>');
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  let renderer;
  try {
    globalThis.document = dom.window.document;
    globalThis.window = dom.window;
    globalThis.cancelAnimationFrame = () => {};
    const host = document.querySelector("#host");
    Object.defineProperty(host, "clientWidth", { value: 390 });
    const notes = [
      { id: "bottom1", midi: 60, beat: 0, duration: 0.5 },
      { id: "middle", midi: 64, beat: 0, duration: 2 },
      { id: "top", midi: 67, beat: 0, duration: 2 },
      { id: "bottom2", midi: 60, beat: 1, duration: 1 },
      { id: "regular", midi: 60, beat: 3, duration: 1 },
    ].map((n) => ({ ...n, hand: "right" }));
    renderer = renderNotation(
      host,
      {
        notes,
        tempo: 80,
        timeSignature: [4, 4],
        keySignature: 0,
        durationBeats: 4,
      },
      { mode: "numbered", showFingering: false, autoScroll: false },
    );
    const ties = Array.from(host.querySelectorAll("path.notation-tie"));
    assert.equal(ties.length, 4);
    for (const path of ties) {
      const coords = path
        .getAttribute("d")
        .split(" ")
        .filter((v) => !isNaN(Number(v)))
        .map(Number);
      assert.equal(coords[1], coords.at(-1), path.getAttribute("d"));
    }
    const base = host.querySelector(
      '[data-note-ids="regular"]',
    ).nextElementSibling;
    const held = host.querySelector('[data-beat="0.5"][data-note-ids]');
    const pitch = held.nextElementSibling;
    assert.ok(Number(pitch.getAttribute("y")) < Number(base.getAttribute("y")));
    assert.ok(Number(held.getAttribute("y")) < Number(pitch.getAttribute("y")));
    assert.ok(
      Number(held.getAttribute("y")) + Number(held.getAttribute("height")) >
        Number(pitch.getAttribute("y")),
    );
    assert.equal(host.querySelectorAll(".notation-error").length, 0);
  } finally {
    renderer?.destroy();
    Object.assign(globalThis, saved);
    dom.window.close();
  }
});
