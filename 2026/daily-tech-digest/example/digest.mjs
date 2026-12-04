import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import Parser from "rss-parser";
import { SOURCES, CATEGORIES } from "./sources.mjs";

const DRY_RUN = process.argv.includes("--dry-run");
const SENT_FILE = "sent.json";
// 36 小時而非 24：排程偶爾延遲或某天失敗時，不會漏掉邊界上的文章（重複的會被 sent.json 擋掉）
const MAX_AGE_HOURS = 36;
const MAX_ITEMS_PER_SOURCE = 8;
const PICK_COUNT = 12;
// sent.json 只是去重用，留太多只會讓 repo 一直長大
const SENT_HISTORY_LIMIT = 3000;
// Telegram 單則訊息上限 4096 字元，留點餘裕
const TELEGRAM_CHUNK_LIMIT = 3800;
const USER_AGENT = "daily-tech-digest/1.0 (personal RSS reader)";

const FETCH_TIMEOUT_MS = 15000;
const rssParser = new Parser({ timeout: FETCH_TIMEOUT_MS, headers: { "User-Agent": USER_AGENT } });

async function fetchJson(url) {
  // 原生 fetch 預設不會逾時，來源沒回應就會讓整個流程卡住
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Status code ${response.status}`);
  return response.json();
}

// ───────────── 抓資料 ─────────────

function isFresh(dateString) {
  // 沒有日期的項目（部分 feed 不給）一律保留，靠 sent.json 去重
  if (!dateString) return true;
  const ageHours = (Date.now() - new Date(dateString).getTime()) / 3_600_000;
  return ageHours <= MAX_AGE_HOURS;
}

function cleanSnippet(text) {
  return (text ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
}

async function fetchRss(source) {
  const feed = await rssParser.parseURL(source.url);
  return feed.items
    .filter((item) => isFresh(item.isoDate ?? item.pubDate))
    .map((item) => ({
      title: item.title ?? "",
      url: item.link ?? "",
      snippet: cleanSnippet(item.contentSnippet ?? item.content ?? item.summary),
    }));
}

async function fetchHackerNews() {
  // Algolia 的 front_page 標籤 = 目前首頁；再用分數過濾掉雜訊
  const data = await fetchJson("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30");
  return data.hits
    .filter((hit) => hit.points >= 100)
    .map((hit) => ({
      title: hit.title,
      url: hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID}`,
      snippet: `${hit.points} points, ${hit.num_comments} comments`,
    }));
}

async function fetchHuggingFacePapers() {
  const data = await fetchJson("https://huggingface.co/api/daily_papers?limit=20");
  return data
    .sort((a, b) => (b.paper?.upvotes ?? 0) - (a.paper?.upvotes ?? 0))
    .map((entry) => ({
      title: entry.title ?? entry.paper?.title ?? "",
      url: `https://huggingface.co/papers/${entry.paper?.id}`,
      snippet: cleanSnippet(entry.paper?.summary),
    }));
}

const FETCHERS = { rss: fetchRss, hn: fetchHackerNews, "hf-papers": fetchHuggingFacePapers };

async function collectItems(sentUrls) {
  // 依序抓而非並行：Reddit 同時收到多個請求會回 429
  const items = [];
  for (const source of SOURCES) {
    let fetched;
    try {
      fetched = await FETCHERS[source.type](source);
    } catch (error) {
      console.warn(`⚠️  ${source.name} 抓取失敗：${error.message ?? error}`);
      continue;
    }
    const fresh = fetched.filter((item) => item.url && !sentUrls.has(item.url)).slice(0, MAX_ITEMS_PER_SOURCE);
    console.log(`✓ ${source.name}：${fresh.length} 則`);
    for (const item of fresh) items.push({ ...item, source: source.name, category: source.category });
  }
  return items;
}

// ───────────── LLM 篩選與摘要 ─────────────

// 讀者輪廓與取捨標準：日報的品質主要取決於這段。改成你自己的背景和在意的主題。
const SYSTEM_PROMPT = `你是一位資深工程師的每日科技情報編輯。讀者是台灣的遊戲前端工程師（用 Cocos Creator + TypeScript 開發網頁遊戲），
關注 AI 模型與工具、前端技術、遊戲開發、Cocos 引擎。

從候選清單挑出最值得讀的 ${PICK_COUNT} 則以內：
- 優先：重要的新模型/工具發布、對日常開發有實際影響的技術變化、有深度的技術文章、Cocos 引擎更新與重要討論
- 略過：純行銷、八卦、重複報導同一件事（只留最好的那篇）、求職/抱怨文
- 盡量涵蓋多個分類，但寧缺勿濫
- title_zh：繁體中文標題，20 字以內（專有名詞保留原文）
- summary_zh：1 句繁體中文，40 字以內，只寫標題沒說到的關鍵資訊（數字、影響、跟讀者的關係）
  不要開場白（「本文介紹」「這篇文章」）、不要重複標題、不要空泛形容詞`;

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    picks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          category: { type: "string", enum: CATEGORIES },
          title_zh: { type: "string" },
          summary_zh: { type: "string" },
        },
        required: ["id", "category", "title_zh", "summary_zh"],
        additionalProperties: false,
      },
    },
  },
  required: ["picks"],
  additionalProperties: false,
};

async function summarize(items) {
  const client = new Anthropic();
  const candidateList = items
    .map((item, index) => `[${index}] (${item.category} / ${item.source}) ${item.title}\n    ${item.snippet}`)
    .join("\n");

  // Haiku：挑選＋摘要不需要大模型，成本約 Opus 的 1/40
  const response = await client.messages.create({
    model: "claude-haiku-5-5",
    max_tokens: 16000,
    output_config: { effort: "low", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: `今天的候選清單：\n\n${candidateList}` }],
  });

  if (response.stop_reason === "refusal") {
    throw new Error(`模型拒絕處理：${response.stop_details?.explanation ?? "unknown"}`);
  }
  const textBlock = response.content.find((block) => block.type === "text");
  const { picks } = JSON.parse(textBlock.text);
  console.log(`🤖 ${response.model}：input ${response.usage.input_tokens} / output ${response.usage.output_tokens} tokens`);

  return picks
    .filter((pick) => items[pick.id])
    .map((pick) => ({ ...pick, url: items[pick.id].url, source: items[pick.id].source }));
}

// ───────────── Telegram ─────────────

function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatMessages(picks) {
  const today = new Date().toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei" });
  const sections = [];
  for (const category of CATEGORIES) {
    const inCategory = picks.filter((pick) => pick.category === category);
    if (inCategory.length === 0) continue;
    const entries = inCategory.map(
      (pick) =>
        `• <a href="${escapeHtml(pick.url)}">${escapeHtml(pick.title_zh)}</a>\n` +
        `${escapeHtml(pick.summary_zh)}\n<i>— ${escapeHtml(pick.source)}</i>`,
    );
    sections.push(`<b>【${category}】</b>\n\n${entries.join("\n\n")}`);
  }

  // 依段落切訊息，避免一則超過 Telegram 上限，也避免把 HTML tag 從中間切斷
  const messages = [];
  let current = `📰 <b>每日科技摘要 ${today}</b>`;
  for (const section of sections) {
    for (const block of section.split("\n\n")) {
      if (current.length + block.length + 2 > TELEGRAM_CHUNK_LIMIT) {
        messages.push(current);
        current = block;
      } else {
        current += `\n\n${block}`;
      }
    }
  }
  messages.push(current);
  return messages;
}

async function sendTelegram(text) {
  const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: process.env.TELEGRAM_CHAT_ID,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    }),
  });
  if (!response.ok) throw new Error(`Telegram 發送失敗：${response.status} ${await response.text()}`);
}

// ───────────── main ─────────────

function loadSentUrls() {
  try {
    return JSON.parse(fs.readFileSync(SENT_FILE, "utf8"));
  } catch {
    return [];
  }
}

async function main() {
  const sentHistory = loadSentUrls();
  const items = await collectItems(new Set(sentHistory));
  console.log(`\n共 ${items.length} 則候選`);

  if (DRY_RUN) {
    for (const item of items) console.log(`- (${item.category}) ${item.title}\n  ${item.url}`);
    return;
  }
  if (items.length === 0) {
    await sendTelegram("📰 今天沒有新的科技消息（或所有來源都抓取失敗，請看 Actions log）");
    return;
  }

  const picks = await summarize(items);
  for (const message of formatMessages(picks)) await sendTelegram(message);

  // 整批候選都記為已處理（不只挑中的），否則沒被挑中的明天又會出現在候選裡
  const updatedHistory = [...sentHistory, ...items.map((item) => item.url)].slice(-SENT_HISTORY_LIMIT);
  fs.writeFileSync(SENT_FILE, JSON.stringify(updatedHistory, null, 0));
  console.log(`✅ 已推送 ${picks.length} 則`);
}

// 明確結束：rss-parser 留下的 keep-alive 連線會讓 process 掛著不退出，在 Actions 上會一直跑到逾時
main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
