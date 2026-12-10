#!/usr/bin/env node
// PreToolUse hook：Claude 要寫檔（Write／Edit）之前，掃描「要寫進去的內容」有沒有敏感資訊。
// 有的話 exit 2 擋下來，stderr 的訊息會回傳給 Claude，讓它自己改掉再重寫。
//
// 掃兩類東西：
// 1. 通用的 secret 格式（下面 PATTERNS），寫死在程式裡，可以公開。
// 2. 你自己的敏感字（公司名、內部網域、專案代號），放在「不進版控」的地方：
//    - 環境變數 BLOCKED_WORDS（逗號分隔），或
//    - .claude/hooks/blocked-words.local.txt（一行一個，記得加進 .gitignore）
//    名單本身就是敏感資訊，不能寫在會 commit 的檔案裡。

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const PATTERNS = [
  { name: 'Anthropic API key', re: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'OpenAI API key', re: /sk-(proj-)?[A-Za-z0-9]{32,}/ },
  { name: 'GitHub token', re: /gh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'Telegram bot token', re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/ },
  { name: 'Private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'JWT', re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
];

function loadBlockedWords() {
  const words = (process.env.BLOCKED_WORDS ?? '').split(',');
  const projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const localFile = join(projectDir, '.claude', 'hooks', 'blocked-words.local.txt');
  if (existsSync(localFile)) words.push(...readFileSync(localFile, 'utf8').split(/\r?\n/));
  return words.map((w) => w.trim()).filter((w) => w && !w.startsWith('#'));
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

let input = {};
try {
  input = JSON.parse(readStdin());
} catch {
  process.exit(0); // 讀不懂輸入就放行，hook 本身壞掉不該卡住所有寫檔
}
const toolInput = input.tool_input ?? {};
// Write 帶 content，Edit 帶 new_string；只檢查「新寫入」的部分
const text = [toolInput.content, toolInput.new_string].filter(Boolean).join('\n');

const hits = [];
for (const { name, re } of PATTERNS) {
  if (re.test(text)) hits.push(name);
}
const lower = text.toLowerCase();
for (const word of loadBlockedWords()) {
  // 不把敏感字本身印出來，避免它出現在對話紀錄裡
  if (lower.includes(word.toLowerCase())) hits.push('自訂敏感字（見 blocked-words 名單）');
}

if (hits.length > 0) {
  const unique = [...new Set(hits)];
  console.error(
    `已擋下寫入 ${toolInput.file_path ?? ''}：內容疑似包含 ${unique.join('、')}。\n` +
      '請改用環境變數或通用的範例值（例如 example.com、YOUR_API_KEY）後再寫入。',
  );
  process.exit(2); // exit 2 = 擋下這次工具呼叫，stderr 回給 Claude
}
process.exit(0);
