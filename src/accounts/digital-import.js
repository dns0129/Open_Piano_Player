import { validateScore } from "../../lib/score.mjs";

// Keep the chosen identity across parser loading, file reads and staging.
// The hosted app never passes a private file to the local recognition flow.
export async function readDigitalScore(
  file,
  account,
  expectedEpoch,
  instrument = "piano",
) {
  if (!/\.(midi?|mxl|musicxml|xml|json)$/i.test(file.name))
    throw new Error("请选择 MusicXML、MXL、MIDI 或琴伴 JSON 文件。");
  if (!file.size || file.size > 10 * 1024 * 1024)
    throw new Error("请选择非空且不超过 10 MB 的乐谱文件。");
  account.checkEpoch(expectedEpoch);
  const { importScore } = await import("../../lib/importers.mjs");
  account.checkEpoch(expectedEpoch);
  const { score: raw, warnings = [] } = await importScore(file);
  account.checkEpoch(expectedEpoch);
  const score = validateScore({
    ...raw,
    instrument: raw.instrument || instrument,
  });
  if (score.instrument === "guitar")
    warnings.push("六线谱使用标准调弦建议指法，请对照原谱核对弦号与品位。");
  return { score, warnings };
}
