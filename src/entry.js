import { assetURL } from "../lib/asset-url.mjs";

const route = new URL(location.href).searchParams;
const practice = route.has("score") || route.has("view") || route.has("import");
try {
  if (practice) await import("./app.js");
  else {
    // Start the two shared images during the discovery chunk request. Direct
    // score links go straight to engraving without downloading homepage art.
    for (const path of [
      "/images/lake-piano.webp",
      "/images/score-covers.webp",
    ]) {
      const hint = document.createElement("link");
      hint.rel = "preload";
      hint.as = "image";
      hint.href = assetURL(path);
      document.head.append(hint);
    }
    const { mountDiscovery } = await import("./discovery.js");
    mountDiscovery(document.querySelector("#app"));
  }
} catch {
  document.querySelector("#app").innerHTML =
    '<main role="alert"><p>琴伴暂时未能载入，请检查网络后重试。</p><button type="button">重新加载</button></main>';
  document.querySelector("#app button").onclick = () => location.reload();
}
