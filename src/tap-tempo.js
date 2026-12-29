// Use the event clock so an expensive redraw never changes the measured beat.
// Four taps give three intervals. A stray double tap or a missed beat should
// not halve or double an otherwise even tempo.
export function recordTap(previous, time) {
  const gap = time - previous.at(-1);
  if (gap >= 0 && gap < 150) return { times: previous };
  const times = gap > 3200 || gap < 0 ? [time] : [...previous.slice(-8), time];
  if (times.length < 4) return { times, label: `再点 ${4 - times.length} 拍` };
  const intervals = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b);
  const middle = Math.floor(intervals.length / 2);
  const median =
    intervals.length % 2
      ? intervals[middle]
      : (intervals[middle - 1] + intervals[middle]) / 2;
  const consistent = intervals.filter(
    (dt) => Math.abs(dt - median) <= median * 0.25,
  );
  if (consistent.length <= intervals.length / 2)
    return { times, label: "请均匀打拍" };
  const tempo = Math.round(
    (60000 * consistent.length) / consistent.reduce((n, dt) => n + dt, 0),
  );
  if (tempo < 20 || tempo > 240)
    return { times, label: tempo < 20 ? "打拍太慢" : "打拍太快" };
  return { times, tempo, label: "继续打拍" };
}

export function bindTapTempo(root, draft) {
  const input = root.querySelector("[name=tempo]");
  const tap = root.querySelector("[data-tap-tempo]");
  const auto = root.querySelector("[data-auto-tempo]");
  const label = tap.textContent;
  let times = [],
    timer;
  function reset() {
    clearTimeout(timer);
    times = [];
    tap.textContent = label;
    tap.removeAttribute("aria-label");
    tap.removeAttribute("data-measuring");
  }
  function set(value) {
    draft.tempo = value;
    if (input.value !== value) input.value = value;
    auto.setAttribute("aria-pressed", String(value === ""));
  }
  input.oninput = () => {
    reset();
    set(input.value);
  };
  auto.onclick = () => {
    reset();
    set("");
  };
  tap.onclick = (event) => {
    const result = recordTap(times, event.timeStamp);
    if (result.times === times) return;
    times = result.times;
    tap.textContent = result.label;
    tap.setAttribute(
      "aria-label",
      result.tempo
        ? `${result.label}，已测得 ${result.tempo} BPM`
        : result.label,
    );
    tap.setAttribute("data-measuring", "");
    if (result.tempo) set(String(result.tempo));
    clearTimeout(timer);
    timer = setTimeout(reset, 3200);
  };
}
