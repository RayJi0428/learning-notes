# learning-notes

個人學習筆記。每個主題一個資料夾，內容以 `notes.md` 為主，需要圖解或互動演示時才另外加 `interactive.html`。

**網頁版（互動頁可以直接操作）：https://rayji0428.github.io/learning-notes/**

## 索引

| 日期 | 主題 | 標籤 | 互動頁 |
|---|---|---|---|
| 2026-12-24 | [和 AI 合作完成一個需求：以「送出訂單」走完規格到除錯](2026/ai-feature-walkthrough/notes.md) | ai-coding, prompt, specification, code-review, debugging | - |
| 2026-12-10 | [資深工程師的 AI 開發實務：判斷力、Harness 與工作方法](2026/ai-assisted-engineering/notes.md) | ai-coding, claude-code, context-engineering, spec-driven-development, harness | [interactive](2026/ai-assisted-engineering/interactive.html) |
| 2026-12-04 | [每日科技摘要 Bot（RSS + Claude + Telegram + GitHub Actions）](2026/daily-tech-digest/notes.md) | rss, claude-api, telegram-bot, github-actions | [interactive](2026/daily-tech-digest/interactive.html) |
| 2026-12-04 | [Chrome 插件（MV3）：以 Page Size Meter 理解架構](2026/chrome-extension-mv3/notes.md) | chrome-extension, devtools, cdp | [interactive](2026/chrome-extension-mv3/interactive.html) |

新增主題時，在表格**最上面**加一列（新的在上）。

## 目錄結構

```
learning-notes/
├── README.md                  # 索引、命名與整理規範（本檔）
├── 2026/                      # 依年份分類
│   └── topic-name/
│       ├── notes.md           # 核心整理與重點筆記（必有）
│       ├── interactive.html   # 視覺化或互動說明頁（選用）
│       ├── example/           # 可執行的範例程式（選用）
│       └── assets/            # 該主題用到的圖片或附檔（選用）
├── CLAUDE.md                  # 給 Claude 的指示（不發佈到網站）
└── _templates/
    ├── notes-guideline.md     # 筆記撰寫規範：讀者背景、知識分級、8 段結構
    └── note-template.md       # 依規範排好的筆記骨架
```

## 命名規範

- **年份資料夾**：用主題建立當年的西元年，例如 `2026/`。
- **主題資料夾**：英文小寫、單字用 `-` 連接，例如 `chrome-extension-mv3`。名稱要能看出主題，不加日期（日期寫在 notes.md 裡）。
- **檔名固定**：`notes.md`、`interactive.html`、`example/`、`assets/`，不另外取名。
- **assets 內的檔案**：英文小寫加 `-`，例如 `message-flow.png`。

## 整理規範

1. **內容照 [`_templates/notes-guideline.md`](_templates/notes-guideline.md) 的規範寫**，用 `_templates/note-template.md` 當骨架。目的是知識內化，不是文件完整度。
2. **五分鐘快速複習放最前面**：隔很久回來，只看這段就能恢復理解。知識標上 L1／L2／L3，L3 集中到查詢附錄。
3. **只有需要圖解或互動演示時才做 `interactive.html`**，例如流程、架構、會隨操作變化的概念。純文字講得清楚的就不做，避免 repo 膨脹。
4. **interactive.html 要單檔可開**：CSS／JS 寫在同一個檔案，不引用外部 CDN，直接用瀏覽器打開就能看。
5. **圖片放 `assets/`**，筆記用相對路徑引用；大檔（影片、大型 PDF）只放連結，不進 repo。
6. **範例程式放 `example/`**，要能獨立執行，附一份 `README.md` 說明怎麼跑。
7. **這個 repo 是公開的**：不放公司或客戶的原始碼、網域、內部 API 名稱、帳號資訊。工作上學到的東西，改寫成通用範例再放進來。
8. 內容日後有修正，在 notes.md 頂端的「更新」欄位補上日期。
9. **網站用 GitHub Pages（Jekyll）發佈**：`.md` 裡「兩個左大括號」或「左大括號加百分號」開頭的寫法會被當成模板語法處理掉（例如 GitHub Actions 的 secrets 寫法）。這種程式碼要在前後各加一行用 HTML 註解包住的 raw／endraw 標籤，網站就會照原樣顯示，GitHub 上也看不到這兩行。寫法直接照抄 `2026/daily-tech-digest/notes.md` 的 GitHub Actions 那段。（這條規則本身不能寫出那些符號，否則會讓網站建置失敗。）
