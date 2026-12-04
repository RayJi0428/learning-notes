// Page Size Meter - 背景程式（service worker）
// 用 chrome.debugger 接上分頁，透過 Chrome DevTools Protocol（CDP）監聽所有網路請求，記錄兩個時間點：
//   ① 載入完成：網頁的 load 事件，或網頁自己呼叫 window.markLoaded() 的當下
//   ② 全部載完：載入完成之後，網路靜止 IDLE_MS 毫秒
// 狀態存在 chrome.storage.session，並透過 Port 推給 DevTools 分頁。

const IDLE_MS = 5000; // 網路靜止多久算全部載完
const TIMEOUT_MS = 60000; // 最長量測時間
const BINDING = '__pageSizeMeter'; // 網頁呼叫這個函式就能通知插件（Runtime.addBinding 建立）

// 在網頁任何腳本執行之前注入（Page.addScriptToEvaluateOnNewDocument）。
// 只在最上層頁面通知，iframe 自己的 load 事件比主頁面早，不能當成載入完成。
const HOOK_SCRIPT = `(() => {
  if (window !== window.top) return;
  const notify = (signal) => { try { window['${BINDING}'](signal); } catch (_) {} };
  window.markLoaded = () => notify('marked');          // 網頁可自訂「載入完成」的時間點
  window.addEventListener('load', () => notify('load')); // 預設用 load 事件
})();`;

// MV3 的 service worker 閒置會被回收，這兩個 Map 會跟著消失。
// 所以它們只當快取，要給畫面看的狀態一律寫進 chrome.storage.session。
const sessions = new Map(); // tabId -> 量測中的 session
const ports = new Map(); // tabId -> Set<Port>，訂閱這個分頁狀態的 DevTools 畫面

const storageKey = (tabId) => `state:${tabId}`;
const send = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

function totals(s) {
  let bytes = 0;
  for (const r of s.requests.values()) bytes += r.bytes;
  return { bytes, count: s.requests.size, timeMs: Date.now() - s.startedAt };
}

// 只把畫面需要的資料送出去（Map 不能直接序列化）
function publicState(s) {
  return {
    status: s.status,
    url: s.url,
    current: totals(s),
    loaded: s.loaded,
    final: s.final,
    endReason: s.endReason,
    error: s.error,
  };
}

// 存進 storage，同時推給所有訂閱的畫面
async function save(s) {
  const state = publicState(s);
  for (const port of ports.get(s.tabId) || []) {
    try { port.postMessage({ type: 'state', state }); } catch (_) {}
  }
  await chrome.storage.session.set({ [storageKey(s.tabId)]: state });
}

async function start(tabId) {
  const old = sessions.get(tabId);
  if (old) await finish(old, 'restart');

  const tab = await chrome.tabs.get(tabId);
  const s = {
    tabId,
    url: tab.url,
    status: 'running',
    startedAt: Date.now(),
    lastActivity: Date.now(),
    requests: new Map(), // requestId -> { url, bytes }
    loaded: null,
    final: null,
    endReason: null,
    error: null,
    timer: null,
  };
  sessions.set(tabId, s);

  try {
    await chrome.debugger.attach({ tabId }, '1.3'); // 頁面上方會出現「正在偵錯此瀏覽器」黃條
    await send(tabId, 'Network.enable');
    await send(tabId, 'Network.setCacheDisabled', { cacheDisabled: true }); // 停用快取才量得到真正的下載量
    await send(tabId, 'Runtime.enable');
    await send(tabId, 'Runtime.addBinding', { name: BINDING });
    await send(tabId, 'Page.enable');
    await send(tabId, 'Page.addScriptToEvaluateOnNewDocument', { source: HOOK_SCRIPT });

    // 從重新整理這一刻開始算，之前的請求都不要
    s.requests.clear();
    s.startedAt = s.lastActivity = Date.now();
    await send(tabId, 'Page.reload', { ignoreCache: true });
  } catch (e) {
    // 例如 chrome:// 頁面不能接 debugger，或分頁已經被其他偵錯工具接走
    s.status = 'error';
    s.error = e && e.message ? e.message : String(e);
    sessions.delete(tabId);
    try { await chrome.debugger.detach({ tabId }); } catch (_) {}
    await save(s);
    return;
  }

  s.timer = setInterval(() => tick(s), 500);
  await save(s);
}

// 每 500ms 檢查一次是否結束，順便把進度推給畫面
function tick(s) {
  const now = Date.now();
  if (s.loaded && now - s.lastActivity >= IDLE_MS) {
    finish(s, 'idle'); // 只在載入完成之後才判定靜止，避免頁面一開始的空檔被當成載完
  } else if (now - s.startedAt >= TIMEOUT_MS) {
    finish(s, 'timeout');
  } else {
    save(s);
  }
}

async function finish(s, reason) {
  if (s.status !== 'running') return;
  clearInterval(s.timer);
  s.status = 'done';
  s.endReason = reason;
  // 全部載完的時間 = 最後一筆網路活動，不含等待靜止的那段
  s.final = { ...totals(s), timeMs: s.lastActivity - s.startedAt };
  sessions.delete(s.tabId);
  await save(s);
  try { await chrome.debugger.detach({ tabId: s.tabId }); } catch (_) {} // 黃條消失
}

// ---- 以下事件監聽器都寫在最外層同步註冊：service worker 重新啟動時才接得到事件 ----

// CDP 事件：所有被接上的分頁的事件都從這裡進來
chrome.debugger.onEvent.addListener((source, method, p) => {
  const s = sessions.get(source.tabId);
  if (!s || s.status !== 'running') return;

  switch (method) {
    case 'Network.requestWillBeSent': {
      if (!/^https?:/i.test(p.request.url)) return; // 略過 data: / blob:
      if (!s.requests.has(p.requestId)) s.requests.set(p.requestId, { url: p.request.url, bytes: 0 });
      s.lastActivity = Date.now();
      break;
    }
    case 'Network.dataReceived': {
      const r = s.requests.get(p.requestId);
      if (!r) return;
      r.bytes += p.encodedDataLength || 0; // 下載中的累計
      s.lastActivity = Date.now();
      break;
    }
    case 'Network.loadingFinished': {
      const r = s.requests.get(p.requestId);
      if (!r) return;
      r.bytes = p.encodedDataLength; // 完成時的實際傳輸量（壓縮後、含 header），以它為準
      s.lastActivity = Date.now();
      break;
    }
    case 'Runtime.bindingCalled': {
      if (p.name !== BINDING) return;
      // 先到先記；但網頁主動呼叫的 markLoaded() 比 load 事件準，可以覆蓋 load
      if (s.loaded && (s.loaded.signal === 'marked' || p.payload !== 'marked')) return;
      s.loaded = { ...totals(s), signal: p.payload };
      s.lastActivity = Date.now(); // 從載入完成開始重新計算靜止時間
      break;
    }
  }
});

// 使用者按了黃條上的「取消」、分頁關閉，debugger 都會斷開
chrome.debugger.onDetach.addListener((source) => {
  const s = sessions.get(source.tabId);
  if (s) finish(s, 'detached');
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const s = sessions.get(tabId);
  if (s) {
    clearInterval(s.timer);
    sessions.delete(tabId);
  }
  chrome.storage.session.remove(storageKey(tabId));
});

// 一次性指令：畫面按「開始」「停止」
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.cmd === 'start') await start(msg.tabId);
    if (msg.cmd === 'stop') {
      const s = sessions.get(msg.tabId);
      if (s) await finish(s, 'manual');
    }
    sendResponse({ ok: true });
  })();
  return true; // 非同步回覆一定要 return true，不然通道會先關掉
});

// 長連線：畫面訂閱某個分頁的狀態，之後由 save() 持續推送
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'page-size-meter') return;
  let tabId = null;

  port.onMessage.addListener(async (msg) => {
    if (msg.cmd !== 'subscribe') return;
    tabId = msg.tabId;
    if (!ports.has(tabId)) ports.set(tabId, new Set());
    ports.get(tabId).add(port);
    // 剛連上就先給一份最新狀態；service worker 重啟過也能從 storage 恢復
    const data = await chrome.storage.session.get(storageKey(tabId));
    port.postMessage({ type: 'state', state: data[storageKey(tabId)] || null });
  });

  port.onDisconnect.addListener(() => {
    const set = ports.get(tabId);
    if (!set) return;
    set.delete(port);
    if (!set.size) ports.delete(tabId);
  });
});
