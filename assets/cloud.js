/* 雲端即時同步（Firebase Firestore）
   只有在雲端模式（網址 ?src=cloud）才會載入 Firebase；本機模擬模式完全不連網路。
   資料結構：
     races/{raceId}                 賽事設定（觀測站、起跑時間、預估…）— 所有人可讀，只有領隊可寫
     races/{raceId}/events/{id}     標兵回報 — 所有人可讀；標兵只能寫自己被授權的觀測站
     races/{raceId}/scouts/{uid}    標兵授權（輸入該站授權碼後建立）— 本人與領隊可讀
     races/{raceId}/secrets/codes   各站授權碼 — 只有領隊可讀寫
   權限由 Firestore 安全規則在伺服器端檢查，不是只看網址。
   下面的 firebaseConfig 是 Firebase 網頁設定，本來就會出現在網頁上，不是密碼；資料安全靠安全規則。 */
(function () {
  "use strict";
  if (!window.RC || !RC.isCloud) return;

  const firebaseConfig = {
    apiKey: "AIzaSyCQyHHEBfHFLBXMQDjdOFv9CEQDagWZtJs",
    authDomain: "ntuemba-2026e-race-center.firebaseapp.com",
    projectId: "ntuemba-2026e-race-center",
    storageBucket: "ntuemba-2026e-race-center.firebasestorage.app",
    messagingSenderId: "737320658194",
    appId: "1:737320658194:web:5a560882c65d0c0168bfcb"
  };
  const V = "10.14.1", CDN = `https://www.gstatic.com/firebasejs/${V}/`;
  const RACE = "2026-national-emba-full-A";
  const CONFIG_KEYS = ["title", "legs", "legKm", "teams", "checkpoints", "staffMode", "estimates", "assumedPace"];

  const C = RC.cloud = {
    ready: false, connected: false, user: null, isAdmin: false, raceExists: null, error: null,
    lastSnapshotAt: null, fromCache: true, listeners: []
  };
  const notify = () => { C.listeners.forEach(fn => { try { fn(C); } catch (e) {} }); RC.replaceState(RC.get()); };
  C.onStatus = fn => C.listeners.push(fn);

  let F = null, db = null, auth = null, raceCfg = null, events = new Map();
  const toast = msg => { if (window.UI && UI.toast) UI.toast(msg); else window.dispatchEvent(new CustomEvent("rc-toast", { detail: msg })); };
  const clean = o => JSON.parse(JSON.stringify(o));

  function compose() {
    const base = RC.get();
    const next = Object.assign({}, base, raceCfg ? clean(raceCfg) : {}, { events: [...events.values()] });
    RC.replaceState(next);
  }

  // 雲端模式下畫面上的修改：領隊寫回雲端；其他人還原並提醒
  RC.onLocalSave = function (st) {
    if (C.isAdmin) {
      const cfg = {}; CONFIG_KEYS.forEach(k => cfg[k] = st[k]); cfg.updatedAt = Date.now();
      F.fs.setDoc(F.fs.doc(db, "races", RACE), clean(cfg), { merge: true })
        .catch(e => toast("寫入雲端失敗：" + e.code));
      RC.replaceState(st);
    } else {
      toast("雲端模式下，賽事設定只有領隊登入後可以修改");
      compose();
    }
  };

  async function boot() {
    try {
      const [app, au, fs] = await Promise.all([import(CDN + "firebase-app.js"), import(CDN + "firebase-auth.js"), import(CDN + "firebase-firestore.js")]);
      F = { app, au, fs };
      const fb = app.initializeApp(firebaseConfig);
      db = fs.getFirestore(fb);
      auth = au.getAuth(fb);
      await au.setPersistence(auth, au.browserLocalPersistence).catch(() => {});
      au.getRedirectResult(auth).catch(e => { C.authError = e.code || String(e); console.warn("[cloud] 轉址登入失敗", e); notify(); });
      au.onAuthStateChanged(auth, async user => {
        C.user = user ? { uid: user.uid, anonymous: user.isAnonymous, email: user.email || "", name: user.displayName || "" } : null;
        C.isAdmin = false;
        if (user && !user.isAnonymous) {   // 讀得到授權碼的人就是領隊（由安全規則決定，前端不寫死帳號）
          try { await fs.getDoc(fs.doc(db, "races", RACE, "secrets", "codes")); C.isAdmin = true; } catch (e) { C.isAdmin = false; }
        }
        notify();
      });
      fs.onSnapshot(fs.doc(db, "races", RACE), { includeMetadataChanges: true }, snap => {
        C.raceExists = snap.exists(); C.fromCache = snap.metadata.fromCache; C.connected = !snap.metadata.fromCache;
        raceCfg = snap.exists() ? snap.data() : null; C.ready = true; C.lastSnapshotAt = Date.now(); compose(); notify();
      }, err => { C.error = err.code; notify(); });
      fs.onSnapshot(fs.collection(db, "races", RACE, "events"), snap => {
        snap.docChanges().forEach(ch => { if (ch.type === "removed") events.delete(ch.doc.id); else events.set(ch.doc.id, ch.doc.data()); });
        compose();
      }, err => { C.error = err.code; notify(); });
    } catch (e) { C.error = "載入 Firebase 失敗（" + (e.message || e) + "）"; notify(); }
  }

  /* ---------- 標兵 ---------- */
  C.ensureAnon = async () => { await C.whenLoaded(); if (!auth.currentUser) await F.au.signInAnonymously(auth); return auth.currentUser; };
  C.whenLoaded = () => new Promise(res => { const t = setInterval(() => { if (F && auth) { clearInterval(t); res(); } }, 50); });
  C.myClaim = async () => {
    const u = await C.ensureAnon();
    try { const s = await F.fs.getDoc(F.fs.doc(db, "races", RACE, "scouts", u.uid)); return s.exists() ? s.data() : null; } catch (e) { return null; }
  };
  C.claim = async (cpId, code, name) => {
    const u = await C.ensureAnon();
    await F.fs.setDoc(F.fs.doc(db, "races", RACE, "scouts", u.uid), { cpId, code: String(code).trim(), name: String(name || "").slice(0, 20), at: Date.now() });
    return true;
  };
  C.sendEvent = async ev => {
    const u = await C.ensureAnon();
    const data = clean(Object.assign({}, ev, { reporterUid: u.uid, raceId: RACE, serverAt: Date.now() }));
    delete data.syncState; delete data.lastError; delete data.synced;
    const w = F.fs.setDoc(F.fs.doc(db, "races", RACE, "events", ev.eventId), data);
    await Promise.race([w, new Promise((_, rej) => setTimeout(() => rej(new Error("網路逾時，稍後自動重送")), 12000))]);
    return { ok: true };
  };

  /* ---------- 領隊 ---------- */
  C.signInAdmin = async () => {
    await C.whenLoaded();
    const p = new F.au.GoogleAuthProvider();
    p.setCustomParameters({ prompt: "select_account" });
    C.authError = null;
    try { await F.au.signInWithPopup(auth, p); }
    catch (e) {
      C.authError = e.code || String(e.message || e); console.warn("[cloud] 登入失敗", e); notify();
      if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-environment") await F.au.signInWithRedirect(auth, p); else throw e;
    }
  };
  C.signOut = async () => { await C.whenLoaded(); await F.au.signOut(auth); };
  C.pushConfig = async () => {   // 用目前畫面上的設定建立或更新雲端賽事
    const st = RC.get(), cfg = {}; CONFIG_KEYS.forEach(k => cfg[k] = st[k]); cfg.updatedAt = Date.now();
    await F.fs.setDoc(F.fs.doc(db, "races", RACE), clean(cfg), { merge: true });
  };
  C.getCodes = async () => { const s = await F.fs.getDoc(F.fs.doc(db, "races", RACE, "secrets", "codes")); return s.exists() ? s.data() : {}; };
  C.regenCodes = async () => {
    const codes = {}; RC.get().checkpoints.forEach(cp => { codes[cp.id] = String(Math.floor(1000 + Math.random() * 9000)); });
    await F.fs.setDoc(F.fs.doc(db, "races", RACE, "secrets", "codes"), codes);
    return codes;
  };
  C.listScouts = async () => { const s = await F.fs.getDocs(F.fs.collection(db, "races", RACE, "scouts")); return s.docs.map(d => Object.assign({ uid: d.id }, d.data())); };
  C.revokeScout = uid => F.fs.deleteDoc(F.fs.doc(db, "races", RACE, "scouts", uid));
  C.setStart = async ms => {
    const st = RC.get(); RC.TEAMS.forEach(t => st.teams[t].start = ms);
    await F.fs.setDoc(F.fs.doc(db, "races", RACE), { teams: clean(st.teams), updatedAt: Date.now() }, { merge: true });
  };
  C.clearEvents = async () => {
    const s = await F.fs.getDocs(F.fs.collection(db, "races", RACE, "events"));
    let batch = F.fs.writeBatch(db), n = 0;
    for (const d of s.docs) { batch.delete(d.ref); if (++n % 400 === 0) { await batch.commit(); batch = F.fs.writeBatch(db); } }
    await batch.commit(); return s.size;
  };
  C.RACE = RACE;

  boot();
})();
