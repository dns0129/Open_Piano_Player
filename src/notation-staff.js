// Loading this module is reserved for staff notation and printing.
import { VexFlow, Modifier, FretHandFinger } from "vexflow/core";
export { Modifier };
export function configureStaffFonts() {
  VexFlow.setFonts("Bravura", "Academico");
}
export {
  Renderer,
  Stave,
  StaveNote,
  StaveConnector,
  Voice,
  Formatter,
  Accidental,
  Dot,
  StaveTie,
  Beam,
  Tuplet,
  Annotation,
  Fraction,
  Barline,
  Articulation,
  Ornament,
  GraceNote,
  GraceNoteGroup,
} from "vexflow/core";

// Use VexFlow's modifier layout so digits reserve space next to chord heads.
export class PianoFingerMark extends FretHandFinger {
  constructor(noteId, entry) {
    super(String(entry.finger));
    this.noteId = noteId;
    this.entry = entry;
    this.setPosition(Modifier.Position.RIGHT);
    this.setFont("Arial", 10);
  }
  draw() {
    const context = this.checkContext();
    const group = context.openGroup("piano-fingering");
    group.classList.add("notation-fingering");
    group.setAttribute("data-note-id", this.noteId);
    group.setAttribute("data-finger", this.entry.finger);
    group.setAttribute("data-source", this.entry.source);
    group.setAttribute("aria-hidden", "true");
    try {
      super.draw();
    } finally {
      context.closeGroup();
    }
  }
}
