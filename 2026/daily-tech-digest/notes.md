# 每日科技摘要 Bot：RSS + Claude + Telegram + GitHub Actions

| 項目 | 內容 |
|---|---|
| 主題 | 做一個每天自動推播的資訊管線：抓 RSS／API → 過濾去重 → 用 Claude 篩選摘要 → 推送 Telegram → 用 GitHub Actions 排程 |
| 日期 | 2026-12-04 |
| 更新 | - |
| 標籤 | rss, claude-api, structured-output, telegram-bot, github-actions, cron |
| 來源／情境 | 自己做的每日科技日報 bot，整理成可直接複製使用的範例 [example/](example/) |
| 互動頁 | [interactive.html](interactive.html)：管線模擬，看候選怎麼被過濾、去重，以及 sent.json 記錄方式的差別 |

## 核心結論

1. **把「每天自動推播」拆成一條管線**：排程 → 抓取 → 過濾 → 加工 → 推送 → 存狀態。每一站只做一件事，可以單獨測試和替換（例如 Telegram 換 Discord 只動最後一站）。股價提醒、網站監控都是同一個形狀。
2. **網路程式一定會失敗，要設計成「一個壞掉，其他照跑」**：每個來源各自 `try/catch`、`fetch` 一律加逾時、同網域依序請求避免 429、結束時明確 `process.exit`。
3. **無狀態的排程靠檔案記憶**：GitHub Actions 每次都是全新機器，把處理過的網址寫進 `sent.json` 再 commit 回 repo。時間窗放寬（36 小時）保證不漏，去重保證不重複；而且要記錄**所有候選**，不只挑中的。
4. **讓 LLM 的輸出可以被程式穩定使用**：用 structured output（`json_schema`）保證 JSON 一定能 parse；候選用編號，模型只回 `id`，網址由程式對回去，模型就不可能抄錯或捏造網址。
5. **付費 API 用多層保險控制風險**：key 只放 GitHub Secrets、Console 設每月花費上限、關掉自動儲值。挑選＋摘要這種簡單任務用小模型（Haiku）加 `effort: "low"`，一個月成本不到 US$0.1。

## 背景

每天要追 AI、前端、遊戲開發的消息，來源分散在十幾個網站。想要的是：每天早上 Telegram 收到一則訊息，裡面只有十幾則真的值得看的，每則有一句中文重點。整個系統不需要伺服器：GitHub Actions 負責排程和執行，Claude 負責「讀完幾十則候選、挑出重點」這種需要判斷的工作。

## 重點整理

### 1. 全貌：一條資料管線

| 站 | 做什麼 | 在哪裡 |
|---|---|---|
| 排程 | 每天固定時間叫醒程式 | `.github/workflows/daily.yml` |
| 抓取 | 讀 RSS／API，轉成統一格式 `{ title, url, snippet }` | `sources.mjs`、`collectItems()` |
| 過濾 | 丟掉太舊、已處理過的 | `isFresh()`、`sent.json` |
| 篩選摘要 | Claude 挑重點、寫中文 | `summarize()` |
| 推送 | 排版、切段、發訊息 | `formatMessages()`、`sendTelegram()` |
| 記住 | 存下這次處理過的網址 | `main()` 結尾 + workflow 的 commit 步驟 |

### 2. 資料來源：RSS 與 JSON API

- **RSS／Atom**：網站提供給程式讀的 XML 目錄（標題、連結、日期、摘要），公開、免費，本來就是設計來讓程式讀的。用 `rss-parser` 把兩種格式轉成同一種 JS 物件。
- **JSON API**：沒有 RSS 的就找 API，例如 Hacker News（Algolia API）、Hugging Face Daily Papers。每個 API 欄位不同，各寫一個 fetcher 轉成共同格式。
- **介面統一**：`sources.mjs` 每筆來源有 `type`，`FETCHERS[type]` 決定用哪個函式抓。進入管線後都是同一種形狀，後面的站不用管來源。

**找 RSS 的方法**

- 試網址後綴：`/feed`、`/rss`、`/rss.xml`、`/atom.xml`、`/feed.xml`
- 網頁原始碼搜尋 `application/rss+xml`
- GitHub 任何 repo：`https://github.com/<owner>/<repo>/releases.atom`
- Discourse 論壇：`/latest.rss`

### 3. 抓取的三種失敗

| 問題 | 原因 | 解法 |
|---|---|---|
| 回 429 Too Many Requests | 短時間對同一網域發太多請求；機房 IP（例如 GitHub Actions）也常被擋 | 用 `for...of` + `await` 依序抓，不用 `Promise.all`；不穩的來源（例如未登入的 Reddit RSS）直接換掉 |
| 來源不回應，程式永遠卡住 | 原生 `fetch` 預設沒有逾時 | `fetch(url, { signal: AbortSignal.timeout(15000) })`；`rss-parser` 則是建立時傳 `timeout` |
| 資料都印完了，程式卻不結束 | 還有 keep-alive 連線開著，Node 不會退出；在 Actions 上會一路跑到逾時 | `main().then(() => process.exit(0), ...)` |

設計原則：**每個來源各自 `try/catch`**，失敗只印警告、跳過，不讓整份日報停擺。

```js
for (const source of SOURCES) {
  let fetched;
  try {
    fetched = await FETCHERS[source.type](source);
  } catch (error) {
    console.warn(`⚠️  ${source.name} 抓取失敗：${error.message ?? error}`);
    continue;
  }
  // ...
}
```

### 4. 去重與新鮮度

- **時間窗 36 小時，不是 24**：排程會延遲、偶爾失敗，留 12 小時緩衝，邊界上的文章才不會漏。
- **`sent.json` 去重**：重疊的部分一定會抓到看過的，靠處理過的網址清單擋掉。
- **兩者互補**：時間窗寬一點保證不漏，去重保證不重複。
- **記錄所有候選，不只挑中的**：只記挑中的 12 則，落選的幾十則隔天又會回到候選，每天被重複評估（浪費 token，也可能某天被「撿回來」推出去）。
- **限制長度**：`.slice(-3000)` 只留最近 3000 筆，避免檔案無限長大。

```js
const updatedHistory = [...sentHistory, ...items.map((item) => item.url)].slice(-SENT_HISTORY_LIMIT);
fs.writeFileSync(SENT_FILE, JSON.stringify(updatedHistory));
```

### 5. 呼叫 Claude：篩選與摘要

```js
const response = await client.messages.create({
  model: "claude-haiku-5-5",
  max_tokens: 16000,
  output_config: {
    effort: "low", // 簡單任務用 low；Haiku 5.5 預設是 medium，要明確設定
    format: { type: "json_schema", schema: OUTPUT_SCHEMA },
  },
  system: SYSTEM_PROMPT,
  messages: [{ role: "user", content: `今天的候選清單：\n\n${candidateList}` }],
});

if (response.stop_reason === "refusal") throw new Error("模型拒絕處理");
const { picks } = JSON.parse(response.content.find((b) => b.type === "text").text);
```

**System prompt：把「口味」寫成規則**

- 講清楚讀者是誰、優先什麼、略過什麼（「略過純行銷、八卦、重複報導」），不要寫空泛的「挑好的」。
- 規定輸出格式：標題 20 字內、摘要 1 句 40 字內、不要開場白、不要重複標題。
- 日報品質八成取決於這段；內容不合口味時第一個改它。

**Structured output**

- 只在 prompt 裡說「請回傳 JSON」，模型偶爾會多一句說明或漏欄位，`JSON.parse` 就爆了。
- `output_config.format` 給 `json_schema`，API 保證回傳的內容符合 schema。
- schema 裡 `category` 的 `enum` 直接引用 `CATEGORIES`，新增分類不用改兩個地方。

**只回 `id`，網址由程式對回去**

候選清單用 `[0] [1] [2]…` 編號送進去，模型回傳 `{ id, category, title_zh, summary_zh }`，程式用 `items[pick.id].url` 取網址，並過濾掉不存在的 id。

**成本估算**（每天約 8K input / 3K output tokens）

| 模型 | 輸入 / 百萬 token | 輸出 / 百萬 token | 每天約 |
|---|---|---|---|
| Claude Haiku 5.5 | $0.10 | $0.50 | $0.0023 |
| Claude Sonnet 5.5 | $2.00 | $10.00 | $0.046 |
| Claude Opus 5.5 | $4.00 | $20.00 | $0.092 |

算法：`8,000 ÷ 1,000,000 × $0.10 + 3,000 ÷ 1,000,000 × $0.50 ≈ $0.0023`。程式會印出每次的 `usage.input_tokens / output_tokens`，可以對照 Actions log 算實際花費。（價格以 2026-12 為準，之後以官方價格頁為準。）

### 6. Telegram Bot API

發訊息就是一個 POST，不需要 SDK：

```js
await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
});
```

- **為什麼要先傳一句話給 bot**：Telegram 防垃圾訊息，bot 不能主動找沒跟它說過話的人。
- **chat id 從哪來**：`getUpdates` 是 bot 的收件匣 API，裡面有你那句話的來源 chat id。
- **HTML 跳脫**：用 `parse_mode: "HTML"` 做粗體和連結；標題裡有 `<`、`&` 時 Telegram 會拒收，要先 `escapeHtml`。
- **訊息切段**：單則上限 4096 字元。以段落為單位累積，快滿了就開新的一則，也不會把 HTML 標籤從中間切斷。

### 7. GitHub Actions 排程

<!-- {% raw %} -->

```yaml
on:
  schedule:
    - cron: "37 23 * * *"   # UTC 23:37 = 台灣隔天 07:37
  workflow_dispatch:          # 允許手動 Run workflow
permissions:
  contents: write             # 允許把 sent.json commit 回 repo
jobs:
  digest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npm install
      - run: node digest.mjs
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
      - name: Save sent history
        run: |
          git add sent.json
          git diff --cached --quiet || git commit -m "chore: update sent history"
          git pull --rebase -X theirs origin main
          git push
```

<!-- {% endraw %} -->

- **cron 五個欄位**：分 時 日 月 星期。GitHub 用 **UTC**，台灣（UTC+8）要減 8 小時；跨到前一天時，如果有設星期條件，星期也要往前一天。
- **避開整點**：整點（尤其 UTC 00:00）排程量最大，可能延遲一小時以上甚至被跳過。設在非整點，並提早一點預留延遲。
- **Secrets**：程式碼會進 git 歷史，key 絕對不能寫在程式裡。Secrets 加密存在 GitHub，執行時用 `env` 注入，log 裡也會自動遮成 `***`。
- **寫回 repo**：需要 `permissions: contents: write`。push 前先 `pull --rebase`，避免執行期間 remote 有新 commit 而被拒。
- **60 天沒活動會停用排程**：每天 commit `sent.json` 剛好讓 repo 保持活躍。

### 8. 金鑰與成本的保險

| 保險 | 防什麼 |
|---|---|
| 關掉 auto-reload | 額度用完被自動扣款 |
| 每月花費上限（例如 US$1） | 程式 bug 造成無限重複呼叫 |
| key 只放 Secrets / `.env` | key 外洩被盜用 |

多層疊起來，最壞情況的損失是可預期的，比「key 永不外洩」這種做不到的保證實際。

**本機完整測試**：Node 20 可以直接讀 `.env`（放在 `.gitignore`）：`node --env-file=.env digest.mjs`。本機跑完會改到 `sent.json`，測完要捨棄這個變更，不然隔天會少推。

## 常見的坑

| 現象 | 原因 | 解法 |
|---|---|---|
| 某來源一直 429 | 請求太密集、或機房 IP 被擋 | 依序抓；換掉不穩的來源 |
| Actions 跑到逾時才結束 | keep-alive 連線讓 Node 不退出 | `main()` 結束後 `process.exit` |
| `JSON.parse` 偶爾失敗 | 只靠 prompt 要求 JSON | 用 `output_config.format` 的 `json_schema` |
| 推出去的連結是錯的 | 讓模型抄寫網址 | 模型只回 id，網址由程式對回去 |
| Telegram 回 400 | 標題含 `<`、`&`；或訊息超過 4096 字元 | `escapeHtml`；依段落切訊息 |
| 同樣的文章每天都被評估 | `sent.json` 只記挑中的 | 記錄整批候選 |
| 排程沒在預期時間跑 | GitHub 排程延遲或跳過；cron 是 UTC | 避開整點；換算時區 |
| 按 Re-run 後 push 失敗 | Re-run 用舊 commit 執行，remote 已有新 commit | 用「Run workflow」重跑；push 前 `pull --rebase` |
| 週更的來源天天 0 則 | 36 小時內本來就沒有新文 | 正常，不是壞掉 |

## 實作範例

[example/](example/)：完整可用的專案，複製到新 repo、設定三個 Secrets 就能跑。設定步驟見 [example/README.md](example/README.md)。

| 想看什麼 | 去哪裡找 |
|---|---|
| 來源與分類 | `sources.mjs` |
| RSS／JSON API 抓取、逾時 | `digest.mjs` 的 `fetchRss()`、`fetchHackerNews()`、`fetchJson()` |
| 依序抓、各自 try/catch | `digest.mjs` 的 `collectItems()` |
| prompt、schema、呼叫 Claude | `digest.mjs` 的 `SYSTEM_PROMPT`、`OUTPUT_SCHEMA`、`summarize()` |
| HTML 跳脫、訊息切段、推送 | `digest.mjs` 的 `escapeHtml()`、`formatMessages()`、`sendTelegram()` |
| 去重、寫回 sent.json | `digest.mjs` 的 `main()` |
| 排程、Secrets、commit 回 repo | `.github/workflows/daily.yml` |

**動手練習**

1. 從 `main()` 往上讀，把每一行對應到管線的哪一站。
2. 用瀏覽器打開一個 `releases.atom`，再把它加進 `sources.mjs`，`npm run dry-run` 確認出現 `✓`。
3. 故意加一個壞網址，確認 dry-run 印出 `⚠️` 而其他來源照常。
4. 不寫程式，直接在瀏覽器用 `sendMessage?chat_id=...&text=...` 叫 bot 說話（之後清掉歷史紀錄）。
5. 把推送時間改成台灣 07:30（答案：`30 23 * * *`）。

**延伸挑戰**

| 挑戰 | 動到哪一站 |
|---|---|
| 週末不推，或週末改推一週精選 | 排程（cron 星期欄位）或程式判斷 `getDay()` |
| 每則加上「為什麼推給你」 | 篩選摘要（schema 加 `reason_zh`） |
| 失敗時用 Telegram 通知自己 | 推送（`main().catch` 裡呼叫 `sendTelegram`） |
| 同一份日報推到 Discord | 推送（Discord webhook 也是一個 POST） |
| 做一個論壇關鍵字監控 bot | 全部複製，只留一個來源，把 Claude 換成關鍵字比對 |

## 參考方向

- Claude API 文件：platform.claude.com/docs（Messages API、Structured outputs、Effort、Pricing）
- Telegram Bot API：core.telegram.org/bots/api（`sendMessage`、`getUpdates`、formatting options）
- GitHub Actions：docs.github.com/actions（`schedule` 事件、Encrypted secrets、`GITHUB_TOKEN` permissions）
- crontab.guru：驗證 cron 語法
- `rss-parser`（npm）、Hacker News Algolia API（hn.algolia.com/api）
- 關鍵字：`AbortSignal.timeout`、`node --env-file`、`HTTP 429 rate limit`、`json_schema structured output`

## 延伸與待辦

- [ ] 用 Batch API 或 prompt caching 進一步降低成本（目前量太小，先記著）
- [ ] 加上簡單的評估：留一週的候選與挑選結果，調 prompt 時對照差異
- [ ] 試試把推送端抽成介面，同時支援 Telegram 與 Discord
