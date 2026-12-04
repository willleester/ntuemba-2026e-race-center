/* 全國E標兵 Service Worker：APP 外殼離線可用。
   回報資料不經過這裡（存在 IndexedDB），所以就算快取更新失敗也不會掉資料。 */
const VERSION = "scout-v4";
const SHELL = [
  "./", "./index.html", "./scout.js", "./scout.css", "./manifest.webmanifest", "./manifest-cloud.webmanifest",
  "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png", "./icons/favicon-64.png",
  "../assets/core.js", "../assets/cloud.js", "../assets/official.js"
];
// Firebase 的 SDK（gstatic）快取起來讓離線也能開；登入與資料庫連線（googleapis 等）一律直接走網路，不經過快取
// 大會成績 score.json 每分鐘讀一次，也直接走網路（不快取，避免看到舊成績）
const PASS = /googleapis\.com|firebaseapp\.com|identitytoolkit|securetoken|firebaseinstallations|google\.com\/recaptcha|score\.json/;
self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 有網路先拿新版（並更新快取）；斷線或網路卡住超過 3 秒就用快取，現場訊號差也能馬上打開
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || PASS.test(req.url)) return;
  const fromCache = () => caches.match(req, { ignoreSearch: true }).then(r => r || (req.mode === "navigate" ? caches.match("./index.html") : null));
  const net = fetch(req).then(res => {
    if (res && (res.ok || res.type === "opaque")) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
    return res;
  });
  e.respondWith(new Promise(resolve => {
    let done = false;
    const finish = r => { if (!done && r) { done = true; resolve(r); } };
    const timer = setTimeout(() => fromCache().then(finish), 3000);
    net.then(r => { clearTimeout(timer); finish(r); })
       .catch(() => { clearTimeout(timer); fromCache().then(r => r ? finish(r) : finish(Response.error())); });
  }));
});
