// Editorial order is explicit. A new private upload, a review flag, or a new
// file in the development catalogue must never create a public discussion.
export const EXERCISE_ID = "qinban-practice-demo";
export const PUBLIC_SCORE_IDS = Object.freeze([
  "intermediate-beethoven-woo59",
  "beginner-burgmuller-op100-03",
  "intermediate-chopin-op28-04",
  "beginner-burgmuller-op100-02",
  "intermediate-beethoven-op13-m2",
  "beginner-burgmuller-op100-10",
  "intermediate-bach-bwv779",
  "beginner-burgmuller-op100-01",
  "intermediate-chopin-op28-07",
  "beginner-burgmuller-op100-05",
  "intermediate-beethoven-woo82",
  "beginner-burgmuller-op100-06",
  "intermediate-bach-bwv775",
  "beginner-burgmuller-op100-08",
  "intermediate-chopin-op28-06",
  "intermediate-chopin-op28-20",
  "intermediate-beethoven-op49-1-m1",
  "intermediate-beethoven-op49-1-m2",
  "intermediate-beethoven-op49-2-m1",
  "intermediate-beethoven-op49-2-m2",
  "intermediate-bach-bwv781",
  "intermediate-bach-bwv784",
  "intermediate-bach-bwv785",
  "intermediate-bach-bwv786",
  "guitar-beginner-first-string",
  "guitar-beginner-open-strings",
  "guitar-beginner-c-am-arpeggio",
  "guitar-beginner-two-strings",
  EXERCISE_ID,
]);
const ids = new Set(PUBLIC_SCORE_IDS);
export const isPublicScoreId = (id) => ids.has(id);
