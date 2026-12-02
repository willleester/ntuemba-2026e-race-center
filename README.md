# 2026 全國 E 馬｜台大 EMBA AI 即時戰情中心（Race Command Center）

> **Prototype｜模擬資料｜非正式賽事成績**
> 全馬 A 組，台大 vs 政大，每棒 4.2K × 10 棒。這是給領隊、教練、標兵討論與演練用的原型，所有數字都由同一份資料模型計算，不代表任何選手或隊伍的真實成績。

- 戰情中心：https://willleester.github.io/ntuemba-2026e-race-center/
- 標兵 APP（全國E標兵 PWA）：https://willleester.github.io/ntuemba-2026e-race-center/scout/
- 這是獨立網站，**沒有修改** 現有的 2026 全國 E 馬網站（ntuemba-2026e）。

## 頁面

| 頁面 | 路徑 | 用途 |
|---|---|---|
| 即時戰情 LIVE | `index.html` | 記分板、本棒分段攻防、AI 戰報（可複製到 LINE）、累計趨勢、十棒成績 |
| 全國E標兵 APP | `scout/` | 標兵一鍵回報（可安裝到手機主畫面，離線可記錄） |
| 教練分析 | `coach.html` | 棒次比較與預估編輯、三情境完賽推估、What-if 試算、AI 分析、標兵監控、資料檢查、觀測站設定 |
| 模擬操作 | `sim.html` | 五種比賽情境、1～3 位標兵配置、播放／暫停／倍速／下一點／下一棒／跳棒、手動體驗 |

`report.html` 會自動轉到 `scout/`（舊網址相容）。

## 全國E標兵 APP 安裝教學

**iPhone（Safari）**
1. 用 Safari 打開 `…/scout/?cp=觀測站代號`（領隊在教練頁「賽事及觀測站設定」複製每站專屬網址）。
2. 點下方「分享」→「加入主畫面」→「新增」。
3. 之後從主畫面的「全國E標兵」開啟（全螢幕、沒有網址列）。

**Android（Chrome）**
1. 用 Chrome 打開同一個網址。
2. 出現「安裝應用程式」就點安裝；或點右上「⋮」→「加到主畫面／安裝應用程式」。
3. 也可以在 APP 的「設定」頁按「安裝『全國E標兵』APP」。

開啟後會記住觀測站、標兵名稱與尚未同步的資料；網址帶 `?cp=cp21` 會切換觀測站，`?name=` 可預填標兵名稱。

## 標兵 APP 操作

- 上下兩顆大按鈕：**台大（深紅）**、**政大（深藍）**，各自獨立累計棒次。按下瞬間記錄時間（`PointerEvent` 時間戳，毫秒），不等網路。
- 頂部顯示觀測站、標兵、網路與同步狀態、最新已確認領先／落後秒數。
- 防連按：同一隊預設 2.5 秒內重按會忽略（可在設定改 1.5／2.5／4／6 秒）。
- 撤銷上一筆、漏記（標成「漏記待補登」並跳到下一棒）、補登、指定棒次修正、作廢。
- 底部導覽：計時回報／回報紀錄／即時戰情／設定。
- 支援的裝置會保持螢幕開啟（Screen Wake Lock）、震動（Android）、提示音；不支援時會提醒調長自動鎖定。

### 離線與同步設計

1. 按下 → 先寫入手機 **IndexedDB**（狀態：已存手機・等待同步）。APP 被關掉或沒網路都不會掉。
2. 有網路時立刻上傳（上傳中 → 已寫入伺服器）；失敗會標「同步失敗」，每 10 秒、恢復連線、回到 APP 時自動重試，也可以手動「立即重新同步」。
3. 每筆有唯一 `eventId` 與版本號 `rev`；伺服器以 `eventId` upsert，重送不會產生重複資料，修正以較新的 `rev` 為準。
4. 原始按下時間 `deviceAt` 永遠保留；`observedAt` = 按下時間 + 時間校正值。
5. 每支手機各自佇列，一位標兵離線不影響其他人。
6. Service Worker 快取 APP 外殼，沒網路也能開啟 APP。

> **本機模式（預設）**：「伺服器」是同一個瀏覽器裡的戰情資料（`RC.upsertEvent`），只在同一裝置的分頁之間同步。
> **雲端模式（網址加 `?src=cloud`）**：上傳到 Firebase Firestore，各站標兵手機、戰情與教練頁即時同步（見下方「雲端即時同步」）。
> 設定頁有「模擬斷線」「模擬伺服器錯誤」可測試流程。

## 雲端即時同步（Firebase）

每個頁面頂部可切換「本機模擬／雲端同步」，選擇會記在這台裝置。

**領隊（賽前）**
1. 開教練頁 `coach.html?src=cloud`，在「雲端即時同步」卡片按「領隊登入（Google）」。
2. 第一次按「建立雲端賽事」（用頁面上的觀測站、預估、起跑時間建立）。之後在教練頁改觀測站公里數、預估等，會直接寫到雲端。
3. 按「顯示／產生各站授權碼」，把每站的網址（含 4 位數授權碼）**私訊給該站標兵**。
4. 鳴槍時按「起跑＝現在」。賽後可「清除全部回報」、在「標兵名單」撤銷授權。

**標兵**：打開領隊給的網址 → 自動取得該站授權（授權碼隨即從網址移除）→ 加入主畫面。也可以在 APP 裡手動輸入授權碼。授權前或離線時按的時間會先存手機，之後自動上傳。

**權限（由 Firestore 安全規則在伺服器端檢查）**
- 所有人可以看賽事與回報。
- 標兵是匿名帳號，必須用正確授權碼登記後，才能寫入**自己那一站**的回報；不能寫其他站、不能讀授權碼、不能改設定或刪資料。
- 賽事設定、授權碼、標兵名單、刪除資料只有領隊的 Google 帳號可以操作。
- 安全規則檔含領隊信箱，只發布在 Firebase 主控台，不放在這個 repo。

`assets/cloud.js` 只有雲端模式才會載入 Firebase SDK；裡面的 `firebaseConfig` 是 Firebase 網頁設定（本來就公開在網頁上，不是密碼），資料安全靠安全規則。

Firestore 結構：`races/2026-national-emba-full-A`（設定）、`…/events/{eventId}`（回報）、`…/scouts/{uid}`（標兵授權）、`…/secrets/codes`（授權碼）。

## 彈性標兵配置

| 配置 | 觀測站 | 可看到 |
|---|---|---|
| 1 位標兵 | 4.2K 交棒區 | 每棒完成後差距、棒次攻防 |
| 2 位標兵 | 2.1K＋4.2K | 加上每棒前後半段 |
| 3 位標兵 | 2.1K＋3.5K＋4.2K | 加上最後 0.7K 衝刺 |

觀測站的**公里數要到賽道現場勘查後設定**（教練頁觀測站表，或標兵 APP「設定 → 這一站的實際位置」，可到小數點後兩位；與其他站至少相隔 0.1K；交棒區固定在每棒終點）。觀測站數量、名稱、公里數、標兵、啟用棒次（中途加入／撤離）、核心站都可以在教練頁調整，不寫死。停用但有資料的觀測站保留歷史資料；未啟用期間不算漏報。

## 計算規則（摘要）

- 差距只用「同一棒、同一觀測點」雙方的累計時間計算（政大累計 − 台大累計；正值＝台大領先）。
- 一隊已通過、另一隊還沒到時，保留上一個已確認差距，並顯示「等待某隊通過」。
- 棒次時間＝本棒交棒累計 − 上一棒交棒累計；分段配速只在相鄰觀測點都有資料時計算，缺資料不跨段推算。
- 完賽推估：已完成棒次用實際、未完成用預估；預估有空白時標示「資料不足」。樂觀／保守＝台大 ±0.5%、政大 ±範圍秒/棒（預設 10）。
- 概估距離＝秒差 ÷ 假設配速，明確標示為估算，不是 GPS。
- 資料檢查：重複回報、時間倒退、分段配速過快或過慢、漏記待補登。

## 資料模型（每筆回報）

```
eventId, raceId, teamId(ntu|nccu), legNumber, runnerName, checkpointId, checkpointDistance,
observedAt, deviceAt, clockOffsetMs, reportedAt, reporterId, status(ok|missed|void|flag),
source(sim|scout|manual), estimatedTime, rev, synced, serverAt
```

## 正式架構（下一階段）

```
全國E標兵 PWA → Race API（Cloud Run，驗證標兵身分） → Firestore → 戰情網站（onSnapshot 即時更新）
                                                          └→ GPT 分析（後端呼叫）→ LINE Bot 戰報
```

- `assets/core.js` 的 `RC.api` 已預留 `report / fetchRace / subscribe / analyze / pushLine` 介面；`scout/scout.js` 的 `api.send()` 換成 `POST /races/{raceId}/events` 即可接上後端。
- LINE Bot 與 GPT 只是下游，**不是標兵計時的必要依賴**。
- API Key、Token、服務帳號只放後端（Secret Manager），不放前端或 GitHub。

目前的雲端模式直接用 Firestore + 安全規則（沒有另外的 Race API），已完成：資料結構、安全規則、各站授權碼、戰情即時訂閱、多裝置同步。

### 還需要完成

1. 手機與伺服器時間偏差檢查（同步時回傳伺服器時間、計算偏差、超過門檻提醒）。
2. 衝突處理（兩位標兵同站、同棒重複回報）與領隊端確認／覆寫流程。
3. GPT 戰情分析與 LINE Bot 推播（後端排程或事件觸發）。
4. 實機測試：iPhone Safari、Android Chrome、戶外強光、長時間開啟耗電。

## 檔案結構

```
index.html  coach.html  sim.html  report.html(→scout/)
assets/core.js   共用資料模型、計算、模擬、戰報、API 介面
assets/cloud.js  雲端模式：Firebase 登入、Firestore 即時同步、領隊管理功能
assets/ui.js     共用畫面元件（記分板、分段、趨勢、十棒表）
assets/style.css
scout/index.html scout/scout.js scout/scout.css   全國E標兵 PWA
scout/manifest.webmanifest scout/sw.js scout/icons/
```

純靜態網站，沒有建置步驟。本機預覽：`python -m http.server 8792`，開 `http://localhost:8792/`。

## 已知限制

- 本機模式資料只存在瀏覽器；要多裝置同步請用雲端模式。
- 雲端模式用 Firebase 免費方案（Spark），一場比賽的讀寫量遠低於免費額度。
- 雲端模式的時間是各手機自己的時鐘，尚未自動校正偏差。
- iPhone 的網頁不支援震動；iOS 16.4 以前的 Safari 不支援 Screen Wake Lock。
- iPhone 加入主畫面後的 APP 與 Safari 分頁儲存空間分開，兩邊的資料不互通。
- 本機模式沒有身分驗證；任何人拿到網址都能在自己的裝置上操作（不影響別人）。雲端模式需要授權碼。
- 情境模擬的每棒秒差是示範設定，不代表真實實力。
