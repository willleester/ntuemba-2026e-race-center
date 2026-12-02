/* ui.js — 共用畫面元件：頂部導覽、記分板、本棒攻防圖、十棒對戰表、累計攻防趨勢圖、AI 戰報。全部讀 core.js 的計算結果。 */
(function () {
  "use strict";
  const UI = (window.UI = {});
  const R = window.RC;
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  UI.esc = esc;

  const staffName = st => R.STAFF_MODES[st.staffMode] ? R.STAFF_MODES[st.staffMode].name : `自訂 ${st.checkpoints.filter(c => c.enabled).length} 個觀測站`;
  const modeText = st => st.mode === "sim" ? `情境模擬：${R.SCENARIOS[st.sim.scenario].name}・${staffName(st)}` : `手動標兵回報・${staffName(st)}`;
  UI.staffName = staffName;
  const srcText = () => {
    if (!R.isCloud) return "本機模式：資料只存在這台裝置的瀏覽器，不同裝置之間不同步";
    const c = R.cloud || {};
    return c.error ? `雲端同步：連線有問題（${c.error}）` : !c.ready ? "雲端同步：連線中…" : c.connected ? "雲端即時同步・已連線" : "雲端同步・離線（顯示最後收到的資料）";
  };
  UI.header = function (active) {
    const st = R.get();
    const mode = modeText(st);
    const pages = [["index.html", "live", '<span class="live-dot"></span>即時戰情'], ["scout/", "report", "標兵 APP"], ["coach.html", "coach", "教練分析"], ["sim.html", "sim", "模擬操作"]];
    document.getElementById("hdr").innerHTML = `
      <div class="proto"><div class="wrap"><b>PROTOTYPE</b><span>${R.isCloud ? "測試資料" : "模擬資料"}｜非正式賽事成績</span><span id="modeTxt">${esc(mode)}</span><span id="srcTxt">${esc(srcText())}</span><a href="?src=${R.isCloud ? "local" : "cloud"}" style="color:inherit">${R.isCloud ? "切回本機模擬" : "切換雲端同步"}</a></div></div>
      <header class="top"><div class="wrap">
        <a class="brand" href="index.html"><small>NTU EMBA・RACE CENTER</small><b>全國E馬 戰情中心</b></a>
        <nav class="nav">${pages.map(([h, k, t]) => `<a href="${h}" class="${k === active ? "on" : ""}">${t}</a>`).join("")}</nav>
      </div></header>`;
  };
  UI.refreshMode = function () {
    const st = R.get(), el = document.getElementById("modeTxt"); if (!el) return;
    el.textContent = modeText(st);
    const s = document.getElementById("srcTxt"); if (s) s.textContent = srcText();
  };
  let toastT;
  UI.toast = function (msg) {
    let t = document.querySelector(".toast"); if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
    t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 1800);
  };
  UI.copy = async function (text, okMsg) {
    const ok = okMsg || "已複製，可以貼到 LINE";
    try { await navigator.clipboard.writeText(text); UI.toast(ok); }
    catch (e) { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); UI.toast(ok); } catch (x) { UI.toast("複製失敗，請長按文字自行複製"); } ta.remove(); }
  };
  const cls = v => R.advClass(v);
  const sgn = v => R.fmtSigned(v);

  /* ---------- 記分板 ---------- */
  UI.board = function (el) {
    const st = R.get(), c = R.comparable(st), w = R.waiting(st);
    const pN = R.teamProgress(st, "ntu"), pC = R.teamProgress(st, "nccu");
    const cur = c.cur, adv = cur ? cur.adv : null, k = cls(adv);
    const lab = adv == null ? "等待比較" : Math.round(adv) > 0 ? "台大領先" : Math.round(adv) < 0 ? "台大落後" : "雙方平手";
    const m = R.gapMeters(st, adv);
    const done = Math.min(pN.legsDone, pC.legsDone);
    const where = cur ? `第 ${cur.leg} 棒・${cur.cp.km}K${cur.cp.core ? " 交棒" : ""}` : "—";
    const legNow = t => { const p = t === "ntu" ? pN : pC; return p.finished ? "完賽" : `${p.leg}<small>棒</small>`; };
    el.innerHTML = `
      <div class="board">
        <div class="race"><span class="live"><i></i>LIVE・全馬 A 組</span><span>台大 vs 政大・每棒 4.2K × 10 棒</span></div>
        <div class="headline">
          <div class="side ntu"><b>台大</b><div class="leg num">${legNow("ntu")}</div><div class="small" style="color:#C9D6EE">目前棒次</div></div>
          <div class="mid">
            <span class="lab ${k}">${lab}</span>
            <div class="big num ${k}">${adv == null ? "—" : Math.abs(Math.round(adv))}<small>${adv == null ? "" : "秒"}</small></div>
            <div class="sub">比較點：${where}</div>
          </div>
          <div class="side nccu"><b>政大</b><div class="leg num">${legNow("nccu")}</div><div class="small" style="color:#C9D6EE">目前棒次</div></div>
        </div>
        <div class="facts">
          <div><small>與上一比較點</small><b class="num">${c.prev ? sgn(c.change) : "—"}</b><small>${c.prev ? `秒・${R.moveText(c.prev.adv, c.cur.adv)}` : "尚無前一點"}</small></div>
          <div><small>概估距離（估算）</small><b class="num">${m == null ? "—" : `約 ${m}`}</b><small>${m == null ? "" : `公尺・以 ${R.fmtPace(st.assumedPace)}/km 換算`}</small></div>
          <div><small>賽事進度</small><b class="num">${done}/10</b><small>雙方都完成的棒次</small></div>
        </div>
        ${w ? `<div class="wait">⏳ ${st.teams[w.passed].name}已通過第 ${w.point.leg} 棒 ${w.point.cp.km}K（${R.fmtClock(R.obsEvent(st, w.passed, w.point.leg, w.point.cp.id).observedAt)}），等待${st.teams[w.waitFor].name}通過；差距維持上一個確認值。</div>` : ""}
      </div>
      <div class="teams">${["ntu", "nccu"].map(t => { const p = t === "ntu" ? pN : pC; return `
        <div class="tcard ${t}"><h3><span class="tag-${t}">${st.teams[t].name}</span><span class="small muted">${p.finished ? "已完賽" : `第 ${p.leg} 棒進行中`}</span></h3>
          <dl><dt>最近觀測點</dt><dd>${p.lastPoint ? `${p.lastPoint.leg} 棒 ${p.lastPoint.cp.km}K` : "—"}</dd>
          <dt>通過時間</dt><dd>${p.lastObs ? R.fmtClock(p.lastObs.observedAt) : "—"}</dd>
          <dt>累計時間</dt><dd>${R.fmtHMS(p.cum)}</dd>
          <dt>已完成棒次累計</dt><dd>${R.fmtHMS(R.finishCum(st, t, p.legsDone))}</dd></dl></div>`; }).join("")}
      </div>
      <div class="progress">${["ntu", "nccu"].map(t => { const p = t === "ntu" ? pN : pC; return `
        <div class="row ${t}"><b class="tag-${t}">${st.teams[t].name}</b><div class="bars">${Array.from({ length: 10 }, (_, i) => `<i class="${i < p.legsDone ? "d" : (!p.finished && i === p.leg - 1 ? "p" : "")}"></i>`).join("")}</div></div>`; }).join("")}
        <div class="legs">${Array.from({ length: 10 }, (_, i) => `<span>${i + 1}</span>`).join("")}</div>
      </div>
      <div class="updated"><span>最後更新：${R.fmtClock(st.updatedAt)}${st.mode === "sim" ? `（模擬賽事時間 ${R.fmtHMS(st.sim.clock)}）` : ""}</span><span>差距＝同一棒、同一觀測點雙方的累計時間相減</span></div>`;
  };

  /* ---------- 本棒攻防圖（觀測點示意，不是 GPS 位置） ---------- */
  UI.track = function (el, leg) {
    const st = R.get(), cps = R.cpsShown(st), W = 640, H = 196, x0 = 44, x1 = W - 24;
    const X = km => x0 + (x1 - x0) * km / st.legKm;
    const lane = { ntu: 70, nccu: 118 };
    const startCum = t => R.finishCum(st, t, leg - 1);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="第 ${leg} 棒攻防示意">`;
    svg += `<rect x="${x0}" y="58" width="${x1 - x0}" height="24" rx="12" fill="var(--ntu-bg)"/><rect x="${x0}" y="106" width="${x1 - x0}" height="24" rx="12" fill="var(--nccu-bg)"/>`;
    svg += `<text x="8" y="74" font-size="13" font-weight="900" fill="var(--ntu-2)">台大</text><text x="8" y="122" font-size="13" font-weight="900" fill="var(--nccu-2)">政大</text>`;
    const ticks = [{ km: 0, name: "接棒" }, ...cps.map(c => ({ km: c.km, name: c.core ? "4.2K 交棒" : `${c.km}K`, cp: c }))];
    ticks.forEach(tk => { const x = X(tk.km); svg += `<line x1="${x}" y1="48" x2="${x}" y2="140" stroke="var(--line)" stroke-dasharray="3 3"/><text x="${x}" y="40" text-anchor="middle" font-size="12" font-weight="700" fill="var(--muted)">${tk.name}</text>`; });
    for (const t of ["ntu", "nccu"]) {
      const y = lane[t] + 2, col = t === "ntu" ? "var(--ntu)" : "var(--nccu)";
      let lastKm = startCum(t) != null ? 0 : null;
      cps.forEach(c => { if (R.cum(st, t, leg, c.id) != null) lastKm = c.km; });
      if (lastKm != null) svg += `<line x1="${X(0)}" y1="${y}" x2="${X(lastKm)}" y2="${y}" stroke="${col}" stroke-width="6" stroke-linecap="round"/>`;
      ticks.forEach(tk => {
        const has = tk.km === 0 ? startCum(t) != null : R.cum(st, t, leg, tk.cp.id) != null;
        svg += `<circle cx="${X(tk.km)}" cy="${y}" r="${has ? 7 : 5}" fill="${has ? col : "var(--card)"}" stroke="${col}" stroke-width="2"/>`;
      });
      if (lastKm != null) svg += `<text x="${X(lastKm)}" y="${y + (t === "ntu" ? -14 : 24)}" text-anchor="middle" font-size="11" font-weight="900" fill="${col}">最後確認</text>`;
    }
    cps.forEach(c => {
      const a = R.adv(st, leg, c.id), x = X(c.km);
      const txt = a == null ? "待雙方通過" : `${Math.round(a) > 0 ? "台大 +" : Math.round(a) < 0 ? "台大 −" : "平手 "}${Math.round(a) === 0 ? "" : Math.abs(Math.round(a)) + " 秒"}`;
      const fill = a == null ? "var(--muted)" : Math.round(a) > 0 ? "var(--up)" : Math.round(a) < 0 ? "var(--down)" : "var(--tie)";
      svg += `<text x="${Math.min(x, W - 40)}" y="166" text-anchor="middle" font-size="12.5" font-weight="900" fill="${fill}">${txt}</text>`;
    });
    const sa = R.legAdv(st, leg - 1);
    svg += `<text x="${X(0)}" y="166" text-anchor="middle" font-size="11.5" fill="var(--muted)">${sa == null ? "" : `接棒 ${sgn(sa)}`}</text>`;
    svg += `<text x="${W / 2}" y="190" text-anchor="middle" font-size="11" fill="var(--muted)">累計優勢＝政大累計時間 − 台大累計時間（正值＝台大領先）</text></svg>`;
    // 分段表
    const sN = R.segments(st, "ntu", leg), sC = R.segments(st, "nccu", leg);
    let prevAdv = sa;
    const rows = cps.map((c, i) => {
      const a = R.adv(st, leg, c.id), g = a != null && prevAdv != null ? a - prevAdv : null;
      if (a != null) prevAdv = a; else prevAdv = null;
      const on = t => R.obsEvent(st, t, leg, c.id);
      return `<tr><td>${sN[i].from}→${c.km}K</td>
        <td class="n">${on("ntu") ? R.fmtClock(on("ntu").observedAt) : "—"}</td><td class="n">${R.fmtPace(sN[i].pace)}</td>
        <td class="n">${on("nccu") ? R.fmtClock(on("nccu").observedAt) : "—"}</td><td class="n">${R.fmtPace(sC[i].pace)}</td>
        <td class="n ${g == null ? "" : g > 0 ? "up-t" : g < 0 ? "down-t" : ""}">${g == null ? "—" : sgn(g)}</td>
        <td class="n ${a == null ? "" : a > 0 ? "up-t" : a < 0 ? "down-t" : ""}">${a == null ? "—" : sgn(a)}</td></tr>`;
    }).join("");
    const lt = t => R.legElapsedAt(st, t, leg, R.cpsShown(st).filter(c => R.cum(st, t, leg, c.id) != null).slice(-1)[0]?.id);
    const lastKm = t => R.cpsShown(st).filter(c => R.cum(st, t, leg, c.id) != null).slice(-1)[0]?.km;
    const avg = t => lt(t) != null && lastKm(t) ? lt(t) / lastKm(t) : null;
    el.innerHTML = `<div class="track">${svg}</div>
      <div class="track"><div class="disc">⚠ 這是觀測點示意圖：只代表雙方「最後被標兵看到」的位置，不是 GPS 即時定位，實際位置可能已往前。</div></div>
      <div class="tblwrap"><table class="segtbl"><thead><tr><th>分段</th><th>台大通過</th><th>台大配速</th><th>政大通過</th><th>政大配速</th><th>本段±</th><th>累計±</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td>本棒累計</td><td class="n" colspan="2">${R.fmtMS(lt("ntu"))}（${R.fmtPace(avg("ntu"))}/km）</td><td class="n" colspan="2">${R.fmtMS(lt("nccu"))}（${R.fmtPace(avg("nccu"))}/km）</td><td class="n" colspan="2">${R.legContrib(st, leg) == null ? "" : `本棒 ${sgn(R.legContrib(st, leg))}`}</td></tr></tfoot></table></div>`;
  };

  /* ---------- 十棒對戰表 ---------- */
  UI.legs = function (el, opts = {}) {
    const st = R.get(), focus = R.focusLeg(st), open = new Set([...el.querySelectorAll(".lg.open")].map(x => +x.dataset.leg));
    let html = `<div class="lghead"><span>棒次</span><span class="tag-ntu">台大 時間・配速</span><span class="tag-nccu">政大 時間・配速</span><span>本棒／累計</span></div><div class="legs10">`;
    for (let L = 1; L <= st.legs; L++) {
      const tn = R.legTime(st, "ntu", L), tc = R.legTime(st, "nccu", L), c = R.legContrib(st, L), a = R.legAdv(st, L), s = R.legStatus(st, L);
      const name = t => st.teams[t].runners[L - 1] || "（未提供）";
      html += `<div class="lg ${L === focus && s.k !== "done" ? "live" : ""} ${open.has(L) || (opts.openFocus && L === focus) ? "open" : ""}" data-leg="${L}">
        <button type="button" aria-expanded="false"><span class="no">${L}<small>${s.t}</small></span>
          <span class="tm ntu"><b>${R.fmtMS(tn)}</b><small>${tn ? R.fmtPace(tn / st.legKm) + "/km・" : ""}${esc(name("ntu"))}</small></span>
          <span class="tm nccu"><b>${R.fmtMS(tc)}</b><small>${tc ? R.fmtPace(tc / st.legKm) + "/km・" : ""}${esc(name("nccu"))}</small></span>
          <span class="res"><span class="chip ${cls(c)}">${c == null ? "—" : sgn(c)}</span><br><span class="c num ${a == null ? "" : a > 0 ? "up-t" : a < 0 ? "down-t" : ""}">${a == null ? "—" : sgn(a)}</span></span>
        </button>
        <div class="detail"></div></div>`;
    }
    el.innerHTML = html + "</div>";
    el.querySelectorAll(".lg").forEach(box => {
      const L = +box.dataset.leg, det = box.querySelector(".detail");
      const fill = () => UI.track(det, L);
      if (box.classList.contains("open")) fill();
      box.querySelector("button").addEventListener("click", () => { box.classList.toggle("open"); if (box.classList.contains("open")) fill(); });
    });
  };

  /* ---------- 累計攻防趨勢圖 ---------- */
  UI.trend = function (el) {
    const st = R.get(), pts = R.comparable(st).all, stats = R.trendStats(st);
    const W = 680, H = 260, x0 = 46, x1 = W - 14, y0 = 16, y1 = H - 34;
    const vals = pts.map(p => p.adv), lim = Math.max(30, ...vals.map(v => Math.abs(v))) * 1.15;
    const X = x => x0 + (x1 - x0) * x / st.legs, Y = v => y0 + (y1 - y0) * (lim - v) / (2 * lim);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="累計攻防趨勢">`;
    s += `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${Y(0) - y0}" fill="var(--ntu-bg)" opacity=".6"/><rect x="${x0}" y="${Y(0)}" width="${x1 - x0}" height="${y1 - Y(0)}" fill="var(--nccu-bg)" opacity=".6"/>`;
    s += `<text x="${x0 + 6}" y="${y0 + 14}" font-size="11" font-weight="900" fill="var(--up)">台大領先 ↑</text><text x="${x0 + 6}" y="${y1 - 6}" font-size="11" font-weight="900" fill="var(--down)">台大落後 ↓</text>`;
    const step = lim > 120 ? 60 : lim > 60 ? 30 : 15;
    for (let v = -Math.floor(lim / step) * step; v <= lim; v += step) { s += `<line x1="${x0}" x2="${x1}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)" ${v === 0 ? 'stroke-width="2" stroke="var(--muted)"' : ""}/><text x="${x0 - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="11" fill="var(--muted)" font-family="Oswald">${v > 0 ? "+" + v : v}</text>`; }
    for (let L = 0; L <= st.legs; L++) { s += `<line x1="${X(L)}" x2="${X(L)}" y1="${y0}" y2="${y1}" stroke="var(--line)" stroke-dasharray="2 4"/>`; if (L < st.legs) s += `<text x="${X(L + 0.5)}" y="${H - 14}" text-anchor="middle" font-size="11" fill="var(--muted)" font-family="Oswald">${L + 1}</text>`; }
    s += `<text x="${x1}" y="${H - 2}" text-anchor="end" font-size="10.5" fill="var(--muted)">棒次（每棒 4.2K）</text>`;
    // 只連接實際有資料的點；沒資料的地方斷開，不補 0
    const allPts = R.points(st); let path = "", prevDefined = false;
    allPts.forEach(p => { if (p.adv == null) { prevDefined = false; return; } path += `${prevDefined ? "L" : "M"}${X(p.x).toFixed(1)},${Y(p.adv).toFixed(1)} `; prevDefined = true; });
    s += `<path d="${path}" fill="none" stroke="var(--fg)" stroke-width="2.5" stroke-linejoin="round"/>`;
    pts.forEach(p => { s += `<circle cx="${X(p.x)}" cy="${Y(p.adv)}" r="${p.cp.core ? 4.5 : 3}" fill="${p.adv > 0 ? "var(--ntu-2)" : p.adv < 0 ? "var(--nccu-2)" : "var(--tie)"}"><title>第 ${p.leg} 棒 ${p.cp.km}K：${R.advText(p.adv)}</title></circle>`; });
    if (stats) {
      stats.flips.forEach(p => { s += `<circle cx="${X(p.x)}" cy="${Y(p.adv)}" r="9" fill="none" stroke="var(--flame)" stroke-width="2.5"/>`; });
      const lab = (p, t, dy) => { if (!p) return; s += `<text x="${Math.min(X(p.x), x1 - 30)}" y="${Y(p.adv) + dy}" text-anchor="middle" font-size="11" font-weight="900" fill="var(--fg)">${t} ${sgn(p.adv)}</text>`; };
      const last = pts[pts.length - 1];
      // 最新點本身就是最大領先／落後時不重複標，避免文字重疊
      const same = p => p && last && p.x === last.x;
      if (!same(stats.maxLead)) lab(stats.maxLead, "最大領先", -10);
      if (!same(stats.maxBehind)) lab(stats.maxBehind, "最大落後", 18); if (last) s += `<text x="${Math.min(X(last.x) + 6, x1 - 2)}" y="${Y(last.adv) - 8}" text-anchor="${X(last.x) > x1 - 60 ? "end" : "start"}" font-size="13" font-weight="900" fill="var(--flame-ink)">${sgn(last.adv)} 秒</text>`;
    }
    s += `</svg>`;
    el.innerHTML = `<div class="trend">${s}</div>
      <div class="stats">
        <div><small>最大領先</small><b class="up-t">${stats?.maxLead ? sgn(stats.maxLead.adv) : "—"}</b><small>${stats?.maxLead ? `第 ${stats.maxLead.leg} 棒 ${stats.maxLead.cp.km}K` : ""}</small></div>
        <div><small>最大落後</small><b class="down-t">${stats?.maxBehind ? sgn(stats.maxBehind.adv) : "—"}</b><small>${stats?.maxBehind ? `第 ${stats.maxBehind.leg} 棒 ${stats.maxBehind.cp.km}K` : ""}</small></div>
        <div><small>單棒最大追回</small><b class="up-t">${stats?.bestLeg && stats.bestLeg.c > 0 ? sgn(stats.bestLeg.c) : "—"}</b><small>${stats?.bestLeg && stats.bestLeg.c > 0 ? `第 ${stats.bestLeg.L} 棒` : ""}</small></div>
        <div><small>領先易主</small><b>${stats ? stats.flips.length : 0}</b><small>次（圖上橘圈）</small></div>
      </div>
      <div class="small muted" style="margin-top:6px">只畫雙方都通過的觀測點；尚未取得的資料不補成 0 秒，線段會斷開。</div>`;
  };

  /* ---------- AI 戰報 ---------- */
  UI.ai = function (el) {
    const text = R.report_line(R.get());
    el.innerHTML = `<div class="ai"><span class="badge">AI 戰報模擬</span><span class="small muted">由程式依標兵回報資料與範本自動產生；未來串接 GPT</span>
      <pre id="aiText">${esc(text)}</pre>
      <div class="acts"><button class="btn pri" type="button" id="copyAi">一鍵複製 LINE 戰報</button></div></div>`;
    el.querySelector("#copyAi").addEventListener("click", () => UI.copy(text));
  };
})();
