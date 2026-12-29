const route = new URL(location.href).searchParams;
const practice = route.has("score") || route.has("view") || route.has("import");
try {
  if (practice) await import("./app.js");
  else {
    const { mountDiscovery } = await import("./discovery.js");
    mountDiscovery(document.querySelector("#app"));
  }
} catch {
  document.querySelector("#app").innerHTML =
    '<main role="alert"><p>琴伴暂时未能载入，请检查网络后重试。</p><button type="button">重新加载</button></main>';
  document.querySelector("#app button").onclick = () => location.reload();
}
