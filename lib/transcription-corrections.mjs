import { validateScore } from "./score.mjs";

// Keep model events untouched so re-quantizing always starts from the same
// observations. Undo retains one prior note per edit, never an entire score.
export function createTranscriptionCorrections(result) {
  if (result.score?.source?.kind !== "audio-transcription")
    throw Error("请选择音频转谱结果。");
  const history = [];
  const byId = (id) => result.score.notes.find((n) => n.id === id);
  function apply(notes) {
    const score = validateScore({ ...result.score, notes });
    result.score = score;
    result.analysis.noteCount = score.notes.length;
  }
  return {
    get changed() {
      return history.length > 0;
    },
    byId,
    // The detector's strength is carried in the score velocity. Use it to
    // navigate, never as a decision to delete or rewrite a quiet note.
    weakCue(id) {
      const notes = result.score.notes.filter((note) => note.velocity <= 0.35);
      if (!notes.length) return null;
      const index = notes.findIndex((note) => note.id === id);
      const beat = byId(id)?.beat ?? 0;
      const next =
        index < 0 ? notes.find((note) => note.beat >= beat) : notes[index + 1];
      return {
        current: index + 1,
        count: notes.length,
        next: (next ?? notes[0]).id,
      };
    },
    correct(id, change) {
      const note = byId(id);
      if (!note) throw Error("请先在谱面选择要校对的音符。");
      const notes = result.score.notes;
      if (change === "remove") {
        if (notes.length < 2) throw Error("请至少保留一个音符。");
        apply(notes.filter((n) => n.id !== id));
      } else {
        if (![-12, -1, 1, 12].includes(change))
          throw Error("请选择要调整的音程。");
        const midi = note.midi + change;
        if (midi < 21 || midi > 108) throw Error("音高超出钢琴音域。");
        if (
          notes.some(
            (other) =>
              other.midi === midi &&
              other.beat < note.beat + note.duration - 1e-6 &&
              other.beat + other.duration > note.beat + 1e-6,
          )
        )
          throw Error("这段时间已有相同音高，请先核对和弦。");
        const hand =
          result.analysis.mode === "melody" || midi >= 60 ? "right" : "left";
        const updated = {
          ...note,
          midi,
          hand,
          pitch: undefined,
          accidental: undefined,
        };
        if (note.staff) updated.staff = hand === "right" ? 1 : 2;
        apply(notes.map((n) => (n.id === id ? updated : n)));
      }
      history.push(note);
    },
    undo() {
      const previous = history.at(-1);
      if (!previous) return;
      const notes = result.score.notes.filter((n) => n.id !== previous.id);
      notes.push(previous);
      apply(notes);
      history.pop();
      return previous.id;
    },
    recordingAt(id) {
      const note = byId(id);
      if (!note) throw Error("请先选择一个音符。");
      const {
        startSeconds,
        duration,
        tempo,
        onsetOffsetSeconds = 0,
      } = result.analysis;
      const onset = (note.beat * 60) / tempo + onsetOffsetSeconds;
      const start = Math.max(0, Math.min(onset - 0.22, duration - 0.5));
      return {
        start: startSeconds + start,
        duration: Math.min(
          duration - start,
          Math.max(1.3, Math.min(3, ((note.duration + 1) * 60) / tempo)),
        ),
      };
    },
  };
}
