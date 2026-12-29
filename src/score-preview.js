import { PianoPlayer } from "./audio.js";
import { loadPublicScore } from "./public-scores.js";
import { DEFAULT_PIANO_INSTRUMENT } from "../lib/piano-voices.mjs";

// One transport for the banner, the discovery list and the private shelf.
// Neither a late score nor an instrument finishing after cancel can start audio.
export function createScorePreview({
  change,
  frame,
  read = loadPublicScore,
  Player = PianoPlayer,
  timeoutMs = 18000,
  isGuitar = (id) => id.startsWith("guitar-"),
}) {
  let current,
    state = "idle",
    request,
    generation = 0,
    loaded;
  const position = () => frame?.(player.elapsedSeconds, player.durationSeconds);
  const player = new Player({
    onFrame: () => {
      if (state === "playing") position();
    },
    onStateChange: (next) => {
      if (next === "stopped" && state === "playing") update("idle");
      if (next === "paused" && state === "playing") update("paused");
    },
  });
  function update(next, message = "") {
    state = next;
    change({ id: current, state, message });
    if (loaded && loaded === current && ["playing", "paused"].includes(state))
      position();
  }
  function pause(close = false) {
    generation++;
    request?.abort();
    if (close) {
      if (!current) return;
      current = loaded = null;
      update("idle");
      player.setScore(null);
    } else if (state === "playing" || state === "loading") {
      const playing = state === "playing";
      player.pause();
      if (!playing) update(loaded === current ? "paused" : "idle");
    }
  }
  async function toggle(id) {
    if (current === id && ["loading", "playing"].includes(state)) {
      pause();
      return;
    }
    const resume = current === id && state === "paused" && loaded === id;
    if (!resume) pause(true);
    const version = ++generation;
    current = id;
    update("loading");
    const controller = (request = new AbortController());
    const { signal } = controller;
    // Bound the entire operation including iOS audio unlock and sample loading.
    const cancelled = new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const [score] = await Promise.race([
        cancelled,
        Promise.all([
          resume ? null : read(id, signal),
          player.unlock(),
          resume
            ? null
            : player
                .setInstrument(
                  isGuitar(id) ? "nylon-guitar" : DEFAULT_PIANO_INSTRUMENT,
                )
                .catch(
                  () =>
                    version === generation &&
                    !signal.aborted &&
                    player.setInstrument("synth"),
                ),
        ]),
      ]);
      if (version !== generation || signal.aborted) return;
      if (score) {
        player.setScore(score);
        loaded = id;
      }
      await Promise.race([cancelled, player.play()]);
      if (version === generation && !signal.aborted)
        update(
          "playing",
          player.instrument === "synth" ? "正在使用轻量音色" : "",
        );
    } catch (e) {
      if (version !== generation) return;
      const timeout = signal.aborted;
      controller.abort();
      loaded = null;
      player.setScore(null);
      update(
        "error",
        timeout ? "试听加载超时，请重试。" : e.message || "未能试听，请重试。",
      );
    } finally {
      clearTimeout(timer);
      if (request === controller) request = null;
    }
  }
  return {
    toggle,
    pause,
    get id() {
      return current;
    },
    get state() {
      return state;
    },
  };
}
