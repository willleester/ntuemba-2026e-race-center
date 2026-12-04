/* 2026 全國E馬｜台大EMBA AI 即時戰情中心（Race Command Center）Prototype
   core.js — 共用資料模型、儲存與同步、計算邏輯、情境模擬、戰報產生、未來串接介面。
   所有時間、秒差、配速、累計成績都由這支程式計算；四個頁面共用同一份資料，不另外寫死數字。 */
(function () {
  "use strict";
  const RC = (window.RC = {});
  // 資料來源：local＝本機模擬（Prototype）；cloud＝雲端 Firestore 即時同步。網址 ?src=cloud / ?src=local 切換並記住
  const SRC_KEY = "rc2026e.source";
  RC.source = (function () {
    const q = new URLSearchParams(location.search).get("src");
    if (q === "cloud" || q === "local") { try { localStorage.setItem(SRC_KEY, q); } catch (e) {} return q; }
    try { return localStorage.getItem(SRC_KEY) || "local"; } catch (e) { return "local"; }
  })();
  RC.isCloud = RC.source === "cloud";
  const KEY = RC.isCloud ? "rc2026e.cloudcache.v1" : "rc2026e.state.v1";   // 雲端模式只存快取，不和本機模擬混在一起
  const CHANNEL = "rc2026e";
  const TEAMS = ["ntu", "nccu"];
  RC.TEAMS = TEAMS;

  /* ---------- 預設資料 ---------- */
  // 預設情境的基準棒次時間（秒，約 4:30/km 上下）。只用於「模擬資料」，不是任何選手的真實成績。
  const BASE = [1140, 1170, 1200, 1185, 1155, 1215, 1170, 1230, 1200, 1110];
  // 每棒「台大比政大快幾秒」；正數＝台大較快。
  RC.SCENARIOS = {
    seesaw:   { name: "雙方互有領先", desc: "比分來回拉鋸，領先易主多次", diff: [-12, 9, -15, 28, 13, -21, 16, -14, 11, -6] },
    "ntu-lead": { name: "台大一路領先", desc: "台大每棒都小贏，差距逐步擴大", diff: [12, 8, 15, 6, 10, 9, 14, 7, 11, 13] },
    "nccu-lead": { name: "政大一路領先", desc: "政大每棒都小贏，台大持續追趕", diff: [-10, -14, -6, -12, -9, -15, -8, -11, -7, -13] },
    comeback: { name: "台大前半落後・後半逆轉", desc: "前 5 棒累積落後，後 5 棒一路追回", diff: [-18, -22, -15, -25, -12, 24, 31, 27, 22, 18] },
    final:    { name: "最後一棒決勝負", desc: "前 9 棒差距都在 10 秒內，第 10 棒定勝負", diff: [5, -6, 4, -3, 6, -5, 3, -4, 2, 6] }
  };
  RC.STAFF_MODES = {
    1: { name: "1 位標兵｜基本戰情", cps: ["cp42"] },
    2: { name: "2 位標兵｜進階戰情", cps: ["cp21", "cp42"] },
    3: { name: "3 位標兵｜完整戰情", cps: ["cp21", "cp35", "cp42"] }
  };
  const SIM_START = Date.parse("2026-12-06T07:30:00+08:00");   // 全馬 A 組起跑（模擬用）

  function defaultCheckpoints() {
    return [
      { id: "cp21", name: "2.1K 觀測站", km: 2.1, enabled: false, paused: false, core: false, reporter: "標兵 A", activeFrom: 1, activeTo: null },
      { id: "cp35", name: "3.5K 觀測站", km: 3.5, enabled: false, paused: false, core: false, reporter: "標兵 B", activeFrom: 1, activeTo: null },
      { id: "cp42", name: "4.2K 終點／交棒區", km: 4.2, enabled: true, paused: false, core: true, reporter: "標兵 C", activeFrom: 1, activeTo: null }
    ];
  }
  function defaultState() {
    return {
      v: 1,
      raceId: "2026-national-emba-full-A",
      title: "2026 全國EMBA校園馬拉松接力賽・全馬 A 組",
      legs: 10, legKm: 4.2,
      teams: {
        ntu: { id: "ntu", name: "台大", full: "台大 全馬隊", start: SIM_START, runners: Array.from({ length: 10 }, (_, i) => `台大 第 ${i + 1} 棒`) },
        nccu: { id: "nccu", name: "政大", full: "政大 全馬隊", start: SIM_START, runners: Array(10).fill("") }
      },
      checkpoints: defaultCheckpoints(),
      staffMode: 1,                   // 12/4 Will：大會成績每 5 分鐘抓得到，改成一位標兵（交棒區）就夠
      events: [],
      estimates: { ntu: BASE.slice(), nccu: BASE.slice(), nccuRange: 10 },
      assumedPace: 270,               // 概估距離用的假設配速（秒／公里）
      mode: "sim",                    // sim＝情境模擬；manual＝手動標兵體驗／實際回報
      sim: { scenario: "seesaw", clock: 0, speed: 60 },
      updatedAt: Date.now()
    };
  }

  /* ---------- 儲存與同步（同一瀏覽器的不同頁面、分頁） ---------- */
  let state = null;
  const listeners = [];
  const bc = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL) : null;
  RC.load = function () {
    try { const raw = localStorage.getItem(KEY); if (raw) state = Object.assign(defaultState(), JSON.parse(raw)); } catch (e) { /* 私密模式等讀不到時用預設 */ }
    if (!state) {
      state = defaultState();
      if (RC.isCloud) { state.mode = "manual"; state.events = []; }   // 等雲端資料載入
      else { RC.simSetScenario("seesaw", true); RC.simJumpDefault(true); }
    }
    if (RC.isCloud) state.mode = "manual";
    return state;
  };
  // 雲端快照進來時整份替換（cloud.js 呼叫）；只寫快取、通知畫面，不回寫雲端
  RC.replaceState = function (next) {
    state = Object.assign(defaultState(), next, { mode: RC.isCloud ? "manual" : next.mode });
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
    listeners.forEach(fn => fn(state));
  };
  RC.defaultState = defaultState;
  RC.get = () => state || RC.load();
  RC.save = function (silent) {
    state.updatedAt = Date.now();
    if (RC.isCloud && RC.onLocalSave) { RC.onLocalSave(state); return; }   // 雲端模式：由 cloud.js 決定寫回雲端或還原
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* 存不了時仍可在本頁操作 */ }
    if (bc) bc.postMessage({ type: "update", at: state.updatedAt });
    if (!silent) listeners.forEach(fn => fn(state));
  };
  RC.onChange = fn => listeners.push(fn);
  function reloadFromStorage() {
    try { const raw = localStorage.getItem(KEY); if (raw) state = Object.assign(defaultState(), JSON.parse(raw)); } catch (e) {}
    listeners.forEach(fn => fn(state));
  }
  if (bc) bc.onmessage = e => { if (e.data && e.data.type === "update") reloadFromStorage(); };
  window.addEventListener("storage", e => { if (e.key === KEY) reloadFromStorage(); });
  RC.resetAll = function () { state = defaultState(); RC.simSetScenario("seesaw", true); RC.simJumpDefault(true); RC.save(); };

  /* ---------- 格式 ---------- */
  const pad = n => String(n).padStart(2, "0");
  RC.fmtHMS = s => { if (s == null || isNaN(s)) return "—"; s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return `${h}:${pad(m)}:${pad(x)}`; };
  RC.fmtMS = s => { if (s == null || isNaN(s)) return "—"; s = Math.round(s); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
  RC.fmtPace = spk => { if (spk == null || !isFinite(spk)) return "—"; const s = Math.round(spk); return `${Math.floor(s / 60)}'${pad(s % 60)}"`; };
  RC.fmtClock = ms => { if (ms == null) return "—"; const d = new Date(ms + 8 * 3600e3); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };
  RC.fmtClockMs = ms => { if (ms == null) return "—"; const d = new Date(ms + 8 * 3600e3); return `${RC.fmtClock(ms)}.${String(d.getUTCMilliseconds()).padStart(3, "0").slice(0, 1)}`; };
  RC.fmtSigned = s => s == null ? "—" : (Math.round(s) > 0 ? "+" : Math.round(s) < 0 ? "−" : "±") + Math.abs(Math.round(s));
  RC.advText = s => { if (s == null) return "—"; const r = Math.round(s); return r > 0 ? `台大領先 ${r} 秒` : r < 0 ? `台大落後 ${-r} 秒` : "雙方平手"; };
  RC.gainText = s => { if (s == null) return "—"; const r = Math.round(s); return r > 0 ? `追回／拉開 ${r} 秒` : r < 0 ? `損失 ${-r} 秒` : "持平"; };
  RC.advClass = s => s == null ? "na" : Math.round(s) > 0 ? "up" : Math.round(s) < 0 ? "down" : "tie";
  RC.parseClock = (txt, refMs) => {   // "07:58:12.3" → 同一天的 ms（台灣時間）
    const m = String(txt).trim().match(/^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
    if (!m) return null;
    const base = new Date((refMs || Date.now()) + 8 * 3600e3);
    const day = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()) - 8 * 3600e3;
    return day + ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 + (m[4] ? Math.round(+("0." + m[4]) * 1000) : 0);
  };

  /* ---------- 觀測站 ---------- */
  RC.cpById = (st, id) => st.checkpoints.find(c => c.id === id);
  RC.cpsSorted = st => st.checkpoints.slice().sort((a, b) => a.km - b.km);
  RC.hasData = (st, cpId) => st.events.some(e => e.checkpointId === cpId && e.status !== "void");
  // 畫面要呈現的觀測站：啟用中，或停用但有歷史資料（未啟用且沒資料的不顯示空白欄位）
  RC.cpsShown = st => RC.cpsSorted(st).filter(c => c.enabled || RC.hasData(st, c.id));
  RC.coreCp = st => st.checkpoints.find(c => c.core) || RC.cpsSorted(st).slice(-1)[0];
  RC.cpActiveForLeg = (cp, leg) => leg >= (cp.activeFrom || 1) && (cp.activeTo == null || leg <= cp.activeTo);
  RC.expectedReports = st => {    // 依啟用期間計算預計回報筆數（未啟用期間不算漏報）
    let n = 0;
    st.checkpoints.forEach(cp => { for (let L = 1; L <= st.legs; L++) if ((cp.enabled || cp.activeTo != null) && RC.cpActiveForLeg(cp, L)) n += 2; });
    return n;
  };
  RC.setStaffMode = function (st, n) {
    st.staffMode = n;
    const want = RC.STAFF_MODES[n].cps;
    st.checkpoints.forEach(cp => { cp.enabled = want.includes(cp.id) || cp.core; cp.activeFrom = 1; cp.activeTo = null; cp.paused = false; });
  };

  // 設定觀測站實際位置（現場勘查後填入）。交棒區固定為每棒終點；回傳錯誤訊息或 null
  RC.setCpKm = function (st, id, km) {
    const cp = RC.cpById(st, id); if (!cp) return "找不到觀測站";
    if (cp.core) return `交棒區固定在每棒終點 ${st.legKm}K`;
    const v = Math.round(+km * 100) / 100;
    if (!(v > 0 && v < st.legKm)) return `公里數要大於 0、小於 ${st.legKm}`;
    const clash = st.checkpoints.find(c => c !== cp && Math.abs(c.km - v) < 0.1);
    if (clash) return `和「${clash.name}」（${clash.km}K）太近，至少相隔 0.1K`;
    const autoName = /^[\d.]+K 觀測站$/.test(cp.name);   // 名稱還是預設格式就跟著改
    cp.km = v; if (autoName) cp.name = `${v}K 觀測站`;
    return null;
  };

  /* ---------- 計算 ---------- */
  const TIMED = e => e.status === "ok" || e.status === "flag";
  // 大會正式成績（official.js 每分鐘讀一次）：交棒區有大會時間就用大會的，蓋過標兵按的時間。只在記憶體，不寫回雲端。
  RC.official = { events: [], bibs: {}, teams: [], updated: null, error: null };
  const offEv = (st, team, leg, cpId) => {
    if (st.mode === "sim" || !RC.official.events.length || cpId !== RC.coreCp(st).id) return null;
    const e = RC.official.events.find(x => x.teamId === team && x.legNumber === leg);
    return e ? Object.assign({}, e, { checkpointId: cpId, observedAt: st.teams[team].start + e.cumSec * 1000 }) : null;
  };
  RC.officialEvent = offEv;
  // 某隊某棒某觀測站的有效觀測（同一格有多筆時取最後回報那筆，並列為異常）
  RC.obsEvent = (st, team, leg, cpId) => {
    const o = offEv(st, team, leg, cpId); if (o) return o;
    let best = null;
    for (const e of st.events) if (e.teamId === team && e.legNumber === leg && e.checkpointId === cpId && TIMED(e) && (!best || e.reportedAt >= best.reportedAt)) best = e;
    return best;
  };
  RC.cellEvent = (st, team, leg, cpId) => {   // 包含「漏記待補登」
    const o = offEv(st, team, leg, cpId); if (o) return o;
    let best = null;
    for (const e of st.events) if (e.teamId === team && e.legNumber === leg && e.checkpointId === cpId && e.status !== "void" && (!best || e.reportedAt >= best.reportedAt)) best = e;
    return best;
  };
  RC.cum = (st, team, leg, cpId) => { const e = RC.obsEvent(st, team, leg, cpId); return e ? (e.observedAt - st.teams[team].start) / 1000 : null; };
  RC.finishCum = (st, team, leg) => leg <= 0 ? 0 : RC.cum(st, team, leg, RC.coreCp(st).id);
  RC.legTime = (st, team, leg) => { const a = RC.finishCum(st, team, leg - 1), b = RC.finishCum(st, team, leg); return a != null && b != null ? b - a : null; };
  RC.legElapsedAt = (st, team, leg, cpId) => { const a = RC.finishCum(st, team, leg - 1), b = RC.cum(st, team, leg, cpId); return a != null && b != null ? b - a : null; };
  RC.adv = (st, leg, cpId) => { const a = RC.cum(st, "ntu", leg, cpId), b = RC.cum(st, "nccu", leg, cpId); return a != null && b != null ? b - a : null; };
  RC.legAdv = (st, leg) => leg <= 0 ? 0 : RC.adv(st, leg, RC.coreCp(st).id);
  RC.legContrib = (st, leg) => { const a = RC.legAdv(st, leg - 1), b = RC.legAdv(st, leg); return a != null && b != null ? b - a : null; };
  // 全場觀測點序列（依棒次、公里排序）
  RC.points = st => {
    const out = [], cps = RC.cpsShown(st);
    for (let L = 1; L <= st.legs; L++) for (const cp of cps) {
      const ntu = RC.cum(st, "ntu", L, cp.id), nccu = RC.cum(st, "nccu", L, cp.id);
      out.push({ leg: L, cp, km: cp.km, x: (L - 1) + cp.km / st.legKm, ntu, nccu, adv: ntu != null && nccu != null ? nccu - ntu : null });
    }
    return out;
  };
  RC.teamProgress = (st, team) => {
    let last = null;
    for (const p of RC.points(st)) if (p[team] != null) last = p;
    const core = RC.coreCp(st).id;
    if (!last) return { started: true, leg: 1, lastPoint: null, legsDone: 0, cum: null };
    const legsDone = Array.from({ length: st.legs }, (_, i) => i + 1).filter(L => RC.finishCum(st, team, L) != null).length;
    const atCore = last.cp.id === core;
    return { leg: atCore ? Math.min(last.leg + 1, st.legs) : last.leg, finished: atCore && last.leg === st.legs, lastPoint: last, legsDone, cum: last[team], lastObs: RC.obsEvent(st, team, last.leg, last.cp.id) };
  };
  RC.comparable = st => {   // 最新可比較觀測點，與上一個可比較點的變化
    const pts = RC.points(st).filter(p => p.adv != null);
    const cur = pts[pts.length - 1] || null, prev = pts[pts.length - 2] || null;
    return { cur, prev, change: cur && prev ? cur.adv - prev.adv : cur ? cur.adv : null, all: pts };
  };
  RC.waiting = st => {     // 一隊已通過、另一隊尚未通過的最新觀測點
    const pts = RC.points(st); const c = RC.comparable(st).cur;
    const after = pts.filter(p => !c || p.x > c.x);
    const one = after.filter(p => (p.ntu != null) !== (p.nccu != null)).pop();
    if (!one) return null;
    return { point: one, passed: one.ntu != null ? "ntu" : "nccu", waitFor: one.ntu != null ? "nccu" : "ntu" };
  };
  RC.gapMeters = (st, sec) => sec == null ? null : Math.round(Math.abs(sec) / st.assumedPace * 1000);
  RC.focusLeg = st => {   // 預設顯示的「本棒」：最新可比較點所在棒；若已交棒則看下一棒有沒有新資料
    const c = RC.comparable(st).cur, w = RC.waiting(st);
    if (w) return w.point.leg;
    if (!c) return 1;
    return c.cp.id === RC.coreCp(st).id && c.leg < st.legs && RC.points(st).some(p => p.leg === c.leg + 1 && (p.ntu != null || p.nccu != null)) ? c.leg + 1 : c.leg;
  };
  RC.legStatus = (st, leg) => {
    const fin = t => RC.finishCum(st, t, leg) != null;
    const any = t => RC.cpsShown(st).some(cp => RC.cum(st, t, leg, cp.id) != null) || fin(t);
    const missed = TEAMS.some(t => st.checkpoints.some(cp => { const e = RC.cellEvent(st, t, leg, cp.id); return e && e.status === "missed"; }));
    if (fin("ntu") && fin("nccu")) return { k: "done", t: missed ? "完成・有漏記" : "完成" };
    if (any("ntu") || any("nccu")) return { k: "live", t: "進行中" };
    if (leg === 1 || RC.finishCum(st, "ntu", leg - 1) != null || RC.finishCum(st, "nccu", leg - 1) != null) return { k: "next", t: "已接棒・待回報" };
    return { k: "wait", t: "尚未開始" };
  };
  RC.segments = (st, team, leg) => {   // 本棒各分段（起點＝上一棒交棒）
    const cps = RC.cpsShown(st), out = [];
    let pk = 0, pt = RC.finishCum(st, team, leg - 1);
    for (const cp of cps) {
      const t = RC.cum(st, team, leg, cp.id);
      out.push({ cp, from: pk, to: cp.km, sec: t != null && pt != null ? t - pt : null, pace: t != null && pt != null ? (t - pt) / (cp.km - pk) : null });
      if (t != null) { pk = cp.km; pt = t; } else { pk = cp.km; pt = null; }   // 缺資料時不跨段推算
    }
    return out;
  };
  RC.trendStats = st => {
    const pts = RC.comparable(st).all;
    if (!pts.length) return null;
    let maxLead = null, maxBehind = null, flips = [];
    pts.forEach((p, i) => {
      if (p.adv > 0 && (!maxLead || p.adv > maxLead.adv)) maxLead = p;
      if (p.adv < 0 && (!maxBehind || p.adv < maxBehind.adv)) maxBehind = p;
      const q = pts[i - 1];
      if (q && Math.sign(Math.round(q.adv)) !== Math.sign(Math.round(p.adv)) && Math.round(p.adv) !== 0) flips.push(p);
    });
    let bestLeg = null, worstLeg = null;
    for (let L = 1; L <= st.legs; L++) { const c = RC.legContrib(st, L); if (c == null) continue; if (!bestLeg || c > bestLeg.c) bestLeg = { L, c }; if (!worstLeg || c < worstLeg.c) worstLeg = { L, c }; }
    return { maxLead, maxBehind, flips, bestLeg, worstLeg };
  };
  RC.projection = st => {   // 已完成棒次實際＋未完成棒次預估（進行中的棒次只用預估，不重複計算）
    const est = st.estimates, R = est.nccuRange || 0;
    const legs = Array.from({ length: st.legs }, (_, i) => i + 1);
    const done = t => legs.filter(L => RC.legTime(st, t, L) != null);
    const actual = t => done(t).reduce((s, L) => s + RC.legTime(st, t, L), 0);
    const rest = t => legs.filter(L => RC.legTime(st, t, L) == null);
    const nccuMissing = rest("nccu").some(L => !(est.nccu[L - 1] > 0));
    const ntuMissing = rest("ntu").some(L => !(est.ntu[L - 1] > 0));
    const sum = (t, f) => rest(t).reduce((s, L) => s + f(L), 0);
    const mk = (fN, fC) => {
      if (ntuMissing || nccuMissing) return null;
      const ntu = actual("ntu") + sum("ntu", fN), nccu = actual("nccu") + sum("nccu", fC);
      return { ntu, nccu, adv: nccu - ntu };
    };
    const base = mk(L => est.ntu[L - 1], L => est.nccu[L - 1]);
    const opt = mk(L => est.ntu[L - 1] * 0.995, L => est.nccu[L - 1] + R);
    const con = mk(L => est.ntu[L - 1] * 1.005, L => est.nccu[L - 1] - R);
    const remaining = Math.max(rest("ntu").length, rest("nccu").length);
    const nowAdv = RC.legAdv(st, Math.min(done("ntu").length, done("nccu").length));
    return { base, opt, con, remaining, nowAdv, done: { ntu: done("ntu").length, nccu: done("nccu").length }, insufficient: nccuMissing || ntuMissing };
  };
  // 資料檢查：重複、時間倒退、配速不合理、漏記待補登
  RC.anomalies = st => {
    const out = [];
    for (const t of TEAMS) for (let L = 1; L <= st.legs; L++) for (const cp of st.checkpoints) {
      const cell = st.events.filter(e => e.teamId === t && e.legNumber === L && e.checkpointId === cp.id && e.status !== "void");
      if (cell.filter(TIMED).length > 1) out.push({ k: "dup", t, L, cp, msg: `重複回報 ${cell.filter(TIMED).length} 筆（採用最後一筆）` });
      if (cell.some(e => e.status === "missed")) out.push({ k: "missed", t, L, cp, msg: "漏記待補登" });
      if (cell.some(e => e.status === "flag")) out.push({ k: "flag", t, L, cp, msg: "標記為異常待確認" });
    }
    for (const t of TEAMS) for (let L = 1; L <= st.legs; L++) for (const s of RC.segments(st, t, L)) {
      if (s.pace == null) continue;
      if (s.pace <= 0) out.push({ k: "order", t, L, cp: s.cp, msg: "時間比前一個觀測點還早（可能棒次或時間錯誤）" });
      else if (s.pace < 150) out.push({ k: "fast", t, L, cp: s.cp, msg: `分段配速 ${RC.fmtPace(s.pace)}/km 過快，請確認` });
      else if (s.pace > 720) out.push({ k: "slow", t, L, cp: s.cp, msg: `分段配速 ${RC.fmtPace(s.pace)}/km 過慢，可能漏記` });
    }
    return out;
  };

  /* ---------- 回報（標兵） ---------- */
  let seq = 0;
  const newId = () => `ev-${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  RC.nextLeg = (st, team, cpId) => { for (let L = 1; L <= st.legs; L++) if (!RC.cellEvent(st, team, L, cpId)) return L; return null; };
  RC.makeEvent = (st, o) => {
    const cp = RC.cpById(st, o.checkpointId);
    return {
      eventId: o.eventId || newId(), raceId: st.raceId, teamId: o.teamId, legNumber: o.legNumber,
      runnerName: st.teams[o.teamId].runners[o.legNumber - 1] || "", checkpointId: cp.id, checkpointDistance: cp.km,
      observedAt: o.observedAt ?? null, reportedAt: o.reportedAt ?? Date.now(), reporterId: o.reporterId || cp.reporter,
      status: o.status || "ok", source: o.source || "manual", estimatedTime: st.estimates[o.teamId]?.[o.legNumber - 1] ?? null, synced: false
    };
  };
  RC.report = function (team, cpId, observedAt, opts = {}) {
    const st = RC.get();
    const leg = opts.leg || RC.nextLeg(st, team, cpId);
    if (!leg) return { ok: false, reason: "done" };
    const ev = RC.makeEvent(st, { teamId: team, legNumber: leg, checkpointId: cpId, observedAt, status: opts.status || "ok", source: "manual" });
    st.events.push(ev);
    RC.save();
    RC.api.report(ev);   // 未來：POST 到 Cloud Run；現在只記在本機
    return { ok: true, ev };
  };
  RC.undoLast = function (cpId, team) {
    const st = RC.get();
    const mine = st.events.filter(e => e.checkpointId === cpId && e.status !== "void" && (!team || e.teamId === team) && e.source !== "sim");
    const last = mine.sort((a, b) => b.reportedAt - a.reportedAt)[0];
    if (!last) return null;
    last.status = "void"; last.voidedAt = Date.now(); RC.save();
    return last;
  };
  RC.updateEvent = function (eventId, patch) {
    const st = RC.get(); const e = st.events.find(x => x.eventId === eventId); if (!e) return null;
    Object.assign(e, patch, { editedAt: Date.now() });
    if (patch.legNumber) e.runnerName = st.teams[e.teamId].runners[patch.legNumber - 1] || "";
    RC.save(); return e;
  };

  // 模擬「Race API 寫入」：以 eventId 為鍵 upsert，重複上傳同一筆不會產生重複資料（冪等）
  RC.upsertEvent = function (ev) {
    const st = RC.get();
    const clean = Object.assign({}, ev); delete clean.syncState; delete clean.lastError;
    clean.synced = true; clean.serverAt = Date.now();
    const i = st.events.findIndex(e => e.eventId === ev.eventId);
    if (i >= 0) { if ((st.events[i].rev || 0) > (ev.rev || 0)) return st.events[i]; st.events[i] = clean; }
    else st.events.push(clean);
    RC.save(); return clean;
  };

  /* ---------- 情境模擬 ---------- */
  function rng(seed) { return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  RC.simTimeline = function (st) {   // 依情境產生每隊每棒每個啟用觀測站的通過秒數（相對起跑）
    const sc = RC.SCENARIOS[st.sim.scenario] || RC.SCENARIOS.seesaw;
    const seed = [...st.sim.scenario].reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
    const rShape = rng(seed), rDelay = rng(seed + 99);   // 分開兩組亂數：標兵人數改變時，同一情境的配速分配不變
    const legT = { nccu: BASE.slice(), ntu: BASE.map((b, i) => b - sc.diff[i]) };
    const cps = RC.cpsSorted(st).filter(c => c.enabled);
    const out = [];
    for (const t of TEAMS) {
      let acc = 0;
      for (let L = 1; L <= st.legs; L++) {
        const lt = legT[t][L - 1], shape = (rShape() - 0.5) * 0.012;   // 本棒配速分配（約 ±0.6%）：正值＝前段較慢
        for (const cp of cps) {
          const x = cp.km / st.legKm, f = x + shape * x * (1 - x) * 4;
          out.push({ t, L, cp: cp.id, sec: acc + lt * f, delay: 2 + rDelay() * 5 });
        }
        acc += lt;
      }
    }
    return out.sort((a, b) => a.sec - b.sec);
  };
  RC.simApply = function (st) {
    st.events = st.events.filter(e => e.source !== "sim");
    if (st.mode !== "sim") return;
    for (const x of RC.simTimeline(st)) {
      if (x.sec > st.sim.clock) break;
      const obs = st.teams[x.t].start + Math.round(x.sec * 1000);
      st.events.push(RC.makeEvent(st, { eventId: `sim-${x.t}-${x.L}-${x.cp}`, teamId: x.t, legNumber: x.L, checkpointId: x.cp, observedAt: obs, reportedAt: obs + Math.round(x.delay * 1000), source: "sim" }));
    }
  };
  RC.simSetScenario = function (id, silent) {
    const st = RC.get(); st.mode = "sim"; st.sim.scenario = id;
    st.events = st.events.filter(e => e.source !== "sim");
    TEAMS.forEach(t => { st.teams[t].start = SIM_START; });
    st.estimates.ntu = BASE.slice(); st.estimates.nccu = BASE.slice();
    RC.simApply(st); if (!silent) RC.save();
  };
  RC.simSetClock = function (sec, silent) { const st = RC.get(); st.mode = "sim"; st.sim.clock = Math.max(0, sec); RC.simApply(st); if (!silent) RC.save(); };
  RC.simEnd = st => { const tl = RC.simTimeline(st); return tl.length ? tl[tl.length - 1].sec : 0; };
  RC.simNextPoint = function () { const st = RC.get(); const n = RC.simTimeline(st).find(x => x.sec > st.sim.clock + 0.001); if (n) RC.simSetClock(n.sec + 0.5); };
  RC.simLegDone = (st, L) => { const tl = RC.simTimeline(st).filter(x => x.L === L && x.cp === RC.coreCp(st).id); return Math.max(...tl.map(x => x.sec)); };
  RC.simNextLeg = function () {
    const st = RC.get();
    for (let L = 1; L <= st.legs; L++) { const done = RC.simLegDone(st, L); if (done > st.sim.clock + 0.001) return RC.simSetClock(done + 0.5); }
  };
  RC.simJumpLeg = function (L) { const st = RC.get(); RC.simSetClock(L <= 1 ? 1 : RC.simLegDone(st, L - 1) + 1); };
  RC.simJumpDefault = function (silent) {   // 開站預設：雙方互有領先・第 5 棒雙方都通過 3.5K（3 位標兵時），其他配置看第 5 棒中段
    const st = RC.get(); const tl = RC.simTimeline(st);
    const cp = st.checkpoints.find(c => c.id === "cp35" && c.enabled) || st.checkpoints.find(c => c.id === "cp21" && c.enabled);
    let target;
    if (cp) target = Math.max(...tl.filter(x => x.L === 5 && x.cp === cp.id).map(x => x.sec)) + 3;
    else target = RC.simLegDone(st, 4) + 600;
    RC.simSetClock(target, silent);
  };
  RC.startManual = function (startMs) {   // 手動標兵體驗／實際回報：清掉模擬資料，以指定時間開跑
    const st = RC.get(); st.mode = "manual";
    st.events = [];   // 新的一場：模擬與舊的手動資料都清掉
    TEAMS.forEach(t => { st.teams[t].start = startMs || Date.now(); });
    RC.save();
  };
  // 12/6 正式比賽：A 組 07:30 鳴槍，一位標兵在交棒區（大會成績會自動補上、校正）
  RC.RACE_START = SIM_START;
  RC.startRace = function () {
    const st = RC.get(); RC.setStaffMode(st, 1); RC.startManual(RC.RACE_START);
  };

  /* ---------- AI 戰報（模擬：規則＋範本，數字全部來自上面的計算） ---------- */
  // 依「之前／之後」的差距選動詞：落後時變好＝追回，領先時變好＝拉開；變差同理
  RC.moveText = (before, after) => {
    const d = Math.round(after - before), n = Math.abs(d);
    if (d === 0) return "差距持平";
    if (d > 0) return before < 0 ? `追回 ${n} 秒` : `再拉開 ${n} 秒`;
    return before > 0 ? `被追近 ${n} 秒` : `再被拉開 ${n} 秒`;
  };
  RC.report_line = function (st) {
    const c = RC.comparable(st), w = RC.waiting(st), L = RC.focusLeg(st), stats = RC.trendStats(st);
    const lines = [`【全國 E 即時戰報｜第 ${L} 棒】`];
    if (!c.cur) { lines.push("比賽剛開始，等待第一個觀測點雙方都通過後計算差距。"); }
    else {
      const p = c.cur, r = Math.round(p.adv);
      lines.push(r === 0 ? `台大與政大在第 ${p.leg} 棒 ${p.cp.name.replace("觀測站", "").trim()} 同時通過，目前平手！`
        : `台大目前在第 ${p.leg} 棒 ${p.cp.km}K ${r > 0 ? "領先" : "落後"}政大 ${Math.abs(r)} 秒${r > 0 ? "！" : "，持續追趕中！"}`);
      const lc = RC.legContrib(st, p.cp.core ? p.leg : p.leg - 1), prevLeg = p.cp.core ? p.leg : p.leg - 1;
      if (lc != null && prevLeg >= 1) {
        const before = RC.legAdv(st, prevLeg - 1), after = RC.legAdv(st, prevLeg);
        const flip = before != null && Math.sign(Math.round(before)) !== Math.sign(Math.round(after)) && Math.round(after) !== 0 && Math.round(before) !== 0;
        lines.push(`第 ${prevLeg} 棒${RC.moveText(before, after)}${flip ? (after > 0 ? "，完成逆轉！" : "，領先易主。") : "。"}`);
      }
      if (!p.cp.core) {
        const startAdv = RC.legAdv(st, p.leg - 1);
        if (startAdv != null) lines.push(`第 ${p.leg} 棒接棒時${RC.advText(startAdv).replace("台大", "")}，到 ${p.cp.km}K ${RC.moveText(startAdv, p.adv)}。`);
      }
      if (stats && stats.flips.length) lines.push(`全場領先易主 ${stats.flips.length} 次。`);
    }
    if (w) lines.push(`${st.teams[w.passed].name}已通過第 ${w.point.leg} 棒 ${w.point.cp.km}K，等待${st.teams[w.waitFor].name}通過後更新差距。`);
    const pj = RC.projection(st);
    if (pj.base && pj.remaining > 0) lines.push(`依賽前預估，剩 ${pj.remaining} 棒，完賽預估${RC.advText(pj.base.adv).replace("台大", "台大")}（估算，僅供參考）。`);
    lines.push(c.cur && c.cur.adv < 0 ? "差距還在可追範圍，台大穩住節奏，加油！" : "雙方競爭依然激烈，台大加油！");
    lines.push("（AI 戰報模擬：依標兵回報由程式計算，非正式成績）");
    return lines.join("\n");
  };
  RC.analysis = function (st) {   // 教練頁的 AI 戰情分析（模擬）
    const out = [], c = RC.comparable(st), pj = RC.projection(st), stats = RC.trendStats(st);
    if (!c.cur) return ["目前還沒有雙方都通過的觀測點，無法分析。"];
    out.push(`<b>整體情勢：</b>最新可比較點為第 ${c.cur.leg} 棒 ${c.cur.cp.km}K，${RC.advText(c.cur.adv)}。`);
    const recent = []; for (let L = 1; L <= st.legs; L++) { const v = RC.legContrib(st, L); if (v != null) recent.push({ L, v }); }
    const last3 = recent.slice(-3);
    if (last3.length) out.push(`<b>最近攻防：</b>${last3.map(x => `第 ${x.L} 棒 ${RC.fmtSigned(x.v)} 秒`).join("、")}${last3.length >= 2 ? (last3.every(x => x.v > 0) ? "，連續追回中。" : last3.every(x => x.v < 0) ? "，連續失分，需留意。" : "，互有攻防。") : "。"}`);
    const L = RC.focusLeg(st), seg = RC.cpsShown(st).length >= 2 ? RC.segments(st, "ntu", L).map((s, i) => ({ s, o: RC.segments(st, "nccu", L)[i] })) : [];
    const segTxt = seg.filter(x => x.s.sec != null && x.o.sec != null).map(x => `${x.s.from}–${x.s.to}K ${RC.fmtSigned(x.o.sec - x.s.sec)} 秒`);
    if (segTxt.length) out.push(`<b>第 ${L} 棒分段：</b>${segTxt.join("、")}（正值＝台大較快）。`);
    else if (RC.cpsShown(st).length < 2) out.push("<b>分段：</b>目前只有交棒區觀測站，無法分析棒次中段的攻防；需要時可在棒次中段增加標兵。");
    if (stats && stats.bestLeg) out.push(`<b>關鍵棒次：</b>單棒最大追回為第 ${stats.bestLeg.L} 棒 ${RC.fmtSigned(stats.bestLeg.c)} 秒${stats.worstLeg && stats.worstLeg.c < 0 ? `；最大失分為第 ${stats.worstLeg.L} 棒 ${RC.fmtSigned(stats.worstLeg.c)} 秒` : ""}。`);
    if (pj.base) {
      const per = pj.remaining ? Math.abs(pj.nowAdv ?? 0) / pj.remaining : 0;
      out.push(`<b>剩餘壓力：</b>剩 ${pj.remaining} 棒。基準預估完賽${RC.advText(pj.base.adv)}（樂觀 ${RC.fmtSigned(pj.opt.adv)}、保守 ${RC.fmtSigned(pj.con.adv)} 秒）。${(pj.nowAdv ?? 0) < 0 && pj.remaining ? `若要追平，平均每棒約需追回 ${Math.ceil(per)} 秒。` : (pj.nowAdv ?? 0) > 0 && pj.remaining ? `目前領先，平均每棒可容許落後約 ${Math.floor(per)} 秒。` : ""}`);
    } else out.push("<b>剩餘壓力：</b>政大或台大的剩餘預估成績不完整，資料不足，不做完賽推估。");
    out.push("<b>提醒：</b>以上依已回報的觀測資料計算；請每位選手照自己的能力配速，不要為了追秒數超出身體負荷。最終戰術由領隊與教練決定。");
    return out;
  };

  /* ---------- 未來串接介面（Prototype 階段只在本機運作） ---------- */
  RC.api = {
    endpoint: null,   // 未來：Cloud Run API 位址，例如 https://<service>.run.app
    // 標兵回報 API：POST /races/{raceId}/events（需標兵身分驗證 token）；斷線時先存本機佇列，恢復連線後重送
    async report(ev) { if (!this.endpoint) return { local: true }; /* fetch(`${this.endpoint}/races/${ev.raceId}/events`, { method: "POST", body: JSON.stringify(ev) }) */ },
    // 賽事資料讀取 API：GET /races/{raceId}
    async fetchRace() { return RC.get(); },
    // 即時資料訂閱：目前用 BroadcastChannel（同一瀏覽器）；未來改 Firestore onSnapshot
    subscribe(fn) { RC.onChange(fn); },
    // GPT 戰情分析：未來由後端呼叫，前端只送計算好的數據快照（不把 API Key 放前端）
    async analyze() { return RC.analysis(RC.get()); },
    // LINE Bot 戰報推播：未來由後端推送到標兵群／代表隊群
    async pushLine(text) { return { ok: false, reason: "Prototype 尚未串接 LINE Bot" }; }
  };

  RC.load();
})();
