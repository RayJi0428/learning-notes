# Chrome 插件（Manifest V3）：以 Page Size Meter 理解架構

| 項目 | 內容 |
|---|---|
| 主題 | 用一個 DevTools 插件理解 MV3 的組成、背景程式生命週期、訊息傳遞，以及用 `chrome.debugger` 操作 Chrome DevTools Protocol |
| 日期 | 2026-12-04 |
| 更新 | 2026-12-08：依 `_templates/notes-guideline.md` 重寫（知識分級、練習、自我驗收） |
| 標籤 | chrome-extension, manifest-v3, service-worker, devtools, chrome-debugger, cdp |
| 來源／情境 | 工作上寫過一個量測網頁下載量的 F12 插件，改寫成通用範例 [example/](example/)（Page Size Meter，約 300 行） |
| 互動頁 | [interactive.html](interactive.html)：訊息流程逐步演示，包含背景程式被回收的情境 |

**標記說明**
- **L1** 必須理解、**L2** 有印象即可、**L3** 需要時再查（集中在第 8 段查詢附錄）
- 【實作】範例程式碼裡實際這樣做、【推論】設計上的推論、【未驗證】沒有實際測過
- **範例狀態【未驗證】**：example 是從工作上的版本改寫成通用版，改寫後還沒在 Chrome 實際跑過。第一次載入時如果有錯，修正它本身就是很好的練習。

## 建議學習順序

| 階段 | 內容 | 預估時間 |
|---|---|---|
| 1 | 第 1 段「五分鐘快速複習」、第 2 段「整體架構」，搭配 [interactive.html](interactive.html) 點一輪 | 10 分鐘 |
| 2 | 第 3 段「核心技術」的 L1 小節（3-1～3-4） | 15 分鐘 |
| 3 | 照第 8 段的步驟安裝 example 跑一次，然後做練習 1 | 25 分鐘 |
| 4 | 練習 2、3，再做第 7 段「自我驗收」 | 40 分鐘 |
| 之後 | L2 小節、第 4 段「關鍵檔案」、第 5 段「常見問題」、附錄 | 需要時再看 |

階段 1～3 大約 50 分鐘，做完就能看懂架構並改出一個小功能。

---

## 1. 五分鐘快速複習

- **插件就是「多個互相隔離的執行環境」加一份 `manifest.json`**。這個範例有三個環境：
  - **背景程式**（service worker）：做事的大腦
  - **F12 分頁**（panel）：畫面
  - **被量測的網頁**

  三者不共用變數，只能傳訊息。
- **背景程式隨時會被 Chrome 關掉**：閒置約 30 秒就回收，全域變數全部消失。所以要給畫面看的狀態寫進 `chrome.storage.session`，畫面端要會斷線重連。這是從網頁前端轉過來最容易踩的坑。
- **兩種訊息**：
  - 畫面對背景下「開始／停止」這種一次性指令，用 `sendMessage`
  - 背景持續把進度推給畫面，用 `connect` 建立的長連線（Port）
- **`chrome.debugger` 讓插件擁有 F12 的能力**：它透過 Chrome DevTools Protocol（CDP）拿到每個請求的實際傳輸量，並在網頁任何腳本之前注入程式。CDP 就是 Puppeteer／Playwright 底層用的協定，學了可以帶走。
- **量測流程**：
  1. 接上分頁 → 停用快取 → 重新整理
  2. 累計每個請求的位元組
  3. 網頁 `load`（或網頁呼叫 `markLoaded()`）時拍第一張快照
  4. 之後網路靜止 5 秒，拍第二張快照
  5. 斷開 debugger
- **改完怎麼生效**：在 `chrome://extensions` 按重新載入。改了 panel 的話，還要把 F12 關掉重開。

## 2. 整體架構與運作流程

### 解決的問題

DevTools 的 Network 面板只看得到「目前總共下載多少」，沒辦法在特定時間點（`load` 事件、網頁自己定義的「可以開始玩了」）切一刀。這個插件在 F12 加一個分頁，自動在這兩個時間點記錄下載量。

### 架構

```
┌─ F12（DevTools）─────────────────┐                ┌─ 背景程式 background.js ──────────┐
│ devtools.js：建立「Page Size」分頁 │                │ sessions Map（記憶體，會消失）     │
│                                   │  sendMessage   │                                   │
│ panel.js  [開始] [停止] ──────────┼───────────────→│ start() / finish()                │
│           render(state) ←─────────┼── Port 推送 ───│ save() ──→ chrome.storage.session │
└───────────────────────────────────┘                └──────────┬────────────────────────┘
                                                                 │ chrome.debugger（CDP）
                                                                 │  指令 ↓   ↑ 事件
                                                      ┌──────────┴────────────────────────┐
                                                      │ 被量測的分頁                       │
                                                      │ HOOK_SCRIPT（最早執行）            │
                                                      │   load / markLoaded() → binding   │
                                                      └───────────────────────────────────┘
```

### 一次量測的完整流程【實作】

1. **開 F12**：Chrome 載入 `devtools.html` → `devtools.js` 呼叫 `chrome.devtools.panels.create`，F12 出現「Page Size」分頁。
2. **打開分頁**：`panel.js` 的 `subscribe()` 用 `chrome.runtime.connect` 開一條 Port，送 `subscribe`。背景從 storage 讀出這個分頁上次的狀態，立刻回傳。所以重開 F12 還看得到上次的結果。
3. **按「開始量測」**：`sendMessage({ cmd: 'start', tabId })` → 背景的 `start()` 依序：
   1. `debugger.attach`，頁面出現偵錯黃條
   2. 開啟 Network／Runtime／Page 三個 domain
   3. 停用快取
   4. 建立 binding `window.__pageSizeMeter`
   5. 註冊 `HOOK_SCRIPT`
   6. 重新整理頁面
4. **頁面載入中**：每個請求的 `Network.*` 事件進到 `chrome.debugger.onEvent`，累計到 `s.requests`，並更新 `lastActivity`。
5. **載入完成**：`HOOK_SCRIPT` 在最上層頁面的 `load`（或 `markLoaded()`）時呼叫 binding → 背景收到 `Runtime.bindingCalled` → 拍快照存進 `s.loaded`。
6. **每 500ms `tick()`**：
   - 把狀態 `save()`，也就是寫進 storage 並推給所有 Port。
   - 如果已經載入完成，而且靜止滿 5 秒，就 `finish('idle')`。
   - 超過 60 秒則 `finish('timeout')`。
7. **`finish()`**：拍最終快照，時間取最後一筆網路活動 → `save()` → `debugger.detach`，黃條消失。

想看動態流程，打開 [interactive.html](interactive.html)，裡面有「正常量測」和「背景程式被回收」兩個情境。

---

## 3. 核心技術與設計原理

每個小節最後都有「**改哪裡、怎麼驗證**」，對應到 example 的程式碼。

### 3-1. 插件的組成與隔離環境（L1）

> **分級理由**：所有 Chrome 插件（以及 Edge、Firefox 的插件）都是這個模型。不懂它就看不懂任何插件的程式碼。

- **是什麼**：插件由幾種「環境」組成，每種能用的 API 不同。

  | 環境 | 這個範例裡的 | 能做什麼 | 限制 |
  |---|---|---|---|
  | 背景程式（service worker） | `background.js` | 幾乎所有 `chrome.*` API、收發所有事件 | 沒有 DOM、會被回收 |
  | 插件頁面 | `devtools.html`、`panel.html` | 有 DOM、可用大部分 `chrome.*` | 頁面關了就結束 |
  | content script | （沒用） | 讀寫網頁 DOM | 能用的 `chrome.*` 很少；和網頁的 JS 變數隔離 |
  | 網頁本身 | 被量測的頁面 | 一般網頁 | 完全拿不到 `chrome.*` |

- **解決什麼問題**：安全。網頁不能直接呼叫插件的高權限 API，插件內部也照權限拆開。
- **為什麼這樣設計**：`manifest.json` 宣告每個環境的入口和權限。沒宣告的 API 就是 `undefined`，安裝時使用者也會看到權限清單。
- **限制與取捨**：環境之間只能傳可以序列化的資料（JSON-like），`Map`、函式、DOM 都傳不過去。所以範例有一個 `publicState()`，把 `Map` 轉成普通物件。
- **還能用在哪**：VS Code 插件（extension host 和 webview 分開）、Electron（main 和 renderer）、Web Worker，都是「隔離環境 + 傳訊息」的同一種模型。
- **改哪裡**：`manifest.json` 的 `background`、`devtools_page`、`permissions`。
- **怎麼驗證**：從 `manifest.json` 拿掉 `"storage"` 後重新載入，背景程式的 console 會出現讀不到 `chrome.storage` 的錯誤。

### 3-2. Service worker 生命週期（L1）

> **分級理由**：MV3 最大的觀念轉變，也是最常見的 bug 來源。檢查 AI 產出的插件程式碼，第一件事就是看它有沒有把重要狀態放在全域變數。

- **是什麼**：MV3 的背景程式是 service worker，沒事做時約 30 秒就被 Chrome 關掉。有事件進來（訊息、debugger 事件、分頁關閉）時再重新啟動，**從檔案第一行重新執行**。
- **解決什麼問題**：MV2 的背景頁常駐記憶體，插件一多就吃資源。MV3 改成用到才開。
- **範例怎麼應對**【實作】：
  1. `sessions`、`ports` 兩個 `Map` 只當快取（檔案開頭的註解有寫）。要給畫面看的狀態，每次 `save()` 都寫進 `chrome.storage.session`。
  2. 所有 `addListener` 都寫在檔案最外層同步執行。worker 重啟、從第一行執行時，監聽器要在事件分派前註冊好，否則會漏接。
  3. 畫面端 Port 斷線後 500ms 重連，重連時背景先從 storage 讀一份狀態回傳。
- **範例沒處理的部分**【實作】：
  - storage 只存「給畫面看的結果」。量測中的 `requests`、計時器 `timer` 只在記憶體裡。
  - 量測中途 worker 被回收的話，量測就中斷，畫面會停在「量測中」。example 的 README 已知限制有寫，練習 3 就是處理這件事。
- **實際多常發生**【推論】：
  - 量測期間 debugger 事件和每 500ms 的 `tick` 持續發生，worker 不太會閒置。
  - Chrome 118 起，使用中的 debugger 連線也會讓 worker 保持存活（Chrome 版本說明有寫，這個範例沒實測）。
  - 但 Chrome 仍可能因為其他原因關掉它，所以設計上不能假設它不會消失。
- **替代方案**：
  - 狀態全部存 storage：寫入太頻繁。`requests` 有幾百筆，每 500ms 序列化一次很浪費。
  - 用 `chrome.alarms` 取代 `setInterval`：alarms 在 worker 重啟後還在，但最短間隔是 30 秒，不適合 500ms 更新。
  - 用 offscreen document 當常駐環境：複雜度高。
- **限制與取捨**：範例選擇「結果可靠、過程盡力」。量測只有幾十秒，中斷了重測就好，不值得為了續跑把所有中間資料寫進 storage。
- **還能用在哪**：
  - 任何「隨時可能被殺掉」的執行環境，例如 serverless function、手機 App 進背景、瀏覽器分頁被凍結。
  - 原則都一樣：**記憶體只當快取，真相存在可以持久化的地方**。
- **改哪裡**：`background.js` 的 `save()`、檔案底部的所有 `addListener`。
- **怎麼驗證**：
  1. 打開 `chrome://serviceworker-internals`，找到這個插件，按 **Stop** 停掉 worker。
  2. 回到 F12 的分頁，應該會在 1 秒內重連，上次的結果還在。

### 3-3. 訊息傳遞：sendMessage、Port、storage（L1）

> **分級理由**：插件各部分唯一的溝通方式。選錯方式會導致收不到回應，或畫面不會更新。

- **是什麼、範例怎麼分工**【實作】：

  | 方式 | 範例用在 | 特性 |
  |---|---|---|
  | `runtime.sendMessage` / `onMessage` | 畫面 → 背景：開始、停止 | 一問一答，回完就斷 |
  | `runtime.connect` / `onConnect`（Port） | 背景 → 畫面：每 500ms 推進度 | 長連線，雙向，有 `onDisconnect` |
  | `storage.session` | 背景存，畫面重連時讀 | 不怕 worker 被回收；瀏覽器關閉或插件重新載入時清空 |

- **為什麼推送要用 Port**：
  - `sendMessage` 必須由發話方主動發起，背景沒辦法「回覆」一個沒問過的問題。
  - 進度是背景主動推的，所以讓畫面先開 Port 訂閱，背景用 `ports` Map 記住「哪些畫面在看哪個分頁」。
- **最容易錯的一行**：`onMessage` listener 裡如果要在 `await` 之後才呼叫 `sendResponse`，listener 必須同步 `return true`，否則通道會先關掉。
- **替代方案**：
  - 畫面每秒用 `sendMessage` 去問狀態（polling）：簡單，但浪費，也有延遲。
  - 只用 `storage.onChanged` 監聽：也可行，而且不怕斷線，但每次推送都要寫 storage。範例本來就會寫，所以這其實是一個可以考慮的簡化方向【推論】。
- **還能用在哪**：
  - 這就是 pub/sub 加上斷線重連，和 WebSocket 客戶端的寫法一樣。
  - `postMessage` 型的 API（iframe、Worker、Electron IPC）都可以套同樣的分工：一次性指令走 request/response，持續資料走訂閱。
- **改哪裡**：
  - `panel.js` 的 `init()`（送指令）、`subscribe()`（訂閱與重連）
  - `background.js` 的 `onMessage`、`onConnect`、`save()`
- **怎麼驗證**：
  1. 在 `save()` 裡加 `console.log(s.tabId, ports.get(s.tabId)?.size)`。
  2. 開兩個分頁，各自打開 F12，同時量測。
  3. 從 log 確認每個分頁只推給自己的那一個 Port，兩個畫面的數字互不干擾。

### 3-4. chrome.debugger 與 Chrome DevTools Protocol（L1 觀念、L3 細節）

> **分級理由**：
> - **觀念是 L1**：插件可以用 CDP 取得 F12 等級的能力，而 CDP 也是 Puppeteer、Playwright、Lighthouse 的底層，跨專案價值高。
> - **個別指令是 L3**：要用時查文件就好，清單在附錄。

- **是什麼**：
  - CDP 是 DevTools 和瀏覽器之間的協定，用「指令（command）」和「事件（event）」兩種訊息溝通，依功能分成 domain（`Network`、`Page`、`Runtime`…）。
  - `chrome.debugger` 讓插件扮演 DevTools 的角色：`attach` 接上分頁 → `sendCommand` 下指令 → `onEvent` 收事件。
- **解決什麼問題**：一般插件 API 拿不到「每個請求壓縮後實際傳了多少位元組」。CDP 的 `Network.loadingFinished` 帶有 `encodedDataLength`。
- **為什麼選它**【實作】：範例需要的三件事，一般 API 都做不到或做不好：
  1. 精確的傳輸量
  2. 停用快取並重新整理，確保量到的是真的下載
  3. 在網頁任何腳本之前注入程式（見 3-5）
- **替代方案**：

  | 方案 | 可以 | 不行 |
  |---|---|---|
  | `chrome.devtools.network`（panel 裡就能用） | 拿到 HAR 格式的請求 | 只有 F12 開著時才有，拿不到注入時機 |
  | `webRequest` | 看到請求的網址和 header | 拿不到實際傳輸量 |
  | 網頁內的 `PerformanceResourceTiming` | 有 `transferSize` | 跨網域資源沒有 `Timing-Allow-Origin` 時是 0 |

- **限制與取捨**：
  - 頁面上方會出現「正在偵錯此瀏覽器」黃條，無法隱藏。
  - 安裝時的權限警告很重，上架審核也嚴。
  - 同一個分頁不能同時被兩個 debugger 接上，例如已經被 Puppeteer 接上的分頁。
  - `chrome://` 頁面不能接。
  - 跨網域 iframe 在另一個行程，需要另外用 `Target.setAutoAttach` 才接得到【推論，範例沒做】。
- **還能用在哪**：
  - Puppeteer／Playwright 的 `CDPSession` 可以下完全一樣的指令。這個範例的量測邏輯可以幾乎原封不動搬到自動化測試或 CI 裡，做成「每次 build 檢查首包大小」。
- **改哪裡**：`background.js` 的 `start()`（下指令）和 `chrome.debugger.onEvent`（收事件）。
- **怎麼驗證**：
  1. 量一個網頁。
  2. 在同一個分頁的 Network 面板勾「Disable cache」並重新整理。
  3. 比對面板底部的 transferred 和插件的「全部載完」。兩者應該接近，但不一定完全相等，因為兩邊的時間範圍不同。

### 3-5. 搶先注入與 binding：讓網頁通知插件（L2）

> **分級理由**：
> - 知道「可以在網頁腳本之前插一段程式」和「網頁怎麼回頭呼叫插件」就夠了。
> - 實際寫法要用時再對照範例。

- **是什麼**【實作】：
  - `Page.addScriptToEvaluateOnNewDocument`：之後每次載入新文件，這段程式都會在網頁自己的腳本之前執行。
  - `Runtime.addBinding`：在網頁的 `window` 上放一個函式（`__pageSizeMeter`）。網頁一呼叫，背景就收到 `Runtime.bindingCalled` 事件和參數字串。
  - 兩者組合 = `HOOK_SCRIPT`。它幫網頁掛 `load` 監聽，並提供 `window.markLoaded()` 給網頁自己定義「載入完成」。
- **為什麼要搶先**：如果晚於網頁腳本注入，可能錯過 `load`，或來不及包裝網頁的函式。
- **一個細節**：`HOOK_SCRIPT` 第一行是 `if (window !== window.top) return;`。iframe 也會執行注入的程式，而 iframe 的 `load` 比主頁面早，不擋的話「載入完成」會太早觸發。
- **訊號的優先順序**：`markLoaded()` 可以覆蓋 `load`，但 `load` 不能覆蓋 `markLoaded()`。網頁自己說的比較準。
- **替代方案**：
  - content script 設 `"run_at": "document_start"` 加 `"world": "MAIN"`，也能在網頁腳本前執行，並和網頁共用變數。
  - 但網頁要通知背景，還得繞 `window.postMessage` → content script → `runtime.sendMessage`。
  - 範例已經接了 debugger，用 binding 最直接。
- **還能用在哪**：Puppeteer 的 `page.evaluateOnNewDocument`、`page.exposeFunction`，以及 Playwright 的 `addInitScript`、`exposeFunction`，都是同一類 CDP 能力的包裝，常用來在 E2E 測試裡 mock 網頁 API。
- **改哪裡**：`background.js` 的 `HOOK_SCRIPT` 和 `Runtime.bindingCalled` 那個 case。
- **怎麼驗證**：
  1. 在被量測頁面的 Console 執行 `window.markLoaded()`，前提是量測進行中，而且 `load` 已經觸發。
  2. 「① 載入完成」那列的時間會更新，括號裡變成 `markLoaded()`。

### 3-6. 「全部載完」的判定邏輯（L2）

> **分級理由**：這是這個專案自己的商業邏輯，不是插件知識。但「用網路靜止判斷完成」是很常見的啟發式做法，值得有印象。

- **做法**【實作】：
  1. 每個網路事件都更新 `lastActivity`。
  2. `tick()` 每 500ms 檢查：已經載入完成，而且 `now - lastActivity >= 5000`，就判定結束。
  3. 最終時間取 `lastActivity - startedAt`，不含那 5 秒的等待。
- **為什麼要「載入完成之後」才開始判斷靜止**：頁面剛開始解析 HTML 時可能有空檔，太早判斷會誤判結束。
- **限制**：
  - 有長輪詢、定時打 API、影片串流的網頁永遠不會靜止，只能等 60 秒 timeout。
  - WebSocket、`data:`、`blob:` 不計入（`requestWillBeSent` 裡用 `^https?:` 過濾）。
- **還能用在哪**：Playwright 的 `waitForLoadState('networkidle')` 是同一種想法。官方文件也不建議拿它當測試的完成條件，原因就是上面這些限制。
- **改哪裡**：`background.js` 的 `IDLE_MS`、`TIMEOUT_MS`、`tick()`、`finish()`。
- **怎麼驗證**：把 `IDLE_MS` 改成 1000 再量同一個有 lazy load 的頁面，「全部載完」的數字通常會變小，因為比較早結束，後續的請求沒算到。

### 3-7. DevTools 分頁與 MV3 頁面限制（L2）

> **分級理由**：寫 F12 分頁才會用到，但「MV3 禁止 inline script」對所有插件頁面都成立。

- **DevTools 分頁怎麼來**【實作】：
  - manifest 的 `devtools_page` 指到 `devtools.html`。
  - 它是一個看不到的頁面，每次開 F12 都會執行。
  - 它唯一的工作是呼叫 `chrome.devtools.panels.create(標題, 圖示, 'panel.html')`。
- **panel 怎麼知道自己在看哪個分頁**：`chrome.devtools.inspectedWindow.tabId`。所有指令都帶著這個 tabId，背景才分得清楚。
- **MV3 的 CSP**：
  - 禁止 `onclick="..."` 和頁面裡的 `<script>…</script>`，一律寫在外部 JS 檔，用 `addEventListener` 綁定。
  - 也不能載入遠端的 JS（例如 CDN），所有程式碼都要打包在插件裡。
- **主題**：讀 `chrome.devtools.panels.themeName`，配合 `setThemeChangeHandler`，切換 `<html>` 上的 class，CSS 變數就跟著換。
- **替代方案**：
  - 不需要綁在 F12 的話，可以用 popup（manifest 的 `action.default_popup`）或 side panel。
  - 架構不變，只是入口不同。
- **改哪裡**：`devtools.js`、`panel.html`、`panel.js`。
- **怎麼驗證**：把 `panel.html` 的按鈕改成 `onclick="alert(1)"`，panel 的 console 會出現 CSP 錯誤（怎麼打開 panel 的 console 見附錄）。

---

## 4. 關鍵檔案與程式碼

依重要程度排序。整個 example 只有這幾個檔案，全部列出。

| 重要度 | 檔案 | 職責 |
|---|---|---|
| 1 | `background.js`（215 行） | 量測的全部邏輯：接 debugger、收事件、判定、存狀態、推送 |
| 2 | `panel.js`（78 行） | 畫面：送指令、訂閱狀態、render |
| 3 | `manifest.json` | 宣告入口與權限 |
| 4 | `panel.html` | 畫面結構與 CSS 變數 |
| 5 | `devtools.html` + `devtools.js` | 只負責在 F12 建立分頁 |

### background.js

- **和其他模組的關係**：
  - 接收 `panel.js` 的 `sendMessage` 和 Port。
  - 透過 `chrome.debugger` 控制被量測的分頁。
  - 唯一會寫 `chrome.storage.session` 的地方。
- **閱讀順序**：
  1. 檔案開頭的常數和 `HOOK_SCRIPT`
  2. `start()`
  3. `chrome.debugger.onEvent`
  4. `tick()` → `finish()`
  5. `save()` → `onConnect`
- **重要邏輯**：
  - `start()` 裡建立的 session 物件 `s` 是整個量測的狀態。`requests` 是 `Map<requestId, { url, bytes }>`。
  - `dataReceived` 一邊累加，`loadingFinished` 再用 `encodedDataLength` 覆蓋成最終值：

    ```js
    case 'Network.loadingFinished': {
      const r = s.requests.get(p.requestId);
      if (!r) return;
      r.bytes = p.encodedDataLength; // 完成時的實際傳輸量（壓縮後、含 header），以它為準
    ```

  - `publicState()` 決定「畫面看得到什麼」。要讓畫面多顯示東西，一定要經過這裡。
  - `finish()` 一開頭有 `if (s.status !== 'running') return;`，防止 timeout、手動停止、detach 同時發生時重複結束。
- **修改時注意**：
  - 新的 `addListener` 一律寫在最外層，不要包在 `async` 函式或 `.then()` 裡。
  - 放進 `publicState()` 的東西要能序列化，而且每 500ms 會寫一次 storage，不要放太大的資料。
  - `sessions` 以 `tabId` 為 key，任何新狀態都要考慮「同時量兩個分頁」。

### panel.js

- **和其他模組的關係**：只和背景溝通，不直接碰被量測的網頁。
- **重要邏輯**：
  - `render(state)` 是純粹的「狀態 → 畫面」。`state` 是 `null` 代表從沒量過，`render` 要能處理。
  - `subscribe()` 斷線自動重連：

    ```js
    port.onDisconnect.addListener(() => setTimeout(subscribe, 500));
    ```

- **修改時注意**：
  - 顯示網址這類外部字串一律用 `textContent`，不要用 `innerHTML`。網址是被量測網站控制的內容，用 `innerHTML` 等於讓它在高權限的插件頁面插入 HTML。
  - 剪貼簿：DevTools 分頁裡 `navigator.clipboard` 常被擋，需要 `document.execCommand('copy')` 備援（L3）。

### manifest.json

- **重要內容**：
  - `"permissions": ["debugger", "tabs", "storage"]`
  - `"background": { "service_worker": "background.js" }`
  - `"devtools_page": "devtools.html"`
- **修改時注意**：
  - 權限越少越好，每多一個，安裝時的警告就多一行。
  - 改了 manifest 一定要在 `chrome://extensions` 重新載入。

### panel.html、devtools.html、devtools.js

- `panel.html`：表格三列的 `id` 是 `current`、`loaded`、`final`，`panel.js` 的 `fillRow()` 依賴這三個 id。
- `devtools.html`／`devtools.js`：只有一行 `panels.create`，幾乎不會改。

---

## 5. 常見問題與除錯思路

**第一步永遠是：先確認錯誤發生在哪個環境**，再打開那個環境的 console。三個環境各有自己的 console（打開方式見附錄）。

| 現象 | 可能原因 | 排查順序 | 怎麼驗證修好了 |
|---|---|---|---|
| F12 沒有「Page Size」分頁 | manifest 錯誤；`devtools.js` 出錯；分頁收在 `»` 裡 | ① `chrome://extensions` 卡片有沒有「錯誤」按鈕 ② 點 `»` ③ F12 關掉重開 | 分頁出現，點進去看到表格 |
| 按「開始」沒反應 | 背景出錯；`onMessage` 沒收到 | ① 開 service worker 的 console 看錯誤 ② 在 `onMessage` 加 log | 頁面出現黃條並重新整理 |
| 顯示「無法量測」 | `chrome://` 頁面；分頁已經被其他偵錯工具接上 | 看錯誤訊息文字；換一般網頁試 | 一般網頁能量 |
| 改了 panel.js 沒生效 | 插件頁面不會自動重新載入 | 重新載入插件 → **F12 關掉重開** | 加一行 log 確認 |
| 畫面停在「量測中」不動 | 量測中 worker 被回收，記憶體裡的 session 不見了 | 看 service worker 的 console 是否重新啟動過；`chrome://serviceworker-internals` 看狀態 | 練習 3 |
| 「載入完成」比預期早很多 | iframe 觸發了 `load` | 確認 `HOOK_SCRIPT` 有 `window.top` 判斷 | 有 iframe 的頁面時間合理 |
| 數字比 Network 面板小很多 | 跨網域 iframe 沒接上；WebSocket 不計；60 秒 timeout 提早結束 | ① 看結束原因是不是 timeout ② Network 面板用 Domain 欄位找 iframe 的請求 | 了解差異的來源，不一定要「修」 |
| `sendResponse` 對方收到 `undefined`，或出現 "message port closed" | listener 沒同步 `return true` | 檢查 `onMessage` listener 的回傳值 | 呼叫方收到 `{ ok: true }` |

### 風險

- **安全**：
  - `debugger` 權限等於能讀寫使用者在任何網站上的所有資料，包括 cookie 和表單內容。
  - 只在自己或團隊內部用沒關係。要上架就要說明用途，而且程式碼不能有任何把資料送出去的地方。
  - panel 顯示外部內容時用 `textContent`（見第 4 段）。
- **相容性**：
  - `minimum_chrome_version` 是 116。
  - CDP 的 `1.3` 是穩定版協定，但個別事件欄位仍可能隨 Chrome 版本變動。
- **維護**：
  - 量測邏輯和畫面分得很清楚，維護風險低。
  - 最大的風險是有人把狀態加在全域變數，或把 `addListener` 寫進非同步流程。review 時優先看這兩點。

---

## 6. 實作練習

做之前先照第 8 段「安裝與開發循環」載入 example 跑一次。參考答案在檔案最後面。

### 練習 1：顯示最大的 5 個請求（15 分鐘）

- **目標**：量測結束後，在表格下方列出傳輸量最大的 5 個請求（大小 + 網址）。
- **驗收條件**：
  1. 量測中就會更新，結束後停在最終結果。
  2. 大小由大到小，和 Network 面板（停用快取、依 Size 排序）的前幾名一致。
  3. **把 F12 關掉再打開，清單還在。**
- **提示**：
  - 畫面上的所有資料都從哪一個函式出去？
  - 驗收條件 3 在測什麼？想想重開 F12 時資料從哪裡來。
- **練到的觀念**：3-1 序列化、3-2 storage、3-3 推送、第 4 段的 `textContent`。

### 練習 2：讓使用者設定靜止秒數（20 分鐘）

- **目標**：在「開始量測」旁邊加一個數字輸入框（秒，預設 5），取代寫死的 `IDLE_MS`。
- **驗收條件**：
  1. 設 2 秒量一個有 lazy load 的頁面，比設 10 秒的結果更早結束、數字更小或相等。
  2. 兩個分頁可以用不同秒數同時量，互不影響。
  3. 輸入空白或 0 時，仍然用 5 秒。
- **提示**：
  - 設定值要怎麼從 panel 送到背景？
  - 存在背景的哪裡，才能滿足驗收條件 2？
  - 為什麼不能存在一個全域變數 `let idleMs`？
- **練到的觀念**：3-3 一次性指令、3-2 狀態放哪裡、3-6 判定邏輯。

### 練習 3：背景程式被回收時告訴使用者（30 分鐘）

- **目標**：量測中 worker 被停掉後，畫面不要卡在「量測中」，要顯示「量測中斷，請重新量測」，黃條也要消失。
- **驗收條件**：
  1. 開始量測一個比較大的頁面，在量測中到 `chrome://serviceworker-internals` 按 Stop。
  2. 回到 F12，約 1 秒內顯示中斷訊息，「開始量測」按鈕可以再按。
  3. 正常量測完全不受影響。
- **提示**：
  - worker 重新啟動時會從第一行執行。這時候怎麼知道「上次有量測沒做完」？storage 和記憶體各有什麼？
  - 畫面重連和你的檢查是同時發生的，誰先跑完？
- **練到的觀念**：3-2 的完整意義、非同步啟動順序。
- 【未驗證】按 Stop 後 debugger 是否仍然接著，要實際試了才知道，所以答案裡 detach 用 `try/catch` 包起來。

---

## 7. 自我驗收

能用自己的話回答、而且方向和檔案最後的參考一致，就算過關。

1. 如果把 `sessions` Map 整個改成存在 `chrome.storage.session`，能解決什麼問題？會帶來哪些新問題？
2. 把 `onMessage` listener 最後的 `return true` 刪掉，這個範例的使用者會看到什麼變化？為什麼？
3. 有人回報：某個網站量到 3 MB，但 Network 面板顯示 8 MB。列出你會依序檢查的三件事。
4. 拿掉 `HOOK_SCRIPT` 裡的 `if (window !== window.top) return;`，哪些網站的結果會變？怎麼變？
5. 「全部載完」的時間為什麼用 `lastActivity - startedAt`，而不是 `finish()` 被呼叫的時間？
6. 同事想做「點工具列圖示，列出目前頁面所有圖片網址」的插件。這個專案的哪些做法要用、哪些不需要？
7. AI 產生的背景程式長這樣，有什麼問題？

   ```js
   chrome.storage.session.get('config').then(({ config }) => {
     chrome.runtime.onMessage.addListener((msg) => handle(msg, config));
   });
   ```

8. 想在 CI 裡用 Playwright 每次 build 都量首頁大小，這份筆記的哪些知識可以直接搬過去？

---

## 8. 查詢附錄

以下都是 L3：知道有這些東西，要用時回來查。

### 安裝與開發循環

- **安裝**：`chrome://extensions` → 右上角「開發人員模式」→「載入未封裝項目」→ 選 `example` 資料夾。
- **改完生效**：

  | 改了什麼 | 怎麼做 |
  |---|---|
  | `manifest.json`、`background.js` | `chrome://extensions` 卡片上的重新載入 |
  | `panel.*`、`devtools.*` | 重新載入，再把 F12 關掉重開 |

- **各環境的 console**：

  | 環境 | 打開方式 |
  |---|---|
  | 背景程式 | `chrome://extensions` → 卡片上「檢查檢視畫面：service worker」 |
  | DevTools 分頁（panel） | F12 改成獨立視窗 → 點到 Page Size 分頁 → 按 `Ctrl+Shift+I`，開出「DevTools 的 DevTools」 |
  | 被量測的網頁 | 一般的 F12 Console |
  | 錯誤總覽 | 卡片上出現「錯誤」按鈕時點進去 |

- **手動停止 worker**：`chrome://serviceworker-internals` → 找到插件 → Stop。
- 插件重新載入時，`storage.session` 也會清空。要測「worker 被回收」只能用 Stop，不能用重新載入。

### 範例用到的 API

| API | 用途 |
|---|---|
| `chrome.devtools.panels.create(title, icon, page)` | 在 F12 加分頁 |
| `chrome.devtools.inspectedWindow.tabId` | 目前檢查的分頁 |
| `chrome.devtools.panels.themeName` / `setThemeChangeHandler` | DevTools 主題 |
| `chrome.runtime.sendMessage` / `onMessage` | 一次性訊息 |
| `chrome.runtime.connect` / `onConnect` / `Port.postMessage` / `onDisconnect` | 長連線 |
| `chrome.storage.session.get/set/remove` | 暫存（瀏覽器關閉清空）；永久保存用 `storage.local` |
| `chrome.tabs.get` / `tabs.onRemoved` | 讀分頁網址／分頁關閉時清理 |
| `chrome.debugger.attach(target, '1.3')` / `detach` / `sendCommand` / `onEvent` / `onDetach` | CDP |

### 範例用到的 CDP 指令與事件

| 指令／事件 | 用途 |
|---|---|
| `Network.enable`、`Network.setCacheDisabled` | 開始收網路事件、停用快取 |
| `Network.requestWillBeSent` | 請求開始（建立紀錄、過濾 `http(s)`） |
| `Network.dataReceived` | 收到一段資料（`encodedDataLength` 累加） |
| `Network.loadingFinished` | 完成（`encodedDataLength` = 最終傳輸量） |
| `Runtime.enable`、`Runtime.addBinding`、`Runtime.bindingCalled` | 網頁呼叫插件 |
| `Page.enable`、`Page.addScriptToEvaluateOnNewDocument`、`Page.reload` | 搶先注入、重新整理 |

### 發佈

- **團隊內部**：資料夾放進 git，大家「載入未封裝項目」。更新時調高 `version`，pull 後重新載入。
- **Chrome Web Store**：
  - 把資料夾內容壓成 zip，上傳到開發人員後台。
  - 需要開發人員帳號（一次性費用）、圖示、說明、隱私權聲明。
  - `debugger` 權限要寫清楚用途，審核較嚴。

### 官方文件與關鍵字

- Chrome Extensions：developer.chrome.com/docs/extensions（Manifest V3、service worker lifecycle、Message passing、chrome.debugger）
- CDP：chromedevtools.github.io/devtools-protocol（`Network`、`Page`、`Runtime`、`Target` domain）
- 官方範例：GitHub `GoogleChrome/chrome-extensions-samples`
- 關鍵字：`extension service worker lifecycle`、`chrome.storage.session`、`content script world MAIN`、`Target.setAutoAttach`

### 延伸方向

- [ ] 用 `Target.setAutoAttach` 把跨網域 iframe 的請求也算進去
- [ ] 改用 content script（`world: "MAIN"`）做「載入完成」訊號，比較和 binding 的差異
- [ ] 把量測邏輯搬到 Playwright 的 `CDPSession`，做成 CI 檢查
- [ ] 試試 popup、side panel、`chrome.storage.sync`

---

## 附錄：練習參考答案

先自己做完再看。下面的程式碼也【未驗證】，以實際在 Chrome 跑出的結果為準。

### 練習 1

**關鍵**：畫面上的所有資料都經過 `publicState()`。加在這裡，Port 推送和 storage 都會自動帶上，所以重開 F12 還在（驗收條件 3）。

`background.js` 的 `publicState()` 加一個欄位：

```js
top: [...s.requests.values()]
  .sort((a, b) => b.bytes - a.bytes)
  .slice(0, 5),
```

`requests` 的值是 `{ url, bytes }` 普通物件，可以直接序列化。`Map` 本身不行，所以要先展開。

`panel.html` 的表格下方加 `<ol id="top"></ol>`，`panel.js` 的 `render()` 最後加：

```js
const top = (state && state.top) || [];
$('top').replaceChildren(...top.map((r) => {
  const li = document.createElement('li');
  li.textContent = `${fmtBytes(r.bytes)}  ${r.url}`; // 網址是外部內容，用 textContent
  return li;
}));
```

**延伸思考**：每 500ms 排序一次幾百筆，成本可以接受。如果請求有上萬筆，可以只在 `finish()` 時算，或維護一個大小固定的 top-5。

### 練習 2

**關鍵**：設定值要跟著「這次量測」走，存在 session 物件上，不能用全域變數。全域變數會被兩個分頁互相覆蓋（驗收條件 2），worker 重啟也會消失。

`panel.html` 在按鈕旁加 `<label><input id="idle" type="number" min="1" value="5" style="width:4em"> 秒</label>`。

`panel.js`：

```js
$('start').addEventListener('click', () =>
  chrome.runtime.sendMessage({ cmd: 'start', tabId, idleMs: Number($('idle').value) * 1000 }));
```

`background.js`：

```js
// onMessage 裡
if (msg.cmd === 'start') await start(msg.tabId, msg.idleMs);

// start() 的簽名與 session 物件
async function start(tabId, idleMs) {
  // ...
  const s = {
    // ...其他欄位不變
    idleMs: Number.isFinite(idleMs) && idleMs >= 1000 ? idleMs : IDLE_MS, // 空白、0 都回到預設
  };

// tick()
if (s.loaded && now - s.lastActivity >= s.idleMs) {
```

空白輸入時 `Number('')` 是 `0`，`0 * 1000` 不滿足 `>= 1000`，回到預設值，符合驗收條件 3。

### 練習 3

**關鍵**：
- worker 重新啟動時，記憶體裡的 `sessions` 一定是空的。這時 storage 裡如果還有 `status: 'running'` 的狀態，就是被中斷的量測。
- **時序問題**：畫面重連時 `onConnect` 會去讀 storage。如果它比你的修正先讀到，就會拿到舊的 `running`，之後再也不會有人推新狀態給它。所以讓 `onConnect` 先等修正完成。

`background.js`，放在檔案最外層（監聽器之前）：

```js
// worker 每次啟動都會執行：storage 裡還在 running、記憶體卻沒有 session 的，就是被中斷的量測
const recovered = (async () => {
  const all = await chrome.storage.session.get(null);
  for (const [key, state] of Object.entries(all)) {
    if (!key.startsWith('state:') || !state || state.status !== 'running') continue;
    const tabId = Number(key.slice('state:'.length));
    await chrome.storage.session.set({
      [key]: { ...state, status: 'error', error: '背景程式被回收，量測中斷，請重新量測' },
    });
    try { await chrome.debugger.detach({ tabId }); } catch (_) {} // 可能早就斷了【未驗證】
  }
})();
```

`onConnect` 裡讀 storage 之前先等它：

```js
port.onMessage.addListener(async (msg) => {
  if (msg.cmd !== 'subscribe') return;
  // ...登記 port 不變
  await recovered; // 確保讀到的是修正後的狀態
  const data = await chrome.storage.session.get(storageKey(tabId));
```

畫面不用改。`render()` 遇到 `status: 'error'` 本來就會顯示「無法量測：…」，並讓「開始量測」可以按。

**為什麼不在 worker 啟動時「續跑」量測**：
- `requests` 的中間資料和計時器都沒保存，續跑的數字不準確。
- 明確告訴使用者「中斷了，請重測」，比給一個錯的數字好。這是 3-2 講的「結果可靠、過程盡力」。

## 附錄：自我驗收參考

1. **能解決**：worker 被回收後量測可以接續。**新問題**：
   - `Map` 要轉成陣列或物件才能存。
   - 每個網路事件都寫 storage，頻率太高。
   - `setInterval` 的 timer 存不進去，要改用其他機制，而 `chrome.alarms` 最短間隔是 30 秒。
   - 寫入是非同步的，連續事件可能互相覆蓋（race condition）。
2. **使用者幾乎看不到差異**。`panel.js` 送指令時沒有使用回應，畫面更新全部靠 Port 推送。差異只會出現在呼叫方的 console，例如 "message port closed before a response was received" 這類錯誤。
   - 這題的重點是：一個看起來「沒影響」的 bug，要看呼叫方是否依賴回應。
3. 依序檢查：
   1. 結束原因是不是 timeout 或手動停止（時間範圍不同）。
   2. 頁面有沒有跨網域 iframe，例如廣告或第三方元件，它們的請求不會被接到。
   3. 是否有 WebSocket 或大量 `blob:`；或 Network 面板沒有停用快取、包含了重新整理前的請求。
4. 有 iframe 的網站，「① 載入完成」會變早、數字變小。iframe 的 `load` 先觸發，背景先到先記，之後主頁面的 `load` 被忽略。靜止計時也會因此提早開始。
5. `finish()` 是在網路靜止 `IDLE_MS` 之後才被呼叫，用它的話每次結果都會多出 5 秒等待時間。`lastActivity` 才是真正最後一筆網路活動的時間。
6. **要用**：
   - manifest 與權限的概念
   - 訊息傳遞（popup → 背景或 content script）
   - CSP 不能用 inline script

   **不需要**：
   - `chrome.debugger` 和 CDP：讀 DOM 用 content script，或 `chrome.scripting.executeScript` 配合 `activeTab` 權限就夠，不需要重型權限和黃條。
   - Port：一問一答就夠。

   判斷依據是「需要的能力」決定 API，不是照抄熟悉的架構。
7. `onMessage` 是在非同步的 `.then()` 裡註冊的。worker 被訊息喚醒、從第一行執行時，監聽器還沒註冊，那則訊息就漏掉了。正確做法：在最外層同步註冊監聽器，在 handler 裡面再 `await` 讀 config。
8. 可以直接搬：
   - CDP 的 Network 事件與 `encodedDataLength` 的意義
   - 停用快取再量
   - 搶先注入 + binding（Playwright 有 `addInitScript`、`exposeFunction`）
   - 網路靜止判定的限制

   不需要：插件的 manifest、service worker、訊息傳遞。Node 的程式不會被回收，也不用跨環境溝通。
