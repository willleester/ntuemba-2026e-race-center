/* 大會正式成績（focusline）→ 戰情中心
   ntuemba-2026e 網站的 GitHub Actions 在 12/6 每 5 分鐘抓大會成績，存成 data/score.json（含 A 組全部隊伍）。
   這裡每分鐘讀一次，把台大、政大每一棒的大會時間放進 RC.official.events；交棒區有大會時間就用大會的。
   - 台大隊號：用 score.json 裡台大自己的紀錄自動找。
   - 政大隊號：大會資料沒有校名，由領隊在「設定」選一次（存在這支手機）。
   大會成績是公開資料；這裡只讀不寫，不需要任何金鑰。 */
(function () {
  "use strict";
  if (!window.RC) return;
  const q = new URLSearchParams(location.search);
  const SRC = q.get("score") || "https://willleester.github.io/ntuemba-2026e/data/score.json";
  const BIB_KEY = "rc2026e.nccuBib";
  const O = RC.official;
  try { O.nccuBib = localStorage.getItem(BIB_KEY) || ""; } catch (e) { O.nccuBib = ""; }
  let A = [], ours = new Set();

  const secs = t => { const m = /^(\d+):(\d{2}):(\d{2})(\.\d+)?$/.exec(String(t || "").trim()); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + (m[4] ? +m[4] : 0) : null; };
  const split = n => { const m = /^(.+?)-(\d+)$/.exec(String(n || "").trim()); return m ? [m[1], +m[2]] : [String(n || "").trim(), 0]; };
  const names = s => String(s || "").split(/[、,，/\s]+/).filter(Boolean);

  // 一隊的每棒累計秒數。大會每棒的時間可能是「單棒」或「累計」，用第 1、2 棒的比例判斷。
  function legsOf(bib) {
    const t = {}; let total = null, rank = null, members = [];
    for (const [num, name, gun, sort] of A) {
      const [b, L] = split(num); if (b !== bib) continue;
      const s = secs(gun);
      if (L) { if (s != null) t[L] = { s, name }; }
      else { members = names(name); if (s != null) { total = s; rank = sort; } }
    }
    const Ls = Object.keys(t).map(Number).sort((a, b) => a - b);
    const cumulative = !!t[1] && Ls.some(L => L >= 2 && t[L].s >= 1.5 * t[1].s);
    const out = [];
    if (cumulative) Ls.forEach(L => out.push({ L, cum: t[L].s, name: t[L].name }));
    else { let acc = 0; for (let L = 1; L <= RC.get().legs; L++) { if (!t[L]) break; acc += t[L].s; out.push({ L, cum: acc, name: t[L].name }); } }
    const last = RC.get().legs;
    if (total != null && !out.some(x => x.L === last)) out.push({ L: last, cum: total, name: "" });
    return { legs: out, total, rank, members: members.length ? members : Ls.map(L => t[L].name) };
  }

  function teamsList() {
    const m = new Map();
    for (const [num, name] of A) {
      const [b, L] = split(num); if (!b) continue;
      const x = m.get(b) || { bib: b, team: [], leg: [] };
      if (L) x.leg[L - 1] = name; else x.team = names(name);
      m.set(b, x);
    }
    return [...m.values()].map(x => ({ bib: x.bib, names: x.team.length ? x.team : x.leg.filter(Boolean) })).sort((a, b) => a.bib.localeCompare(b.bib, "en", { numeric: true }));
  }

  function rebuild() {
    O.teams = teamsList();
    const votes = {};
    for (const [num, name] of A) { const [b] = split(num); if (ours.has(num) || names(name).some(n => ours.has(n))) votes[b] = (votes[b] || 0) + 1; }
    O.bibs = { ntu: Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || "", nccu: O.nccuBib };
    const ev = [];
    O.result = {};
    for (const t of RC.TEAMS) {
      if (!O.bibs[t]) continue;
      const r = legsOf(O.bibs[t]); O.result[t] = r;
      r.legs.forEach(x => ev.push({ eventId: `off-${t}-${x.L}`, teamId: t, legNumber: x.L, cumSec: x.cum, runnerName: x.name, status: "ok", source: "official", reportedAt: Date.now(), reporterId: "大會成績" }));
    }
    O.events = ev;
  }

  async function load() {
    try {
      const r = await fetch(SRC + (SRC.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      A = Array.isArray(d.A) ? d.A : [];
      ours = new Set();
      (d.records || []).forEach(x => { if (x.number) ours.add(String(x.number)); names(x.name).forEach(n => ours.add(n)); });
      O.updated = d.updated || null; O.error = null; O.loadedAt = Date.now();
    } catch (e) { O.error = String(e.message || e); }
    rebuild();
    RC.replaceState(RC.get());
  }

  RC.setNccuBib = function (bib) {
    O.nccuBib = bib || "";
    try { localStorage.setItem(BIB_KEY, O.nccuBib); } catch (e) {}
    rebuild(); RC.replaceState(RC.get());
  };

  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  // 狀態一行（標兵 APP 計時頁、戰情中心）
  RC.officialLine = function () {
    const n = t => (O.result && O.result[t] ? O.result[t].legs.length : 0);
    if (O.error && !O.loadedAt) return `大會成績：讀取失敗（${esc(O.error)}），先用標兵按的時間`;
    if (!A.length) return "大會成績：還沒有 A 組資料（12/6 比賽開始後每 5 分鐘更新）";
    return `大會成績 ${esc(O.updated || "")} 更新・台大 ${O.bibs.ntu || "未找到"} 已有 ${n("ntu")} 棒・政大 ${O.bibs.nccu || "未選隊號"}${O.bibs.nccu ? ` 已有 ${n("nccu")} 棒` : ""}`;
  };
  // 設定區塊：選政大隊號
  RC.officialPanel = function () {
    const opts = O.teams.map(x => `<option value="${esc(x.bib)}" ${x.bib === O.nccuBib ? "selected" : ""}>${esc(x.bib)}　${esc(x.names.filter(Boolean).slice(0, 3).join("、"))}${x.bib === O.bibs.ntu ? "（台大）" : ""}</option>`).join("");
    return `<h3>大會成績自動帶入</h3>
      <p class="small" style="margin:0 0 8px">${RC.officialLine()}</p>
      <label class="field">政大的隊號（大會資料沒有校名，選一次就好）
        ${O.teams.length ? `<select id="offBib"><option value="">— 請選 —</option>${opts}</select>`
          : `<input id="offBib" value="${esc(O.nccuBib)}" placeholder="例如 A05（12/6 有資料後可改用選單）" autocomplete="off">`}</label>
      <p class="small mut" style="margin:-4px 0 0">交棒區有大會時間就用大會的，蓋過手按的時間；還沒出來的棒次用你按的時間。</p>`;
  };
  RC.bindOfficialPanel = function () {
    const el = document.getElementById("offBib");
    if (el) el.addEventListener("change", e => RC.setNccuBib(e.target.value.trim()));
  };

  load();
  setInterval(load, 60 * 1000);
})();
