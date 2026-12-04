// 資料來源清單。type: "rss" 走 RSS/Atom；其他 type 由 digest.mjs 內對應的抓取函式處理。
// 某個來源壞掉不會讓整個流程失敗，只會在 log 印警告——看到警告再來這裡修網址即可。
// 不用 Reddit：未登入的 RSS 很容易 429，GitHub Actions 的 IP 也常被直接擋。

export const CATEGORIES = ["AI", "前端", "遊戲開發", "Cocos", "綜合"];

export const SOURCES = [
  // ── AI ──
  { name: "Hugging Face Daily Papers", category: "AI", type: "hf-papers" },
  { name: "Simon Willison", category: "AI", type: "rss", url: "https://simonwillison.net/atom/everything/" },
  { name: "OpenAI News", category: "AI", type: "rss", url: "https://openai.com/news/rss.xml" },
  { name: "Google AI Blog", category: "AI", type: "rss", url: "https://blog.google/technology/ai/rss/" },
  { name: "Hugging Face Blog", category: "AI", type: "rss", url: "https://huggingface.co/blog/feed.xml" },

  // ── 前端 ──
  { name: "JavaScript Weekly", category: "前端", type: "rss", url: "https://cprss.s3.amazonaws.com/javascriptweekly.com.xml" },
  { name: "web.dev", category: "前端", type: "rss", url: "https://web.dev/static/blog/feed.xml" },
  { name: "Smashing Magazine", category: "前端", type: "rss", url: "https://www.smashingmagazine.com/feed/" },

  // ── 遊戲開發 ──
  { name: "Game Developer", category: "遊戲開發", type: "rss", url: "https://www.gamedeveloper.com/rss.xml" },
  { name: "80 Level", category: "遊戲開發", type: "rss", url: "https://80.lv/feed/" },
  { name: "Godot Engine", category: "遊戲開發", type: "rss", url: "https://godotengine.org/rss.xml" },

  // ── Cocos ──
  { name: "Cocos 中文論壇", category: "Cocos", type: "rss", url: "https://forum.cocos.org/latest.rss" },
  { name: "cocos-engine Releases", category: "Cocos", type: "rss", url: "https://github.com/cocos/cocos-engine/releases.atom" },

  // ── 綜合 ──
  { name: "Hacker News", category: "綜合", type: "hn" },
  { name: "iThome", category: "綜合", type: "rss", url: "https://www.ithome.com.tw/rss" },
  { name: "Lobsters", category: "綜合", type: "rss", url: "https://lobste.rs/rss" },
];
