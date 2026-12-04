# Chrome 插件製作流程（Manifest V3）

| 項目 | 內容 |
|---|---|
| 主題 | 從零到發佈做一個 Chrome 插件：組成、manifest、DevTools 分頁、背景程式、訊息溝通、除錯與發佈 |
| 日期 | 2026-12-04 |
| 更新 | - |
| 標籤 | chrome-extension, manifest-v3, devtools, chrome-debugger, cdp |
| 來源／情境 | 工作上寫過一個在 F12 量測遊戲網頁下載量的插件，整理成通用的教學範例 [example/](example/)（Page Size Meter） |
| 互動頁 | [interactive.html](interactive.html)：插件各部分的訊息流程，一步一步演示 |

## 核心結論

1. **插件就是一個資料夾**：普通的 HTML／JS／CSS 加一份 `manifest.json`。manifest 宣告入口和權限，沒宣告的 API 不能用。
2. **每個部分都是獨立環境**：background、DevTools 分頁、網頁本身的變數都不共用，只能靠傳訊息溝通。一次性指令用 `sendMessage`，持續推送用 `connect`（Port）。
3. **MV3 的背景程式會被回收**：service worker 閒置約 30 秒就會被關掉，全域變數會消失。重要狀態一律寫進 `chrome.storage`，畫面端要能斷線重連。
4. **`chrome.debugger` 等於讓插件擁有 F12 的能力**：可以透過 Chrome DevTools Protocol（CDP）拿到每個請求的傳輸量，也能在頁面任何腳本之前注入程式。代價是頁面上方會出現偵錯黃條，上架審核也比較嚴。
5. **開發循環**：「載入未封裝項目」→ 改程式 → 在 `chrome://extensions` 按重新載入（DevTools 分頁還要把 F12 關掉重開）→ 各部分各自開 DevTools 看 console。

## 背景

需求是量測網頁「載入完成時下載了多少」和「全部載完總共多少」。F12 的 Network 只能看到總量，沒辦法在特定時間點（例如 `load` 事件、或網頁自己定義的「可以開始用了」）切一刀，所以寫成插件：在 F12 加一個分頁，按下按鈕後由背景程式接管網頁、監聽所有下載，在訊號出現時拍快照。做插件會碰到的重點，這個範例幾乎都用到了。

## 重點整理

### 1. 插件的組成

| 檔案 | 角色 | 執行在哪裡 |
|---|---|---|
| `manifest.json` | 說明書：名稱、版本、權限、各部分的入口 | （Chrome 讀取用） |
| `background.js` | 背景程式（service worker），真正做事的大腦 | 背景，沒有畫面 |
| `devtools.html` + `devtools.js` | DevTools 入口，只負責在 F12 加一個分頁 | 每次開 F12 時執行 |
| `panel.html` + `panel.js` | 分頁畫面：按鈕、表格 | F12 裡的 Page Size 分頁 |

插件常見的組成：

- **background（service worker）**：常駐背景，可以用大部分 `chrome.*` API。
- **devtools page**：擴充 F12。
- **插件頁面**：popup（點工具列圖示跳出）、options（設定頁）、DevTools panel。
- **content script**：注入到網頁裡執行，可以讀寫 DOM，但能用的 `chrome.*` API 很少。

### 2. manifest.json

```json
{
  "manifest_version": 3,
  "name": "Page Size Meter",
  "version": "1.0.0",
  "minimum_chrome_version": "116",
  "description": "教學範例：在 DevTools 量測網頁載入完成時與全部載完時，總共下載了多少。",
  "permissions": ["debugger", "tabs", "storage"],
  "background": { "service_worker": "background.js" },
  "devtools_page": "devtools.html"
}
```

- `manifest_version` 一定要是 `3`，MV2 已經淘汰。
- `version` 每次發版要調高。
- `permissions`：
  - `debugger`：用 `chrome.debugger` 接管分頁、聽網路事件。
  - `tabs`：用 `chrome.tabs.get` 讀分頁網址。
  - `storage`：用 `chrome.storage.session` 存狀態。
- `devtools_page`：有這行，F12 打開時才會載入 `devtools.html`。
- 權限越少越好：安裝時使用者會看到權限警告，上架審核也會看。

### 3. 在 F12 加一個分頁

`devtools.html` 只是空殼，載入 `devtools.js`，而它只有一行：

```js
chrome.devtools.panels.create('Page Size', '', 'panel.html');
```

想做工具列彈出視窗，就改用 manifest 的 `"action": { "default_popup": "popup.html" }`，觀念相同。

### 4. 畫面（panel.html / panel.js）

就是普通網頁，但有幾個限制／技巧：

- **不能用 inline script**：MV3 的 CSP 禁止 `onclick="..."` 和頁面內的 `<script>...</script>`，事件一律在 JS 裡用 `addEventListener` 綁定。

  ```js
  $('start').addEventListener('click', () =>
    chrome.runtime.sendMessage({ cmd: 'start', tabId }));
  ```

- **取得正在檢查的分頁**：`chrome.devtools.inspectedWindow.tabId`。
- **跟著 DevTools 主題切換深淺色**：讀 `chrome.devtools.panels.themeName`，並用 `setThemeChangeHandler` 監聽切換。
- **複製到剪貼簿**：DevTools 分頁裡 `navigator.clipboard` 常被權限政策擋下，要準備 `document.execCommand('copy')` 備援。

### 5. 背景程式（background.js）

**5-1 接收指令**

```js
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.cmd === 'start') await start(msg.tabId);
    sendResponse({ ok: true });
  })();
  return true; // 要非同步回覆時一定要 return true，不然通道會先關掉
});
```

**5-2 用 `chrome.debugger` 接管分頁**

```js
await chrome.debugger.attach({ tabId }, '1.3');
await send(tabId, 'Network.enable');
await send(tabId, 'Network.setCacheDisabled', { cacheDisabled: true });
await send(tabId, 'Runtime.enable');
await send(tabId, 'Runtime.addBinding', { name: '__pageSizeMeter' });
await send(tabId, 'Page.enable');
await send(tabId, 'Page.addScriptToEvaluateOnNewDocument', { source: HOOK_SCRIPT });
await send(tabId, 'Page.reload', { ignoreCache: true });
```

`send()` 是包裝過的 `chrome.debugger.sendCommand`。接管後所有事件從同一個入口進來：

```js
chrome.debugger.onEvent.addListener((source, method, p) => {
  switch (method) {
    case 'Network.requestWillBeSent': /* 開始下載 */ break;
    case 'Network.dataReceived':      /* 收到一段資料 */ break;
    case 'Network.loadingFinished':   /* 完成；p.encodedDataLength = 實際傳輸量 */ break;
    case 'Runtime.bindingCalled':     /* 網頁呼叫了 binding，收到訊號 */ break;
  }
});
```

**5-3 網頁怎麼通知插件**

```js
const HOOK_SCRIPT = `(() => {
  if (window !== window.top) return;
  const notify = (signal) => { try { window['__pageSizeMeter'](signal); } catch (_) {} };
  window.markLoaded = () => notify('marked');
  window.addEventListener('load', () => notify('load'));
})();`;
```

- `Page.addScriptToEvaluateOnNewDocument`：保證注入的程式在頁面**任何腳本之前**執行。範例用它在網頁上掛 `load` 監聽和 `window.markLoaded()`；同樣的技巧也能拿來包裝網頁既有的函式（用 `Object.defineProperty` 的 setter 攔截全域物件的賦值，再替換方法），在網頁呼叫它的當下通知插件。
- `Runtime.addBinding`：在網頁上建立 `window.__pageSizeMeter()`，網頁一呼叫，背景就收到 `Runtime.bindingCalled`。
- 一般插件（沒用 debugger）的做法：content script 收 `window.postMessage`，再用 `chrome.runtime.sendMessage` 轉給背景。

**為什麼這個範例不用 content script？** content script 拿不到每個請求的實際傳輸量，也不保證比頁面腳本早執行。

### 6. 各部分怎麼溝通

| 方式 | 範例用在哪 | 特性 |
|---|---|---|
| `chrome.runtime.sendMessage` / `onMessage` | 畫面 → 背景：開始、停止 | 一問一答，用完就斷 |
| `chrome.runtime.connect` / `onConnect`（Port） | 背景 → 畫面：持續推送量測進度 | 長連線，可以一直推；斷線有 `onDisconnect` |
| `chrome.storage` | 背景存狀態，畫面重連時先讀一份 | 背景被回收也不會遺失 |

畫面端訂閱與自動重連：

```js
function subscribe() {
  const port = chrome.runtime.connect({ name: 'page-size-meter' });
  port.onMessage.addListener((msg) => { if (msg.type === 'state') render(msg.state); });
  port.onDisconnect.addListener(() => setTimeout(subscribe, 500));
  port.postMessage({ cmd: 'subscribe', tabId });
}
```

背景端在 `onConnect` 記下每個 Port（`Map<tabId, Set<Port>>`），`save()` 時把狀態推給所有訂閱者。

### 7. MV3 service worker 的生命週期

- 閒置約 30 秒會被 Chrome 關掉，記憶體裡的變數全部消失；有事件進來時再重新啟動。
- 對策：
  1. 狀態存進 `chrome.storage.session`（存在記憶體、瀏覽器關掉就清空，適合暫存）；要永久保存用 `chrome.storage.local`。
  2. 畫面端 Port 斷線自動重連，重連後先讀 storage 的最新狀態。
  3. 事件監聽器要寫在檔案最外層（同步註冊），不要包在 `await` 之後，否則 worker 重啟時可能漏接事件。
- 經驗法則：**背景程式的全域變數只當快取，重要的東西寫進 storage。**

### 8. 安裝、修改、除錯

**安裝（開發中）**：`chrome://extensions` → 開啟右上角「開發人員模式」→「載入未封裝項目」→ 選插件資料夾。

**改完怎麼生效**

| 改了什麼 | 怎麼做 |
|---|---|
| `manifest.json`、`background.js` | 在 `chrome://extensions` 按插件卡片上的重新載入 |
| `panel.*`、`devtools.*` | 重新載入後，**把 F12 關掉重開** |

**怎麼看 console**

| 部分 | 怎麼打開它的 DevTools |
|---|---|
| background.js | `chrome://extensions` → 插件卡片「檢查檢視畫面：service worker」 |
| DevTools 分頁（panel.js） | 把 F12 設成獨立視窗，點該分頁後再按 `Ctrl+Shift+I`，開出「DevTools 的 DevTools」 |
| 錯誤總覽 | 插件卡片上出現「錯誤」按鈕時點進去看 |

### 9. 發佈

- **自己或團隊內部使用**：資料夾放進 git，大家「載入未封裝項目」；更新時調高 `version`，pull 後按重新載入。
- **上架 Chrome Web Store**：把資料夾內容壓成 zip，到開發人員後台上傳。需要註冊開發人員帳號（一次性費用），準備圖示、說明、隱私權聲明。`debugger` 這類敏感權限要寫清楚用途，審核較嚴。

## 常見的坑

| 現象 | 原因 | 解法 |
|---|---|---|
| 按鈕綁 `onclick="..."` 沒反應，console 出現 CSP 錯誤 | MV3 禁止 inline script | 全部改成在 JS 檔裡 `addEventListener` |
| `sendResponse` 在 `await` 之後呼叫，對方收到 `undefined` | listener 沒 `return true`，通道已關閉 | 非同步回覆時 listener 要 `return true` |
| 過一陣子背景的變數不見了 | service worker 被回收 | 狀態存 `chrome.storage`，畫面端斷線重連 |
| 改了 panel.js 沒生效 | DevTools 頁面只在 F12 開啟時載入 | 重新載入插件後把 F12 關掉重開 |
| `navigator.clipboard.writeText` 在 DevTools 分頁失敗 | 權限政策擋下 | 用 textarea + `document.execCommand('copy')` 備援 |
| 用 `console.log` 字串當訊號，正式版網頁收不到 | 很多專案的正式 build 會移除 `console.log` | 改用 binding 或包裝網頁的函式來通知 |
| 「載入完成」比預期早很多 | iframe 也會執行注入的腳本，它的 `load` 比主頁面早 | 注入腳本裡判斷 `window === window.top` |
| debugger attach 失敗或中途斷開 | `chrome://` 頁面不能接；同一分頁已接了其他偵錯工具（例如 Puppeteer）；使用者按了黃條的「取消」 | 顯示錯誤訊息；監聽 `chrome.debugger.onDetach` 收尾 |
| 頁面上方出現「正在偵錯此瀏覽器」黃條 | `chrome.debugger` 的規定 | 無法關閉；用完就 `detach`，黃條會消失 |

## 實作範例

[example/](example/)：Page Size Meter，約 300 行，可直接「載入未封裝項目」試用。說明見 [example/README.md](example/README.md)。

| 想看什麼 | 去哪裡找 |
|---|---|
| manifest 寫法 | `manifest.json` |
| 在 F12 加分頁 | `devtools.js` |
| 綁定按鈕、訂閱狀態、自動重連、跟著主題 | `panel.js` 的 `init()`、`subscribe()`、`applyTheme()` |
| 接管分頁、設定 CDP | `background.js` 的 `start()` |
| 聽網路事件、算傳輸量、收網頁訊號 | `background.js` 的 `chrome.debugger.onEvent` |
| 在頁面腳本之前注入程式 | `background.js` 的 `HOOK_SCRIPT` |
| 判定結束、detach | `background.js` 的 `tick()`、`finish()` |
| Port 訂閱與推送、狀態存 storage | `background.js` 的 `chrome.runtime.onConnect`、`save()` |

**建議的練習順序**（每一步先在 Chrome 跑起來再往下，最後就會得到 example 的骨架）：

1. `manifest.json` + `devtools.html/js` + 寫著 Hello 的 `panel.html` → 確認 F12 出現分頁。
2. panel 加按鈕，`sendMessage` 給 background，background `console.log` → 學會看 service worker 的 console。
3. background 用 `chrome.debugger` attach，聽 `Network.loadingFinished`，加總下載量。
4. 用 Port 把加總結果推回 panel 顯示。
5. 狀態存 `chrome.storage.session`，測試 service worker 被回收後畫面還能恢復（可在 `chrome://serviceworker-internals` 手動停止 worker）。

## 參考方向

- Chrome Extensions 官方文件：developer.chrome.com/docs/extensions（Get started、Manifest V3、API reference）
- Chrome DevTools Protocol 指令與事件：chromedevtools.github.io/devtools-protocol（看 `Network`、`Page`、`Runtime`、`Target` 這幾個 domain）
- 關鍵字：`chrome.devtools.panels`、`chrome.debugger`、`service worker lifecycle extension`、`chrome.storage.session`、`content script vs main world`
- 官方範例：GitHub `GoogleChrome/chrome-extensions-samples`

## 延伸與待辦

- [ ] 在 example 加上 `Target.setAutoAttach`，把跨網域 iframe 的請求也算進去
- [ ] 寫一個用 content script 的小插件，比較它和 `chrome.debugger` 注入的差異（isolated world vs main world、`world: "MAIN"`）
- [ ] 試試 popup 與 options 頁，以及 `chrome.storage.sync` 跨裝置同步設定
- [ ] 了解 `chrome.scripting.executeScript` 與 `declarativeNetRequest`
- [ ] 實際走一次 Chrome Web Store 上架流程
