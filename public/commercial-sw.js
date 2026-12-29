// Network-only. Never persist authenticated HTML, API responses, scores or photos.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate" || event.request.method !== "GET")
    return;
  event.respondWith(fetch(event.request).catch(offlinePage));
});

function offlinePage() {
  // A blank link drops #library. Reload inside the page to preserve the
  // fragment and query, without putting any URL or private data into HTML.
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const html = `<!doctype html><html lang="zh-CN"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>琴伴 · 等待连接</title>
    <style nonce="${nonce}">
      body{margin:15vh auto;padding:24px;max-width:460px;font:16px/1.7 system-ui;color:#202820;background:#fffefb}
      h1{font-size:26px;line-height:1.3;color:#183e2d}
      p{color:#485944;margin:12px 0 24px}
      button{border:0;min-height:48px;padding:10px 22px;background:#234f3e;color:white;border-radius:12px;font:inherit;font-weight:600;cursor:pointer}
      button:focus-visible{outline:3px solid #234f3e;outline-offset:4px}
    </style></head>
    <body><main><h1>连接暂时中断</h1>
    <p>请检查网络后重试。离线时无法读取私人曲库。</p>
    <button type="button">重新连接琴伴</button></main>
    <script nonce="${nonce}">document.querySelector("button").addEventListener("click", () => location.reload())</script>
    </body></html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
