/* 全國E標兵 PWA
   - 每次按下先寫進手機的 IndexedDB（就算沒網路、APP 被關掉也不會掉），再嘗試上傳。
   - 每筆有唯一 eventId 與版本號 rev；重送同一筆是冪等的，伺服器端以 eventId upsert。
   - 本機模式（預設）：「伺服器」是同一個瀏覽器裡的戰情資料（RC.upsertEvent），不是多人即時同步。
   - 雲端模式（?src=cloud）：上傳到 Firebase Firestore，多支手機與戰情中心即時同步；
     標兵要先輸入該站授權碼，伺服器的安全規則只允許寫入被授權的觀測站。 */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const VERSION = "scout-v4";
  const CLOUD = RC.isCloud;
  let claim = null, claimChecked = false, claimBusy = false;   // 雲端授權：{ cpId, name }

  /* ---------- IndexedDB ---------- */
  const DB = { db: null };
  DB.open = () => new Promise((res, rej) => {
    if (!("indexedDB" in window)) return rej(new Error("no-idb"));
    const r = indexedDB.open(CLOUD ? "rc2026e-scout-cloud" : "rc2026e-scout", 1);   // 雲端與本機模式分開存，練習資料不會被傳上雲端
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore("events", { keyPath: "eventId" }); d.createObjectStore("kv", { keyPath: "k" }); };
    r.onsuccess = () => { DB.db = r.result; res(); }; r.onerror = () => rej(r.error);
  });
  const tx = (store, mode, fn) => new Promise((res, rej) => {
    const t = DB.db.transaction(store, mode), s = t.objectStore(store); const out = fn(s);
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
  DB.all = () => tx("events", "readonly", s => s.getAll());
  DB.put = ev => tx("events", "readwrite", s => s.put(ev));
  DB.del = id => tx("events", "readwrite", s => s.delete(id));
  DB.clear = () => tx("events", "readwrite", s => s.clear());
  DB.getKV = k => tx("kv", "readonly", s => s.get(k)).then(r => r ? r.v : null);
  DB.setKV = (k, v) => tx("kv", "readwrite", s => s.put({ k, v }));

  /* ---------- 狀態 ---------- */
  const DEF = { name: "", cpId: "cp42", tab: "timer", wake: true, vibrate: true, sound: true, debounce: 2.5, simOffline: false, simFail: false, offsetMs: 0 };
  let S = Object.assign({}, DEF);
  const local = new Map();          // 這支手機自己產生的回報（含同步狀態）
  const lastPress = { ntu: 0, nccu: 0 };
  const flash = { ntu: null, nccu: null };
  let idbOK = true, syncing = false, lastSyncAt = null, lastSyncErr = null, wakeLock = null, installEvt = null;

  const LS = CLOUD ? "rc2026e.scout.cloud." : "rc2026e.scout.";
  const saveSettings = () => idbOK ? DB.setKV("settings", S).catch(() => {}) : (localStorage.setItem(LS + "settings", JSON.stringify(S)), Promise.resolve());
  const persist = ev => { local.set(ev.eventId, ev); return idbOK ? DB.put(ev) : (localStorage.setItem(LS + "events", JSON.stringify([...local.values()])), Promise.resolve()); };
  const online = () => navigator.onLine && !S.simOffline;
  const st = () => RC.get();
  const cp = () => RC.cpById(st(), S.cpId) || RC.coreCp(st());
  const STATE_TXT = { saved: "已存手機・等待同步", sending: "上傳中", synced: CLOUD ? "已寫入雲端" : "已寫入伺服器", failed: "同步失敗・會自動重試" };
  const authorized = () => !CLOUD || !!(claim && claim.cpId === cp().id);

  /* ---------- 合併檢視：伺服器（戰情資料）＋本機尚未同步 ---------- */
  function merged(cpId) {
    const server = st().events.filter(e => e.checkpointId === cpId);
    const ids = new Set(server.map(e => e.eventId));
    const out = new Map();
    server.forEach(e => out.set(e.eventId, Object.assign({}, e, { syncState: local.has(e.eventId) ? local.get(e.eventId).syncState : "other" })));
    local.forEach(e => {
      if (e.checkpointId !== cpId) return;
      if (e.syncState === "synced" && !ids.has(e.eventId)) return;   // 伺服器已重置：以伺服器為準
      const s = out.get(e.eventId);
      if (!s || (e.rev || 0) >= (s.rev || 0)) out.set(e.eventId, e);
    });
    return [...out.values()];
  }
  const live = (list, team, leg) => list.filter(e => e.teamId === team && e.legNumber === leg && e.status !== "void").sort((a, b) => b.reportedAt - a.reportedAt)[0];
  // 下一棒：自己沒按過、大會也還沒有成績的第一棒（大會成績已出來的棒次不用再按）
  const nextLeg = (list, team) => { for (let L = 1; L <= st().legs; L++) if (!live(list, team, L) && !(RC.officialEvent && RC.officialEvent(st(), team, L, cp().id))) return L; return null; };
  const counts = () => { const c = { saved: 0, sending: 0, synced: 0, failed: 0 }; local.forEach(e => c[e.syncState] = (c[e.syncState] || 0) + 1); return c; };
  const unsynced = () => [...local.values()].filter(e => e.syncState !== "synced");

  /* ---------- 上傳 ---------- */
  const api = {
    async send(ev) {
      if (CLOUD) {
        if (!online()) throw new Error("離線");
        if (S.simFail) throw new Error("模擬伺服器錯誤 503");
        if (!claim || claim.cpId !== ev.checkpointId) throw new Error("這支手機尚未取得此站授權");
        return RC.cloud.sendEvent(ev);                    // 寫入 Firestore；安全規則會再檢查一次觀測站
      }
      await new Promise(r => setTimeout(r, 250));        // 模擬網路延遲
      if (!online()) throw new Error("離線");
      if (S.simFail) throw new Error("模擬伺服器錯誤 503");
      RC.upsertEvent(ev);                                 // 正式版：POST /races/{raceId}/events（Authorization: 標兵 token）
      return { ok: true, serverTime: Date.now() };
    }
  };
  async function sync(manual) {
    if (syncing) return;
    if (!online()) { if (manual) toast("目前離線，恢復連線後會自動上傳"); render(); return; }
    const q = unsynced().sort((a, b) => a.reportedAt - b.reportedAt);
    if (!q.length) { if (manual) toast("全部都已同步"); render(); return; }
    syncing = true; let ok = 0, fail = 0;
    for (const ev of q) {
      const sent = Object.assign({}, ev, { syncState: "sending" }); await persist(sent); render();
      try { await api.send(ev); await persist(Object.assign({}, ev, { syncState: "synced", syncedAt: Date.now(), lastError: null })); ok++; lastSyncErr = null; }
      catch (err) {
        const msg = err && err.code === "permission-denied" ? "雲端拒絕：沒有這一站的授權" : String(err.message || err);
        await persist(Object.assign({}, ev, { syncState: "failed", lastError: msg })); fail++; lastSyncErr = msg; if (!online()) break;
      }
    }
    syncing = false; lastSyncAt = Date.now();
    if (manual || fail) toast(fail ? `同步：成功 ${ok} 筆、失敗 ${fail} 筆（資料仍在手機）` : `已同步 ${ok} 筆`);
    render();
  }

  /* ---------- 回報動作 ---------- */
  function feedback() {
    if (S.vibrate && navigator.vibrate) navigator.vibrate(70);
    if (S.sound) try {
      const A = window.AudioContext || window.webkitAudioContext; const ctx = feedback.ctx || (feedback.ctx = new A());
      const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 1320; g.gain.value = .18;
      o.connect(g); g.connect(ctx.destination); o.start(); g.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .15); o.stop(ctx.currentTime + .16);
    } catch (e) {}
  }
  function newEvent(team, leg, deviceAt, status) {
    const ev = RC.makeEvent(st(), { teamId: team, legNumber: leg, checkpointId: cp().id, observedAt: deviceAt == null ? null : deviceAt + (+S.offsetMs || 0), status, source: "scout" });
    return Object.assign(ev, { reporterId: S.name || cp().reporter, deviceAt, clockOffsetMs: +S.offsetMs || 0, rev: 1, syncState: "saved", appVersion: VERSION });
  }
  async function press(team, at) {
    if (st().mode === "sim") return toast("目前是情境模擬資料，請先按「開始手動體驗」");
    const c = cp(); if (!c.enabled || c.paused) return toast("這個觀測站目前未啟用或暫停");
    const deviceAt = Math.round(at);   // 保留原始按下時間，之後上傳不會改寫
    if (deviceAt - lastPress[team] < S.debounce * 1000) return toast(`已忽略連按（${S.debounce} 秒內）`);
    const L = nextLeg(merged(c.id), team); if (!L) return toast("這隊 10 棒都已回報");
    lastPress[team] = deviceAt;
    const ev = newEvent(team, L, deviceAt, "ok");
    await persist(ev); feedback();
    flash[team] = { at: Date.now(), msg: `✓ ${st().teams[team].name} 第 ${L} 棒`, sub: `${RC.fmtClockMs(ev.observedAt)}・已存手機` };
    render(); setTimeout(render, 1800);
    sync();
  }
  async function undo() {
    const mine = merged(cp().id).filter(e => e.status !== "void" && e.source === "scout" && local.has(e.eventId)).sort((a, b) => b.reportedAt - a.reportedAt)[0];
    if (!mine) return toast("這支手機沒有可撤銷的紀錄");
    if (!confirm(`撤銷 ${st().teams[mine.teamId].name} 第 ${mine.legNumber} 棒 ${mine.observedAt ? RC.fmtClockMs(mine.observedAt) : "（漏記）"}？`)) return;
    await persist(Object.assign({}, mine, { status: "void", voidedAt: Date.now(), rev: (mine.rev || 1) + 1, syncState: "saved" }));
    lastPress[mine.teamId] = 0;
    toast("已撤銷，會同步到戰情"); render(); sync();
  }
  async function miss(team) {
    if (st().mode === "sim") return toast("請先按「開始手動體驗」");
    const L = nextLeg(merged(cp().id), team); if (!L) return toast("這隊 10 棒都已回報");
    if (!confirm(`${st().teams[team].name}第 ${L} 棒沒按到？\n標成「漏記待補登」後，下一次按鈕會記到第 ${L + 1} 棒；之後可以在「回報紀錄」補登時間。`)) return;
    await persist(newEvent(team, L, null, "missed"));
    toast(`已標記第 ${L} 棒漏記`); render(); sync();
  }
  function edit(id) {
    const e = merged(cp().id).find(x => x.eventId === id); if (!e) return;
    const base = e.observedAt || Date.now();
    const dlg = $("#dlg");
    dlg.innerHTML = `<form method="dialog">
      <h3>${e.status === "missed" ? "補登" : "修正"}：${st().teams[e.teamId].name} 第 ${e.legNumber} 棒</h3>
      <label class="field">棒次（指定棒次修正）<select id="fLeg">${Array.from({ length: st().legs }, (_, i) => `<option ${i + 1 === e.legNumber ? "selected" : ""}>${i + 1}</option>`).join("")}</select></label>
      <label class="field">通過時間（時:分:秒.毫秒，台灣時間）<input id="fTime" inputmode="decimal" autocomplete="off" value="${e.observedAt ? RC.fmtClockMs(e.observedAt) : RC.fmtClock(base)}"></label>
      <p class="small mut" style="margin:0">原始按下時間 ${e.deviceAt ? RC.fmtClockMs(e.deviceAt) : "—"} 會保留在紀錄中。</p>
      <div class="row"><button class="btn" value="void" ${e.status === "missed" ? "hidden" : ""}>作廢這筆</button><button class="btn" value="cancel">取消</button><button class="btn pri" value="ok">儲存</button></div></form>`;
    dlg.showModal();
    dlg.onclose = async () => {
      const v = dlg.returnValue; if (v !== "ok" && v !== "void") return;
      const ev = Object.assign({}, e, { rev: (e.rev || 1) + 1, syncState: "saved", editedAt: Date.now() });
      delete ev.serverAt;
      if (v === "void") ev.status = "void";
      else {
        const t = RC.parseClock($("#fTime").value, base); if (t == null) return toast("時間格式不對，例如 07:58:12.3");
        ev.legNumber = +$("#fLeg").value; ev.observedAt = t; ev.status = "ok"; ev.runnerName = st().teams[ev.teamId].runners[ev.legNumber - 1] || "";
      }
      if (!ev.source || ev.source === "sim") ev.source = "scout";
      await persist(ev); toast(v === "void" ? "已作廢" : "已儲存，會同步到戰情"); render(); sync();
    };
  }

  /* ---------- 螢幕保持開啟 ---------- */
  async function applyWake() {
    if (!("wakeLock" in navigator)) return;
    try {
      if (S.wake && document.visibilityState === "visible" && !wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; render(); }); }
      if (!S.wake && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { wakeLock = null; }
    render();
  }

  /* ---------- 畫面 ---------- */
  let toastT;
  function toast(msg) { let t = $(".toast"); if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); } t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2600); }

  function header() {
    const c = cp(), on = online(), un = unsynced().length;
    $("#cpName").textContent = c.name;
    $("#whoName").textContent = `${S.name || c.reporter}・${c.km} 公里${c.enabled ? (c.paused ? "・暫停中" : "") : "・未啟用"}`;
    const n = $("#net"); n.className = "pill" + (on ? (un ? " pend" : "") : " off");
    n.querySelector("span").textContent = !on ? `離線・${un} 筆待傳` : (CLOUD && !authorized()) ? `未授權${un ? `・${un} 筆待傳` : ""}` : un ? `${syncing ? "上傳中" : "待同步"} ${un}` : CLOUD ? "雲端已同步" : "已同步";
    if (CLOUD && on && !authorized()) n.className = "pill pend";
    const cmp = RC.comparable(st()).cur;
    $("#advLbl").textContent = cmp ? `最新已確認（第 ${cmp.leg} 棒 ${cmp.km}K）` : "最新已確認";
    const a = $("#adv"); a.className = "adv num " + RC.advClass(cmp && cmp.adv); a.textContent = cmp ? RC.advText(cmp.adv) : "尚無雙方資料";
    const d = $("#pendDot"); d.hidden = !un; d.textContent = un;
    document.querySelectorAll("#nav button").forEach(b => b.classList.toggle("on", b.dataset.tab === S.tab));
  }

  function vTimer() {
    const c = cp(), list = merged(c.id), sim = st().mode === "sim", off = !c.enabled || c.paused;
    const pad = t => {
      const L = nextLeg(list, t), cnt = Array.from({ length: st().legs }, (_, i) => live(list, t, i + 1)).filter(Boolean);
      const last = cnt.filter(e => e.observedAt).sort((a, b) => b.reportedAt - a.reportedAt)[0];
      const f = flash[t] && Date.now() - flash[t].at < 1700 ? flash[t] : null;
      return `<button type="button" class="pad ${t}" data-team="${t}" ${sim || off || !L ? "disabled" : ""} aria-label="${st().teams[t].name}通過，第 ${L || "-"} 棒">
        <span class="t">${st().teams[t].name}<small>${L ? "通過" : "觀測完成"}</small></span>
        <span class="nx num"><span>下一棒</span><b>${L || "✓"}</b></span>
        <span class="sub">${L ? `待回報：第 ${L} 棒` : "10 棒都已回報"}</span>
        <span class="meta"><span>最近 ${last ? `第 ${last.legNumber} 棒 <span class="num">${RC.fmtClockMs(last.observedAt)}</span>` : "—"}</span><span class="num">進度 ${cnt.length}/${st().legs}</span></span>
        ${f ? `<span class="flash">${esc(f.msg)}<small class="num">${esc(f.sub)}</small></span>` : ""}</button>`;
    };
    const cl = RC.cloud || {};
    const cloudCard = !CLOUD ? "" : cl.error ? `<div class="warn">雲端連線有問題：${esc(cl.error)}。照常按，資料會先存在手機。</div>`
      : (cl.ready && cl.raceExists === false) ? `<div class="warn">領隊還沒在戰情中心建立雲端賽事，先不用回報。</div>`
      : authorized() ? "" : !claimChecked ? `<div class="warn">雲端連線中，確認這支手機的授權…</div>` : `<div class="warn"><b>請輸入「${esc(c.name)}」的授權碼</b>（領隊提供，4 位數字）。授權前按的時間會先存在手機，授權後自動上傳。
          <label class="field" style="margin:8px 0 6px">授權碼<input id="cCode" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="例如 4821"></label>
          <label class="field" style="margin:0 0 8px">你的名字<input id="cName" maxlength="20" value="${esc(S.name)}" placeholder="例如 王小明"></label>
          <button type="button" class="btn pri block" id="cGo" ${claimBusy ? "disabled" : ""}>${claimBusy ? "確認中…" : "確認授權"}</button>
          ${claim && claim.cpId !== c.id ? `<p class="small" style="margin:6px 0 0">這支手機目前授權的是「${esc((RC.cpById(st(), claim.cpId) || {}).name || claim.cpId)}」。</p>` : ""}</div>`;
    const raceDay = Date.now() > RC.RACE_START - 3 * 3600e3 && Date.now() < RC.RACE_START + 8 * 3600e3;
    return `${cloudCard}${sim ? `<div class="warn"><b>目前戰情是「情境模擬」資料。</b>${raceDay ? "比賽日請按「比賽開始」：清空模擬資料，以 07:30 鳴槍為起跑時間。" : "要親自體驗按按鈕，請按下面的按鈕：清空模擬資料、以現在時間雙方開跑。"}
        ${raceDay ? `<button type="button" class="btn pri block" id="goRace">比賽開始（07:30 起跑）</button>` : ""}
        <button type="button" class="btn ${raceDay ? "" : "pri "}block" id="goManual" style="margin-top:6px">開始手動體驗（現在開跑）</button></div>` : ""}
      ${off ? `<div class="warn">「${esc(c.name)}」目前${c.enabled ? "暫停回報" : "未啟用"}。請到「設定」換觀測站，或請領隊在戰情中心開啟。</div>` : ""}
      ${!online() ? `<div class="warn">📴 離線中：照常按就好，通過時間已存在手機，恢復連線會自動上傳。</div>` : ""}
      <div class="pads">${pad("ntu")}${pad("nccu")}</div>
      <div class="tools">
        <button type="button" id="undo" ${sim ? "disabled" : ""}>↶ 撤銷上一筆</button>
        <button type="button" data-miss="ntu" ${sim || off ? "disabled" : ""}>台大漏記</button>
        <button type="button" data-miss="nccu" ${sim || off ? "disabled" : ""}>政大漏記</button>
      </div>
      ${RC.officialLine && !sim ? `<p class="small" style="margin:10px 2px 0">${RC.officialLine()}</p>` : ""}
      <p class="small mut" style="margin:10px 2px 0">按下瞬間就記錄時間（不用等網路）；${S.debounce} 秒內連按同一隊會被忽略。${"wakeLock" in navigator ? (wakeLock ? "螢幕保持開啟中。" : "") : "這支手機不支援自動保持螢幕開啟，請把「自動鎖定」調成 5 分鐘以上。"}</p>`;
  }

  function vLog() {
    const c = cp(), list = merged(c.id).sort((a, b) => a.legNumber - b.legNumber || (a.teamId === "ntu" ? -1 : 1) || a.reportedAt - b.reportedAt);
    const k = counts();
    return `<h2>回報紀錄・${esc(c.name)}</h2>
      <div class="syncbar"><div><b class="num">${k.saved || 0}</b>存手機待傳</div><div><b class="num">${k.sending || 0}</b>上傳中</div><div><b class="num">${k.synced || 0}</b>已寫入</div><div><b class="num" style="color:${k.failed ? "var(--bad)" : "#fff"}">${k.failed || 0}</b>失敗</div></div>
      <button type="button" class="btn pri block" id="resync" style="margin-bottom:6px">⟳ 立即重新同步</button>
      <p class="small mut" style="margin:0 2px 12px">${online() ? "連線中" : "離線"}・上次同步 ${lastSyncAt ? RC.fmtClock(lastSyncAt) : "—"}${lastSyncErr ? `・最近錯誤：${esc(lastSyncErr)}` : ""}。${CLOUD ? "雲端模式：「已寫入雲端」表示戰情中心與其他手機都看得到。" : "「已寫入伺服器」在本機模式指寫入這台裝置的戰情資料（同一瀏覽器），不是多人同步。"}</p>
      ${list.map(e => {
        const st8 = e.syncState || "other";
        const badge = st8 === "other" ? `<span class="b other">${e.source === "sim" ? "模擬資料" : "其他裝置／頁面回報"}</span>` : `<span class="b ${st8}">${STATE_TXT[st8]}</span>`;
        return `<div class="rec ${e.teamId} ${e.status === "void" ? "void" : ""}">
          <span class="lg num">${st().teams[e.teamId].name} ${e.legNumber}</span>
          <span class="tm num">${e.status === "missed" ? `<span class="b miss">漏記待補登</span>` : e.status === "void" ? "已撤銷／作廢" : RC.fmtClockMs(e.observedAt)}</span>
          ${e.status !== "void" && st().mode !== "sim" ? `<button type="button" data-edit="${e.eventId}">${e.status === "missed" ? "補登" : "修正"}</button>` : "<span></span>"}
          <span class="st">${badge}${e.editedAt ? `<span class="b other">已修正 v${e.rev || 1}</span>` : ""}${e.deviceAt && e.observedAt && e.deviceAt !== e.observedAt ? `<span class="b other">原始 ${RC.fmtClockMs(e.deviceAt)}</span>` : ""}${e.lastError && st8 === "failed" ? `<span class="b failed">${esc(e.lastError)}</span>` : ""}</span>
        </div>`;
      }).join("") || `<div class="info mut">這個觀測站還沒有紀錄。</div>`}`;
  }

  function vLive() {
    const s = st(), c = RC.comparable(s), w = RC.waiting(s), L = RC.focusLeg(s), pj = RC.projection(s);
    return `<h2>即時戰情</h2>
      <div class="info"><span class="mut small">${c.cur ? `第 ${c.cur.leg} 棒 ${c.cur.cp.name}` : "等待雙方通過同一觀測點"}</span>
        <div class="big adv num ${RC.advClass(c.cur && c.cur.adv)}">${c.cur ? RC.advText(c.cur.adv) : "—"}</div>
        ${c.cur && c.prev ? `<div class="small">與上一個觀測點比：${RC.moveText(c.prev.adv, c.cur.adv)}</div>` : ""}
        ${w ? `<div class="small" style="margin-top:6px;color:var(--yel)">${s.teams[w.passed].name}已通過第 ${w.point.leg} 棒 ${w.point.km}K，等待${s.teams[w.waitFor].name}。</div>` : ""}</div>
      <div class="grid2" style="margin-bottom:10px">
        <div class="kv"><span>目前棒次</span><b class="num">第 ${L} 棒</b></div>
        <div class="kv"><span>完賽預估（基準）</span><b class="num">${pj.base ? RC.fmtSigned(pj.base.adv) + " 秒" : "資料不足"}</b></div>
      </div>
      <div class="info"><h3>AI 戰報（模擬）</h3><div class="ai">${esc(RC.report_line(s))}</div></div>
      <a class="btn pri block" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="../index.html${CLOUD ? "?src=cloud" : ""}" target="_blank" rel="noopener">開啟完整戰情中心 ↗</a>
      <p class="small mut">${CLOUD ? "雲端模式：戰情中心、教練與各站標兵看到的是同一份即時資料。" : "本機模式：戰情與這個 APP 只在同一個瀏覽器內同步。"}</p>`;
  }

  function vSet() {
    const s = st(), standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const base = location.href.split("?")[0];
    return `<h2>設定</h2>
      ${RC.officialPanel ? `<div class="info">${RC.officialPanel()}
        <button type="button" class="btn block" id="goRace2" style="margin-top:10px" ${CLOUD ? "disabled" : ""}>比賽開始（07:30 起跑、1 位標兵在交棒區）</button>
        <p class="small mut" style="margin:6px 0 0">${CLOUD ? "雲端模式的起跑時間由領隊在教練頁設定。" : "會清空這支手機的練習紀錄，起跑時間設成 12/6 07:30。"}</p></div>` : ""}
      <div class="info">
        <label class="field">標兵姓名或代號<input id="sName" value="${esc(S.name)}" placeholder="${esc(cp().reporter)}" maxlength="20"></label>
        <label class="field">負責的觀測站<select id="sCp">${RC.cpsSorted(s).map(c => `<option value="${c.id}" ${c.id === S.cpId ? "selected" : ""}>${esc(c.name)}（${c.km}K）${c.enabled ? "" : "・未啟用"}</option>`).join("")}</select></label>
        <label class="field">這一站的實際位置（公里）<input id="sKm" type="number" inputmode="decimal" step="0.01" min="0.1" max="${s.legKm}" value="${cp().km}" ${cp().core || CLOUD ? "disabled" : ""}></label>
        <p class="small mut" style="margin:-6px 0 12px">${cp().core ? `交棒區固定在每棒終點 ${s.legKm}K。` : CLOUD ? "雲端模式：站點公里數由領隊在教練頁設定，所有人同步。到現場量好後請回報領隊。" : "到賽道現場確認站點後填入，例如 2.15。改了以後戰情的分段距離與配速都會用新的公里數計算。"}</p>
        <p class="small mut" style="margin:-4px 0 0">資料來源：${CLOUD ? `<b>雲端即時同步</b>${claim ? `・已授權「${esc((RC.cpById(s, claim.cpId) || {}).name || claim.cpId)}」` : "・尚未授權"}` : "本機模擬"}。目前配置：${esc(RC.STAFF_MODES[s.staffMode] ? RC.STAFF_MODES[s.staffMode].name : "自訂")}。專屬網址：<span class="num" style="word-break:break-all">${esc(base)}?cp=${esc(S.cpId)}${CLOUD ? "&amp;src=cloud" : ""}</span></p>
      </div>
      <div class="info">
        <label class="sw"><span>保持螢幕開啟<small>${"wakeLock" in navigator ? (wakeLock ? "已啟用" : "開啟後回到 APP 時自動生效") : "這支手機不支援，請把自動鎖定調長"}</small></span><input type="checkbox" id="sWake" ${S.wake ? "checked" : ""} ${"wakeLock" in navigator ? "" : "disabled"}></label>
        <label class="sw"><span>回報時震動<small>${navigator.vibrate ? "Android 支援；iPhone 不支援網頁震動" : "這支手機不支援"}</small></span><input type="checkbox" id="sVib" ${S.vibrate ? "checked" : ""}></label>
        <label class="sw"><span>回報時提示音<small>手機若在靜音模式可能聽不到</small></span><input type="checkbox" id="sSnd" ${S.sound ? "checked" : ""}></label>
        <label class="field" style="margin:10px 0 0">防連按間隔（秒）<select id="sDeb">${[1.5, 2.5, 4, 6].map(v => `<option ${v === +S.debounce ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      </div>
      <div class="info"><h3>同步與時間</h3>
        <p class="small" style="margin:0 0 6px">網路：${navigator.onLine ? "連線" : "離線"}・待同步 ${unsynced().length} 筆</p>
        <button type="button" class="btn block" id="resync2">⟳ 立即重新同步</button>
        <p class="small" style="margin:10px 0 4px">手機時間：<b class="num" id="clk">${RC.fmtClockMs(Date.now())}</b></p>
        <label class="field">時間校正（毫秒，加在按下時間上）<input id="sOff" inputmode="numeric" value="${+S.offsetMs || 0}"></label>
        <p class="small mut" style="margin:-4px 0 0">Prototype 沒有伺服器時間可比對。正式版每次同步會回傳伺服器時間，自動算出手機偏差並提醒標兵；原始按下時間一律保留。</p>
      </div>
      <div class="info"><h3>測試用（Prototype）</h3>
        <label class="sw"><span>模擬斷線<small>不用真的關網路，也能測試離線計時與補傳</small></span><input type="checkbox" id="sOffl" ${S.simOffline ? "checked" : ""}></label>
        <label class="sw"><span>模擬伺服器錯誤<small>上傳會失敗、資料留在手機，關掉後自動重試</small></span><input type="checkbox" id="sFail" ${S.simFail ? "checked" : ""}></label>
        <button type="button" class="btn ghost block" id="wipe" style="margin-top:8px">清除這支手機的回報紀錄</button>
      </div>
      <div class="info"><h3>安裝到手機主畫面</h3>
        ${standalone ? `<p class="small" style="color:var(--ok);margin:0">✓ 已用 APP 模式開啟</p>` : installEvt ? `<button type="button" class="btn pri block" id="install">安裝「全國E標兵」APP</button>` : ""}
        <p class="small" style="margin:8px 0 2px"><b>iPhone（Safari）</b></p><ol class="steps small"><li>用 Safari 開這個網址</li><li>點下方「分享」⬆️</li><li>選「加入主畫面」→「新增」</li><li>之後從主畫面的「全國E標兵」開啟</li></ol>
        <p class="small" style="margin:8px 0 2px"><b>Android（Chrome）</b></p><ol class="steps small"><li>用 Chrome 開這個網址</li><li>點右上「⋮」→「加到主畫面」或「安裝應用程式」</li><li>之後從主畫面的「全國E標兵」開啟</li></ol>
        ${ios && !standalone ? `<p class="small" style="color:var(--yel)">你正在用 iPhone，請依上面 iPhone 步驟安裝。</p>` : ""}
      </div>
      <div class="info small mut">版本 ${VERSION}・資料存在：${idbOK ? "IndexedDB" : "localStorage（備援）"}<br>${CLOUD ? "雲端模式：這支手機用匿名帳號加上該站授權碼取得寫入權限，伺服器的安全規則只允許寫入被授權的觀測站。" : "本機模式沒有登入驗證；雲端模式（網址加 ?src=cloud）需要該站授權碼，伺服器依授權決定能寫入哪個觀測站。"}</div>`;
  }

  function render() {
    header();
    const m = $("#main"), y = m.scrollTop;
    const keep = ["#cCode", "#cName", "input#offBib"].map(id => { const el = $(id); return el ? [id, el.value, document.activeElement === el] : null; }).filter(Boolean);   // 雲端資料更新時不要清掉正在輸入的授權碼
    m.innerHTML = S.tab === "log" ? vLog() : S.tab === "live" ? vLive() : S.tab === "set" ? vSet() : vTimer();
    if (S.tab !== "timer") m.scrollTop = y;
    keep.forEach(([id, v, f]) => { const el = $(id); if (el) { el.value = v; if (f) el.focus(); } });
    bind();
  }
  function bind() {
    document.querySelectorAll(".pad").forEach(b => b.addEventListener("pointerdown", e => { e.preventDefault(); press(b.dataset.team, performance.timeOrigin + e.timeStamp); }));
    $("#undo") && $("#undo").addEventListener("click", undo);
    document.querySelectorAll("[data-miss]").forEach(b => b.addEventListener("click", () => miss(b.dataset.miss)));
    document.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => edit(b.dataset.edit)));
    $("#goManual") && $("#goManual").addEventListener("click", async () => {
      if (!confirm("開始手動體驗？\n會清空模擬資料，並以現在時間作為台大、政大起跑時間。")) return;
      RC.startManual(Date.now()); local.clear(); if (idbOK) await DB.clear().catch(() => {}); toast("已開始：雙方以現在時間開跑"); render();
    });
    ["#goRace", "#goRace2"].forEach(id => $(id) && $(id).addEventListener("click", async () => {
      if (!confirm("比賽開始？\n會清空這支手機的練習紀錄，台大、政大起跑時間設成 12/6 07:30。")) return;
      RC.startRace(); local.clear(); if (idbOK) await DB.clear().catch(() => {}); S.cpId = RC.coreCp(st()).id; saveSettings(); S.tab = "timer"; toast("已開始：07:30 起跑，交棒區計時"); render();
    }));
    RC.bindOfficialPanel && RC.bindOfficialPanel();
    ["#resync", "#resync2"].forEach(id => $(id) && $(id).addEventListener("click", () => sync(true)));
    const on = (id, ev, fn) => $(id) && $(id).addEventListener(ev, fn);
    on("#sName", "change", e => { S.name = e.target.value.trim(); saveSettings(); render(); });
    on("#sCp", "change", e => { S.cpId = e.target.value; saveSettings(); history.replaceState(null, "", "?cp=" + S.cpId + (CLOUD ? "&src=cloud" : "")); toast(CLOUD && !authorized() ? "已切換觀測站，請輸入這一站的授權碼" : "已切換觀測站"); render(); });
    on("#cGo", "click", () => doClaim($("#cCode").value, $("#cName").value));
    on("#sKm", "change", e => {
      const s = st(), err = RC.setCpKm(s, cp().id, e.target.value);
      if (err) { e.target.value = cp().km; return toast(err); }
      if (s.mode === "sim") RC.simApply(s);
      RC.save(); toast(`已設定：${cp().name}（${cp().km}K）`);
    });
    on("#sWake", "change", e => { S.wake = e.target.checked; saveSettings(); applyWake(); });
    on("#sVib", "change", e => { S.vibrate = e.target.checked; saveSettings(); });
    on("#sSnd", "change", e => { S.sound = e.target.checked; saveSettings(); });
    on("#sDeb", "change", e => { S.debounce = +e.target.value; saveSettings(); });
    on("#sOff", "change", e => { S.offsetMs = Math.round(+e.target.value) || 0; saveSettings(); render(); });
    on("#sOffl", "change", e => { S.simOffline = e.target.checked; saveSettings(); render(); if (!S.simOffline) sync(); });
    on("#sFail", "change", e => { S.simFail = e.target.checked; saveSettings(); render(); if (!S.simFail) sync(); });
    on("#wipe", "click", async () => {
      const un = unsynced().length;
      if (!confirm(un ? `還有 ${un} 筆沒有同步，清除後會遺失。確定清除？` : "清除這支手機的回報紀錄？（已寫入戰情的資料不受影響）")) return;
      local.clear(); if (idbOK) await DB.clear().catch(() => {}); toast("已清除"); render();
    });
    on("#install", "click", async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; render(); });
  }

  /* ---------- 雲端授權 ---------- */
  async function doClaim(code, name) {
    code = String(code || "").trim(); name = String(name || "").trim().slice(0, 20);
    if (!/^\d{4,8}$/.test(code)) return toast("請輸入領隊給的數字授權碼");
    if (!online()) return toast("目前離線，連上網路後再輸入授權碼");
    claimBusy = true; render();
    try {
      await RC.cloud.claim(cp().id, code, name || S.name);
      if (name) { S.name = name; saveSettings(); }
      claim = { cpId: cp().id, name: name || S.name }; S.claim = claim; saveSettings();
      toast(`✓ 已取得「${cp().name}」授權`); sync();
    } catch (e) {
      toast(e && e.code === "permission-denied" ? "授權碼不對，請向領隊確認是哪一站的碼" : "授權失敗：" + (e.code || e.message || e));
    }
    claimBusy = false; render();
  }
  const waitCloud = ms => new Promise(res => { const t0 = Date.now(), t = setInterval(() => { if ((RC.cloud && RC.cloud.ready) || Date.now() - t0 > ms) { clearInterval(t); res(); } }, 100); });

  /* ---------- 啟動 ---------- */
  async function boot() {
    try { await DB.open(); } catch (e) { idbOK = false; }
    try {
      const saved = idbOK ? await DB.getKV("settings") : JSON.parse(localStorage.getItem(LS + "settings") || "null");
      if (saved) S = Object.assign({}, DEF, saved);
      const evs = idbOK ? await DB.all() : JSON.parse(localStorage.getItem(LS + "events") || "[]");
      evs.forEach(e => local.set(e.eventId, e.syncState === "sending" ? Object.assign(e, { syncState: "saved" }) : e));   // 上次中斷的上傳改回待傳
    } catch (e) {}
    const q = new URLSearchParams(location.search);
    if (CLOUD) { render(); await waitCloud(6000); }   // 先拿到雲端的觀測站清單，自訂站點的網址才認得
    if (q.get("cp") && RC.cpById(st(), q.get("cp"))) S.cpId = q.get("cp");
    if (q.get("name")) S.name = q.get("name").slice(0, 20);
    if (!RC.cpById(st(), S.cpId)) S.cpId = RC.coreCp(st()).id;
    saveSettings();
    document.querySelectorAll("#nav button").forEach(b => b.addEventListener("click", () => { S.tab = b.dataset.tab; saveSettings(); $("#main").scrollTop = 0; render(); }));
    RC.onChange(render);
    window.addEventListener("online", () => { render(); sync(); });
    window.addEventListener("offline", render);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { applyWake(); sync(); } });
    window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; if (S.tab === "set") render(); });
    setInterval(() => { if (unsynced().length) sync(); }, 10000);
    setInterval(() => { const c = $("#clk"); if (c) c.textContent = RC.fmtClockMs(Date.now()); }, 200);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
    render(); applyWake();
    if (CLOUD) {
      let c = null; try { c = await RC.cloud.myClaim(); } catch (e) {}
      claim = c ? { cpId: c.cpId, name: c.name } : (!navigator.onLine ? S.claim || null : null);   // 離線開啟時沿用上次的授權
      S.claim = claim; saveSettings();
      claimChecked = true;
      const code = q.get("code");
      if (code) {   // 授權碼用完就從網址拿掉，避免截圖或轉傳外流
        q.delete("code"); history.replaceState(null, "", "?" + q.toString());
        if (!authorized()) await doClaim(code, S.name);
      }
      render();
    }
    sync();
    window.__scout = { S, local, sync, merged, nextLeg, get claim() { return claim; } };   // 測試用
  }
  boot();
})();
