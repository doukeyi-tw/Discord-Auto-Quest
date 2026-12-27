<div align="center">

<img src="./assets/icon-128.png" width="96" alt="Discord Auto Quest">

# Discord Auto Quest

開著 Discord 任務頁，讓它自己把能跑的任務跑完。最後一下領取，留給你按。

[![latest release](https://img.shields.io/github/v/release/doukeyi-tw/Discord-Auto-Quest?label=release&color=5865f2)](https://github.com/doukeyi-tw/Discord-Auto-Quest/releases)
[![Manifest V3](https://img.shields.io/badge/manifest-v3-4ade80)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-f59e0b)](./LICENSE)

</div>

---

[English](./README.md) · **繁體中文**

## 它做什麼

- 自動接取尚未接取、類型有支援的任務
- 依剩餘時間排序，同時跑多個任務（預設 5 個，最多 10 個）
- 影片任務自動加速，碰到伺服器限制會自己收回速度
- 跑完一輪待機，每 5 分鐘重掃新任務
- 右下角面板顯示全部任務的進度、狀態與預估剩餘時間
- 完成的任務按「立即領取」，它會按下 Discord 任務卡上的領取按鈕並確認已領取
- 遇到 429、401／403、Quest 存取受限或帳號異常會停手，不會硬打

支援 `WATCH_VIDEO`、`WATCH_VIDEO_ON_MOBILE`、`PLAY_ON_DESKTOP`、`STREAM_ON_DESKTOP`、`PLAY_ACTIVITY`。其他類型會在面板標「不支援」，滑鼠移上去能看到 Discord 給的類型名稱；`STREAM_ON_DESKTOP` 要真的開台，頻道裡也要有觀眾。

## 安裝與載入

需要 Chrome 或 Edge（manifest 最低 Chrome 111），其他 Chromium 分支沒實測。到 [Releases](https://github.com/doukeyi-tw/Discord-Auto-Quest/releases) 下載最新的 `Discord-Auto-Quest-v*.zip`，解壓縮到一個你不會隨手刪掉的位置。

1. 開啟 `chrome://extensions/`（Edge 是 `edge://extensions/`），打開右上角「開發人員模式」
2. 點「載入未封裝項目」，選**解壓後直接看得到 `manifest.json` 的那一層**
3. 清單出現「Discord Auto Quest」就完成了

從原始碼建置需要 Node.js 24+ 與 npm：`npm install` → `npm run build`，建置產物在 `dist/`，同樣用「載入未封裝項目」選 `dist/`。改完程式碼要重新建置、到擴充功能頁按「重新載入」，再重整 Discord 分頁。

> [!NOTE]
> Chrome 每次啟動都可能跳出「請停用以開發人員模式執行的擴充功能」。這是 Chrome 對所有未封裝擴充功能的固定提醒，點取消即可，關不掉。

## 使用方式

1. 打開 <https://discord.com/quest-home> 並登入（`canary.discord.com`、`ptb.discord.com` 也支援）
2. 預設等 3 秒會自動開始；也可以按右下角圓形按鈕，再按面板底部的「開始執行任務」
3. 點圓形按鈕開關進度卡片；要調整行為，到擴充功能「詳細資料」→「擴充功能選項」

按「停止」會立刻中斷等待中的排程，不再送後續請求；已送出的那一次請求最多等 30 秒逾時。

## 介面與狀態

圓形啟動鈕的外圈是整體完成比例；灰色待命、綠色閃爍執行中、琥珀警告／冷卻、紅色錯誤。滑鼠停留看目前狀態。工具列徽章：`...` 執行中、`ZZZ` 待機、`OK` 完成、`!` 錯誤。

| 任務列顯示 | 意義 |
|---|---|
| `620/1800 · 19:40` | 進度與預估剩餘時間（依實際速率推算） |
| 立即領取 | 任務完成，按下去會找頁面上的任務卡並按 Discord 自己的領取按鈕 |
| 確認中…／已領取 | 已按下領取，正在等 `claimedAt` 或頁面狀態確認 |
| 無法領取 | 卡片上的領取按鈕是停用的，通常要先完成驗證碼 |
| 找不到／沒有領取鈕／未確認領取 | 找不到卡片、卡片上沒有可用的按鈕，或按了沒確認到 |
| 失敗／無法接取 | 連續錯誤太多而放棄；或伺服器拒絕接取（多半是地區限制） |
| 接取中…／已略過／不支援 | 正在送接取請求；過期、未接取、被排除，或類型沒有自動化 |

介面跟隨 Discord 的語言（讀 `locale` cookie，沒有才看頁面 `lang`、瀏覽器語言），支援英文、繁體中文、簡體中文；其他語言顯示英文。Discord 內切換語言後面板約 1 秒內重新掛載，設定頁沿用最後一次在 Discord 頁面偵測到的語言。Console 的 `[Discord Auto Quest]` 日誌是英文。

## 設定

設定存在 `chrome.storage.local` 的 `settings.v1`，儲存後下次開始執行才套用。

| 設定 | 預設 | 範圍／說明 |
|---|---|---|
| `autoStart` 進入任務頁自動開始 | 開 | 進 `/quest-home` 等 3 秒自動啟動 |
| `autoEnroll` 自動接取任務 | 開 | 只接取尚未開始且類型受支援的任務 |
| `autoRescan` 完成後定期重掃 | 開 | 每 5 分鐘重掃；關閉則跑完就停 |
| `videoProbe` 影片倍速探測 | 開 | 連續全額授予後小幅提高上限，被限制就收回 |
| `concurrency` 同時執行任務數 | 5 | 1–10 |
| `videoStepMs` 影片步進間隔 | 1000 ms | 500–5000 ms |
| `logLevel` Console 日誌層級 | `info` | `silent`／`error`／`warn`／`info` |

影片抖動比例（0.15）、心跳間隔（20000 ms）與心跳抖動比例（0.5）固定使用預設值，不開放調整。

> [!WARNING]
> 同時跑的任務越多，請求量越大，被 429 限流的機會也越高。想保守一點，把 `concurrency` 調到 1–2，其他維持預設。

## 運作原理

```text
Discord 頁面
├─ content/user-agent-override.js   MAIN world，document_start
│    改寫 navigator.userAgent / appVersion / platform / userAgentData
│    HTTP 標頭由 rules.json、rules-ch.json 以 declarativeNetRequest 改寫
├─ background.js                    Service Worker
│    驗證來源（Discord 分頁 + https host 白名單）
│    按需注入 quest-home.js（ISOLATED）、quest-code.js、claim-check.js（MAIN）
│    維護徽章與 chrome.storage.session 的 tabState.v1
├─ content/quest-home.js            ISOLATED，按需注入
│    Shadow DOM 面板、設定、領取 UI，用 postMessage 跟引擎溝通
└─ page/quest-code.js               MAIN，按需注入
     掃描 webpack 模組取得 QuestsStore 與 HTTP API
     接取 → 排序 → 併發執行 → 待機 → 重掃
```

- **為什麼要改 UA**：部分任務只發給桌面版客戶端。UA、版本、brands、平台只有一個來源 `src/shared/desktop-profile.ts`，建置時產生 DNR 規則。
- **為什麼注入 MAIN world**：進度要透過 Discord 頁面自己的 HTTP 模組送出，才會帶著正確的認證與標頭；隔離世界拿不到 webpack 模組。
- **找模組**：掃描 `webpackChunkdiscord_app` 的模組快取，用形狀辨識 `QuestsStore`、`ChannelStore`、`GuildChannelStore`、`UserStore` 與 API client；store 為空或形狀不對時退回 `GET /quests/@me`。
- **任務解析與排序**：優先讀 `taskConfigV2`，沒有才退回 `taskConfig`；camelCase 與 snake_case 都吃，`join_operator: "and"` 的多任務不支援。剩餘時間少的先跑，worker 數是 `min(concurrency, 待辦數)`，起始隨機錯開最多 3 秒。
- **影片**：`POST /quests/{id}/video-progress`，由客戶端指定 `timestamp`。起始 2 倍，每次成功約成長 1.5 倍，初始上限 10 倍；只有回應真的帶著該任務的 `progress` 才算全額授予（只回 timestamp 不算）。連續 3 次全額授予且到上限時，探測把上限 +2，最高 20 倍。伺服器給得比宣稱少超過 1 秒，或回非 429 的 4xx，就立刻收緊倍速並停止探測；429 只交給全域退避，不動倍速。
- **遊戲／直播／活動**：`POST /quests/{id}/heartbeat`，進度由伺服器在回應裡給，客戶端只能讀，不能加速。同一個 `stream_key` 的心跳會排隊，一般心跳至少間隔 2 秒；完成、取消或中止時會送最後一次 terminal 心跳。
- **接取**：`POST /quests/{id}/enroll` 先送完整 body（含伺服器給的 `traffic_metadata_sealed`）；回 400 才依序退回 `{ location: 11 }` 與 `{}`，非 400 就停。
- **429 退避**：所有請求共用一個全域閘門。指數退避 2 秒起、上限 120 秒；`retry_after`／`Retry-After`（含 HTTP-date 與 `Headers` 實例）是硬下限，不會被 120 秒截斷；429 最短退避 1.5 秒。連續 3 次 429 或連續 3 次逾時就停止本輪，不自動重掃。
- **緊急熔斷**：401、403、Quest 存取受限、帳號異常訊號，第一次就停掉所有 worker、跳過 terminal 心跳，把 breaker 寫進 `chrome.storage.local` 的 `safety.v1`（10 分鐘），並廣播給所有 Discord 分頁。
- **冷卻與重置**：429 期間顯示「冷卻中 m:ss」，冷卻結束要自己再按開始。「重製」會清掉執行狀態、快取與徽章，但保留仍有效的 breaker／cooldown，不能用來繞過安全下限。
- **多分頁與無回應**：同 origin 用 Web Locks 互斥，第二個分頁按開始會拿到 `E_BUSY`；不同子網域是不同 origin，仍可能各跑一份。按下開始後 8 秒內引擎沒消息，面板顯示「引擎沒有回應，請按重製」；`tabState.v1` 會在分頁重載、關閉時清除，執行中或等待中超過 90 秒沒更新也會被清掉。

## 獎勵怎麼領

領取這一步需要你按，擴充功能不會自己送 `claim-reward`。任務完成後，面板該列會出現綠色「立即領取」。按下去會用任務 id 或名稱在頁面上找到任務卡，用藍框標示約 2.6 秒並按下卡片上 Discord 自己的領取按鈕，再讀 `QuestsStore` 的 `claimedAt`（必要時看卡片文字）確認真的領到，才更新成「已領取」。

> [!IMPORTANT]
> 如果 Discord 要求驗證碼，卡片上的按鈕會是停用的，面板顯示「無法領取」。請自己在 Discord 完成驗證再回來按。本專案不會繞過驗證碼，也不在背景代送領取 API。

## 常見問題與排錯

按鈕沒出現：確認網址含 `/quest-home`、擴充功能有啟用、改過程式碼要重新載入並重整分頁。Console 看兩個地方：頁面 Console（F12）看 `quest-home.js`、`quest-code.js`、UA 覆寫；Service Worker Console（擴充功能頁 →「Service Worker」）看 `background.js`。

| 現象 | 意思與處理 |
|---|---|
| 「冷卻中 m:ss」／`E_RATE_LIMITED` | 被 429 限流。等倒數完再按開始；把 `concurrency` 調低可降低發生機率 |
| 「登入失效，已緊急停止」／`E_AUTH_FAILED` | 401。重新登入、確認帳號正常，breaker 10 分鐘後再手動開始 |
| 「Discord 拒絕請求，已緊急停止」／`E_FORBIDDEN` | 403。確認帳號與 Quest 權限，不要一直重試 |
| 「Quest 存取受限，已緊急停止」／`E_QUEST_RESTRICTED` | 帳號被限制 Quest 存取，先用官方介面確認狀態 |
| 「帳號異常訊號，已緊急停止」／`E_ACCOUNT_ANOMALY` | Discord 回傳帳號異常代碼，先停手 |
| 「Discord 結構已變更」／`E_STRUCTURE_CHANGED` | 前端改版或找不到 store／API。重整頁面、更新擴充功能再試 |
| 「網路逾時」／`E_NETWORK_TIMEOUT` | 檢查網路或 VPN，等 breaker 到期再試 |
| 「引擎沒有回應，請按重製」／`E_NO_RESPONSE` | 按重製，確認在 `/quest-home` 後再開始 |
| 「另一個分頁正在執行」／`E_BUSY` | 同網域已有分頁在跑，先停掉或關掉其他任務分頁 |
| 「任務存取已暫停」 | Discord 回傳 Quest 暫停，引擎已停止，等解除再試 |
| `Could not locate QuestsStore` | Discord 內部結構改版，模組掃描條件要更新 |
| `stopped making progress at N/Ms` | 請求成功但伺服器不再給進度，多半被伺服器端擋下，或直播沒觀眾 |
| `Gave up ... after 5 consecutive API errors` | 連續失敗，看 Network 分頁狀態碼 |
| `Could not accept "..." : HTTP 403` | 接取被拒，常見是地區限制或帳號不符資格 |

任務能不能解？不用猜，面板列出全部任務，不支援的標「不支援」，Console 也會印 `Not supported: "..." needs ...`。新出現的類型通常要在 Discord 自己的介面完成，不是送幾個請求就能交差。

## 注意事項與風險

> [!CAUTION]
> 這不是 Discord 官方功能。它透過頁面內模組與非公開 API 推進任務，並把瀏覽器識別偽裝成桌面版客戶端。這些行為可能違反 Discord 服務條款，實務上可能遇到限流、Quest 存取被暫停、帳號被標記或停權。請只用你能承擔風險的帳號，後果自負。

> [!WARNING]
> 不要同時開多個任務分頁，也不要把 `concurrency` 開到 10 又縮短影片步進間隔；請求量暴增只會提高被風控與限流的機率，不會讓伺服器端計算的任務跑得更快。

> [!NOTE]
> 隱私與權限：只要求 `declarativeNetRequestWithHostAccess`、`scripting`、`storage` 與三個 Discord 網域的 host permission，沒有 `tabs`、`cookies`、`webRequest`、`<all_urls>`。不讀取、不儲存、不傳送你的 Discord token 或登入 cookie；唯一從 `document.cookie` 讀的是語言偏好 `locale`，並只在本機 `chrome.storage.local` 記住 `uiLocale.v1`。請求透過頁面自己的 HTTP 模組送出，用的是你目前的登入狀態。設定、安全狀態與分頁狀態只存在本機的 `chrome.storage.local`／`chrome.storage.session`。沒有分析、沒有第三方伺服器、沒有遠端程式碼。

- **地區限制繞不過**：任務清單由 Discord 伺服器依帳號與 IP 決定，改 UA 只能偽裝桌面版，改不了所在國家。
- **直播需要真人觀眾**：`STREAM_ON_DESKTOP` 需要語音頻道裡有其他人，無法偽造。
- **Discord 前端會改版**：webpack export 名稱、store 形狀、任務設定欄位、領取卡片 DOM 都可能變；壞掉時通常會看到 `E_STRUCTURE_CHANGED`。
- **接取 API 沒有官方文件**：`POST /quests/{id}/enroll` 的 body 是從實際請求歸納出來的，伺服器改格式時會接取失敗，Console 錯誤訊息是修正依據。
- **UA 偽裝與版本相依**：目前對齊一組已知可用的桌面版 Discord／Electron／Chromium 版本，Discord 更新後可能要調 `src/shared/desktop-profile.ts`。
- **沒有上架商店**：目前是未封裝載入，Chrome 每次啟動會提醒開發人員模式。

## 開發與測試

```powershell
npm install
npm run build      # 建置 dist/
npm run typecheck  # tsc --noEmit
npm test           # 先建置，再跑全部測試
npm run check      # typecheck + 全部測試
```

架構與 Discord 相依細節見 `docs/architecture.md`；自動化驗證與仍需真帳號手動驗收的清單見 `docs/verification.md`。建置後可用 Edge headless 載入 `dist/` 檢查 manifest、service worker、options 頁與 mock 面板；Chrome 品牌版 headless 不支援 `--load-extension`，實機仍要手動載入。

## 版本與更新

版本號、下載與變更紀錄以 [GitHub Releases](https://github.com/doukeyi-tw/Discord-Auto-Quest/releases) 為準，`CHANGELOG.md` 只留開發摘要。打包版：下載新 Release 的 zip，解壓覆蓋原資料夾，擴充功能頁按「重新載入」，重整 Discord 分頁。原始碼：`git pull` → `npm install`（有動相依時）→ `npm run build` → 重新載入並重整分頁。

## 授權與致謝

授權 GPL-3.0，全文見 [LICENSE](./LICENSE)。原始任務完成腳本：[aamiaa](https://gist.github.com/aamiaa/204cd9d42013ded9faf646fae7f89fbb)；打包成瀏覽器擴充功能：[6Together9 / nvckai — Discord-Web-Auto-Quest-Extension](https://github.com/nvckai/Discord-Web-Auto-Quest-Extension)；介面設計與 v1.0 重寫：本專案；貢獻與維護：[doukeyi-tw](https://github.com/doukeyi-tw)。
