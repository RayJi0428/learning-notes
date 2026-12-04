# Daily Tech Digest（範例）

搭配 [../notes.md](../notes.md) 的範例專案。每天固定時間抓 AI／前端／遊戲開發相關的 RSS 與 API，用 Claude 挑出約 12 則、寫成繁中摘要，推送到 Telegram。

> 這個資料夾放在筆記 repo 裡只是範例，`.github/workflows/` 不在 repo 根目錄，所以**不會**在這裡觸發排程。要實際使用，請把整個 `example` 資料夾的內容複製到一個新的 repo。

## 流程

```
GitHub Actions cron
  → 依序抓 sources.mjs 裡的來源（只取 36 小時內）
  → 用 sent.json 去重
  → Claude 篩選＋摘要（structured output 回 JSON）
  → Telegram 推送（依分類分段）
  → sent.json commit 回 repo
```

## 檔案

| 檔案 | 用途 |
|---|---|
| `digest.mjs` | 主程式：抓取 → 過濾 → Claude → Telegram → 存 sent.json |
| `sources.mjs` | 資料來源與分類清單 |
| `sent.json` | 處理過的網址（去重用），由 Actions 每天 commit 回 repo |
| `.github/workflows/daily.yml` | 排程與執行步驟 |
| `.env.example` | 本機完整測試用的環境變數範本 |

## 設定（約 10 分鐘）

### 1. 建 Telegram Bot
1. Telegram 搜尋 **@BotFather** → `/newbot` → 照指示取名 → 拿到 **bot token**
2. 對你的新 bot 隨便傳一句話（沒傳過訊息，bot 不能主動找你）
3. 瀏覽器開 `https://api.telegram.org/bot<TOKEN>/getUpdates`，找 `"chat":{"id":123456789` → 這就是 **chat id**（用完記得清掉瀏覽器歷史，網址裡有 token）

### 2. Anthropic API Key
1. 到 Claude Console（console.anthropic.com）註冊並登入
2. Billing → 儲值最低額度；建議**關掉 auto-reload**，避免意外扣款
3. Limits → 設每月花費上限（例如 US$1）當保險
4. API Keys → Create Key → 複製（只會顯示一次）

### 3. 推上 GitHub
1. 建一個新 repo（建議 private），把這個資料夾的內容推上去
2. repo → Settings → Secrets and variables → Actions → New repository secret，加三個：
   - `ANTHROPIC_API_KEY`
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHAT_ID`
3. Actions 分頁 → Daily Tech Digest → **Run workflow** 手動跑一次確認

## 本機測試

```bash
npm install
npm run dry-run          # 只抓資料、印候選清單，不呼叫 Claude、不推送
```

完整跑一次（會真的推送）：把 `.env.example` 複製成 `.env` 並填入真的值（`.env` 已在 `.gitignore`，不會被 commit），然後：

```bash
node --env-file=.env digest.mjs
```

本機跑完會改到 `sent.json`，不想讓隔天少推的話，捨棄這個檔案的變更即可。

## 調整

| 想改 | 位置 |
|---|---|
| 新增／移除來源 | `sources.mjs` |
| 新增分類 | `sources.mjs` 的 `CATEGORIES`（同時決定推送時的分段順序） |
| 讀者輪廓、篩選口味 | `digest.mjs` 的 `SYSTEM_PROMPT` |
| 挑幾則 | `digest.mjs` 的 `PICK_COUNT` |
| 推送時間 | `.github/workflows/daily.yml` 的 cron（UTC，台灣時間要減 8 小時） |

## 新增有興趣的主題

日報內容由兩件事決定：**候選清單裡有什麼**（來源）和 **Claude 用什麼標準挑**（prompt）。兩個都要動：

1. **找來源**：試 `/feed`、`/rss`、`/rss.xml`、`/atom.xml`；GitHub repo 用 `/releases.atom`；Discourse 論壇用 `/latest.rss`。先用瀏覽器打開確認是 XML
2. **加進 `sources.mjs`**：`{ name, category, type: "rss", url }`；沒有 RSS 但有 JSON API 的，在 `digest.mjs` 寫一個 fetcher 並註冊到 `FETCHERS`
3. **新分類**（需要的話）：加到 `CATEGORIES`，output schema 的 enum 直接引用它
4. **改 `SYSTEM_PROMPT`**：在讀者描述和「優先」清單裡寫進新主題，越具體越好
5. **評估 `PICK_COUNT`**：主題變多、每天固定 12 則的話，舊主題會被擠掉
6. **驗證**：`npm run dry-run` 確認新來源出現 `✓`，推上去後到 Actions 手動跑一次

## 已知事項

- **手動重跑用「Run workflow」，不要用「Re-run jobs」**：Re-run 會 checkout 原本那次的舊 commit，跑的是舊程式碼，push 也可能被拒。
- **GitHub 排程會延遲或被跳過**：整點負載最高，所以 cron 刻意設在非整點。repo 60 天沒有活動，排程會被自動停用（每天 commit `sent.json` 剛好可以避免）。
- **週更來源常常是 0 則**：36 小時內沒有新文是正常的。
- **成本**：每天一次呼叫，約 6～8K input tokens，用 Claude Haiku 5.5，一個月不到 US$0.1。
