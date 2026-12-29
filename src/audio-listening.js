import { PianoPlayer } from "./audio.js";

// The two sources are mutually exclusive. AudioBufferSourceNode enforces
// the end of a selected clip precisely, even when the tab stops repainting.
export function createAudioListening({
  onChange,
  onBeat,
  onError,
  onPosition,
}) {
  let context,
    clip,
    frame,
    transport,
    score,
    active,
    generation = 0,
    transportOwnsContext = false;
  function audioContext() {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    return (context ??= new Context());
  }
  function setActive(value) {
    active = value;
    onChange(value);
  }
  function pause() {
    generation++;
    if (frame) cancelAnimationFrame(frame);
    frame = null;
    if (clip) {
      clip.onended = null;
      clip.stop();
      clip.disconnect();
      clip = null;
    }
    transport?.pause();
    setActive(null);
    onPosition(null);
  }
  async function original(buffer, segment, source = "original") {
    const alreadyPlaying = active === source;
    pause();
    if (alreadyPlaying) return;
    const version = generation;
    try {
      const ctx = audioContext();
      setActive(source);
      await ctx.resume();
      if (version !== generation) return;
      clip = ctx.createBufferSource();
      clip.buffer = buffer;
      clip.connect(ctx.destination);
      clip.onended = () => {
        if (version === generation) pause();
      };
      const origin = ctx.currentTime;
      clip.start(0, segment.start, segment.duration);
      const update = () => {
        onPosition(
          (segment.start + ctx.currentTime - origin) / buffer.duration,
          source,
        );
        frame = requestAnimationFrame(update);
      };
      update();
    } catch {
      if (version !== generation) return;
      pause();
      onError("无法播放原声，请检查设备的音频权限后重试。");
    }
  }
  function prepare(next) {
    transport ??= new PianoPlayer({
      instrument: "synth",
      audioContextFactory: () => {
        const shared = audioContext();
        transportOwnsContext = true;
        return shared;
      },
      onFrame: onBeat,
      onStateChange: (status) => {
        if (active === "score" && status !== "playing") setActive(null);
      },
    });
    if (next !== score) {
      transport.setScore(next);
      score = next;
    }
  }
  async function play(next) {
    const alreadyPlaying = active === "score";
    pause();
    if (alreadyPlaying) return;
    const version = generation;
    try {
      prepare(next);
      setActive("score");
      await transport.play();
    } catch (error) {
      if (version !== generation) return;
      pause();
      onError(error.message || "试听失败，请重试。");
    }
  }
  function seek(next, beat) {
    if (active && active !== "score") pause();
    prepare(next);
    transport.seek(beat);
  }
  function release() {
    pause();
    if (transport) void transport.dispose().catch(() => {});
    // Seeking creates the transport before it has acquired the context.
    // In that case a context from an earlier original recording is ours.
    if (!transportOwnsContext && context && context.state !== "closed")
      void context.close().catch(() => {});
    transportOwnsContext = false;
    context = transport = score = null;
  }
  return { play, original, seek, pause, release };
}
