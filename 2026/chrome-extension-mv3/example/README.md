# Page Size Meter（教學範例）

搭配 [../notes.md](../notes.md) 的教學用 Chrome 插件。在 F12 加一個「Page Size」分頁，量測任何網頁的兩個數字：

1. **① 載入完成**：網頁的 `load` 事件當下已下載多少。網頁也可以自己呼叫 `window.markLoaded()` 指定時間點，會覆蓋 `load` 事件。
2. **② 全部載完**：載入完成之後，網路靜止 5 秒時總共下載了多少（包含 lazy load 等後續請求）。

大小用**傳輸量**（壓縮後、含 header），單位是十進位 MB，和 DevTools Network 的 transferred 一致。

## 安裝

1. 打開 `chrome://extensions`
2. 開啟右上角「開發人員模式」
3. 按「載入未封裝項目」，選這個 `example` 資料夾

## 試用

1. 打開任一個網頁，按 F12，找到「Page Size」分頁（分頁太多時可能收在 `»` 裡）
2. 按「開始量測」：插件會停用快取並重新整理頁面，頁面上方會出現「正在偵錯此瀏覽器」黃條
3. 等狀態變成「完成」，黃條會自動消失

想試 `markLoaded()`：在自己的網頁裡加 `setTimeout(() => window.markLoaded && window.markLoaded(), 3000);`。

## 檔案與教學重點

| 檔案 | 示範什麼 |
|---|---|
| `manifest.json` | MV3 宣告：權限、背景程式、DevTools 入口 |
| `devtools.html` / `devtools.js` | 用 `chrome.devtools.panels.create` 在 F12 加分頁 |
| `panel.html` / `panel.js` | 不用 inline script、`sendMessage` 送指令、Port 訂閱與斷線重連、跟著 DevTools 主題 |
| `background.js` | `chrome.debugger` + CDP 監聽網路、`addScriptToEvaluateOnNewDocument` 搶先注入、`Runtime.addBinding` 讓網頁通知插件、`storage.session` 保存狀態 |

## 已知限制

- `chrome://`、Chrome 線上應用程式商店等頁面不能接 debugger，會顯示「無法量測」。
- 跨網域 iframe 在另一個行程裡，沒有接上，它的請求不會算進去（完整做法要用 `Target.setAutoAttach`）。
- WebSocket、`data:`、`blob:` 不計入。
- 量測中如果背景程式被回收，進行中的量測會中斷；已完成的結果存在 `storage.session`，不會遺失。
