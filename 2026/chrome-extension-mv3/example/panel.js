// Page Size Meter - DevTools 分頁的畫面
const $ = (id) => document.getElementById(id);
const tabId = chrome.devtools.inspectedWindow.tabId; // 目前 F12 正在檢查的分頁

const END_REASONS = {
  idle: '完成：網路靜止，判定全部載完',
  timeout: '結束：達到最長量測時間',
  manual: '結束：手動停止',
  detached: '結束：偵錯連線中斷',
  restart: '結束：重新開始',
};
const SIGNALS = { load: 'load 事件', marked: 'markLoaded()' };

// 十進位單位，與 DevTools Network 的 transferred 一致
function fmtBytes(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(2) + ' MB';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + ' KB';
  return n + ' B';
}

function fillRow(id, snap, note = '') {
  const cells = $(id).querySelectorAll('td');
  cells[1].textContent = snap ? fmtBytes(snap.bytes) : '-';
  cells[2].textContent = snap ? String(snap.count) : '-';
  cells[3].textContent = snap ? (snap.timeMs / 1000).toFixed(1) + 's' + note : '-';
}

function render(state) {
  const running = !!state && state.status === 'running';
  $('start').disabled = running;
  $('stop').disabled = !running;
  $('status').className = state && state.status === 'error' ? 'error' : '';

  if (!state) {
    $('status').textContent = '';
  } else if (state.status === 'error') {
    $('status').textContent = `無法量測：${state.error}`;
  } else if (running) {
    $('status').textContent = state.loaded ? '載入完成，等待網路靜止…' : '量測中，等待載入完成…';
  } else {
    $('status').textContent = END_REASONS[state.endReason] || state.endReason;
  }

  fillRow('current', state && state.current);
  fillRow('loaded', state && state.loaded, state && state.loaded ? `（${SIGNALS[state.loaded.signal]}）` : '');
  fillRow('final', state && state.final);
}

// 跟背景開一條長連線，持續接收狀態。
// 背景的 service worker 被回收時連線會斷，500ms 後重連（重連會把 worker 喚醒）。
function subscribe() {
  const port = chrome.runtime.connect({ name: 'page-size-meter' });
  port.onMessage.addListener((msg) => {
    if (msg.type === 'state') render(msg.state);
  });
  port.onDisconnect.addListener(() => setTimeout(subscribe, 500));
  port.postMessage({ cmd: 'subscribe', tabId });
}

// 跟著 DevTools 的主題（Settings → Appearance → Theme）切換深淺色
function applyTheme(themeName) {
  document.documentElement.classList.toggle('theme-dark', themeName === 'dark');
}

function init() {
  applyTheme(chrome.devtools.panels.themeName);
  if (chrome.devtools.panels.setThemeChangeHandler) {
    chrome.devtools.panels.setThemeChangeHandler(applyTheme);
  }

  // 一次性指令用 sendMessage
  $('start').addEventListener('click', () => chrome.runtime.sendMessage({ cmd: 'start', tabId }));
  $('stop').addEventListener('click', () => chrome.runtime.sendMessage({ cmd: 'stop', tabId }));

  subscribe();
}

init();
