# AI 輔助開發：可直接複製的設定範例

搭配 [../notes.md](../notes.md)。這些是「改造 harness」的最小範例：讓 Claude Code 在你的專案裡自動遵守規則、自動驗證，而不是每次靠 prompt 提醒。

> 資料夾故意叫 `claude/` 而不是 `.claude/`。如果用 `.claude/`，Claude Code 在這個筆記 repo 裡工作時就會真的載入這些設定。要用的時候，複製到你的專案根目錄並改名成 `.claude/`。

## 檔案

| 檔案 | 用途 | 對應筆記段落 |
|---|---|---|
| `CLAUDE.md.example` | 專案 CLAUDE.md 範本：寫什麼、不寫什麼 | 3.8 讓 codebase 對 AI 友善 |
| `claude/settings.json` | 權限白名單／黑名單 + 註冊 hook | 3.7 Harness |
| `claude/hooks/scan-secrets.mjs` | PreToolUse hook：寫檔前掃描 secret 和自訂敏感字，有就擋下 | 3.12 安全、練習 2 |
| `claude/skills/write-spec/SKILL.md` | Skill：實作前先和你一起寫 spec | 3.5 流派（SDD）、練習 3 |
| `claude/skills/write-spec/spec-template.md` | spec 範本，skill 會照這個格式寫 | 3.5 流派（SDD）、練習 3 |

## 使用方式

```bash
# 在你的專案根目錄
cp path/to/example/CLAUDE.md.example ./CLAUDE.md     # 再依專案修改
mkdir -p .claude
cp -r path/to/example/claude/* .claude/
```

重新啟動 Claude Code 後：

- **確認 hook 生效**：請 Claude 寫一個含有假 API key（例如 `sk-ant-` 後面接 30 個 a）的檔案，應該會被擋下，Claude 會看到錯誤訊息並自己改寫。
- **確認 skill 生效**：輸入 `/write-spec`，或說「這個功能先寫 spec」。

## 自訂敏感字（不要 commit）

hook 除了通用的 secret 格式，也會擋你自己定義的字，例如公司名、內部網域。這份名單**本身就是敏感資訊**，所以不放在任何會 commit 的檔案裡，二選一：

```bash
# 方法 1：環境變數（逗號分隔）
export BLOCKED_WORDS="mycompany,internal.mycompany.com"

# 方法 2：本機檔案，一行一個，# 開頭是註解
echo "mycompany" >> .claude/hooks/blocked-words.local.txt
echo ".claude/hooks/blocked-words.local.txt" >> .gitignore
```

## 單獨測試 hook

hook 就是一個讀 stdin、用 exit code 回應的程式，可以不經過 Claude 直接測：

```bash
echo '{"tool_name":"Edit","tool_input":{"file_path":"a.md","new_string":"hello"}}' \
  | node .claude/hooks/scan-secrets.mjs; echo "exit=$?"
# exit=0 → 放行；exit=2 → 擋下，stderr 會回傳給 Claude
```

## 限制

- hook 只檢查 Claude 透過 Write／Edit 寫入的內容；Claude 用 Bash（例如 `echo ... > file`）寫檔不會經過這個 hook。要更嚴格，就把 `Bash` 也加進 matcher，並解析 `tool_input.command`。
- hook 讀取 `tool_input.content`（Write）和 `tool_input.new_string`（Edit）。這是依 Claude Code 的 Write／Edit 工具輸入欄位寫的，只用模擬的 stdin 測試過；裝進專案後請照上面「確認 hook 生效」的方式實際測一次。
- 正規式只能抓已知格式，不是完整的 secret 掃描。commit 前仍建議再跑一次 gitleaks 之類的工具。
