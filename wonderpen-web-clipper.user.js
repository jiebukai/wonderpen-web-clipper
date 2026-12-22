// ==UserScript==
// @name         妙笔网页剪藏 · WonderPen
// @namespace    wonderpen-web-clipper
// @version      1.2.5
// @description  识别当前网页正文，按章节标题分章写入 WonderPen；支持自定义快捷键与章节识别规则。
// @author       jiebukai
// @match        http://*/*
// @match        https://*/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// @supportURL   https://github.com/jiebukai/wonderpen-web-clipper/issues
// @downloadURL  https://raw.githubusercontent.com/jiebukai/wonderpen-web-clipper/main/wonderpen-web-clipper.user.js
// @updateURL    https://raw.githubusercontent.com/jiebukai/wonderpen-web-clipper/main/wonderpen-web-clipper.user.js
// @homepageURL  https://github.com/jiebukai/wonderpen-web-clipper
// ==/UserScript==

(function () {
  "use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WonderPenCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const NUM_CHARS = "0-9０-９零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟";
  const NUM_RUN_RE = new RegExp("[" + NUM_CHARS + "]+", "g");
  const NUM_CLASS = "\\s*[" + NUM_CHARS + "]+\\s*";
  const DEFAULT_CHAPTER_RULES = Object.freeze([
    "正文第1章",
    "第1章", "第1节", "第1回", "第1卷", "第1部", "第1篇", "第1集", "第1话",
    "1章", "1节", "1回", "1、", "（1）", "(1)",
    "序章", "楔子", "引子", "序幕", "尾声", "后记", "番外", "番外篇",
  ]);

  function normalize(s) {
    return String(s == null ? "" : s)
      .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // 模板中的 * / {编号} / {n} 及直接写出的数字都表示章节编号，其余字符按字面匹配。
  function compileChapterRule(rule) {
    const t = normalize(rule);
    if (!t || t.length > 40) return null;
    let marked = t.replace(/\{编号\}|\{n\}/gi, "*");
    if (!marked.includes("*")) marked = marked.replace(NUM_RUN_RE, "*");
    if (!marked.includes("*")) {
      return new RegExp("^" + escapeRegExp(t) + "(?:[\\s:：、.．·\\-—]+.{0,40})?$");
    }
    return new RegExp("^" + marked.split("*").map(escapeRegExp).join(NUM_CLASS) + ".*$");
  }

  function parseChapterRules(input) {
    const raw = Array.isArray(input) ? input.join("\n") : String(input == null ? "" : input);
    const chunks = raw.split(/[\r\n,，;；]+/).map(normalize).filter(Boolean);
    if (!chunks.length) {
      return { rules: DEFAULT_CHAPTER_RULES.slice(), errors: [], isDefault: true };
    }
    const rules = [];
    const errors = [];
    const seen = new Set();
    for (const rule of chunks) {
      if (seen.has(rule)) continue;
      seen.add(rule);
      if (rule.length > 40) {
        errors.push(`规则「${rule.slice(0, 16)}…」过长（最多 40 个字符）`);
        continue;
      }
      if (!compileChapterRule(rule)) {
        errors.push(`无法识别规则「${rule.slice(0, 16)}」`);
        continue;
      }
      rules.push(rule);
    }
    if (rules.length > 100) errors.push("规则最多填写 100 条");
    const isDefault = rules.length === DEFAULT_CHAPTER_RULES.length &&
      rules.every((rule, i) => rule === DEFAULT_CHAPTER_RULES[i]);
    return { rules, errors, isDefault };
  }

  function makeChapterTester(rulesInput) {
    const parsed = parseChapterRules(rulesInput);
    const compiled = parsed.rules.map(compileChapterRule).filter(Boolean);
    return function (text) {
      const t = normalize(text);
      if (!t || t.length > 60) return false;
      // 问号、感叹号常出现在章节标题里（如“第1章 言出法随？”），只把句号、分号、逗号当作正文句读。
      if (/[。；;，,]$/.test(t)) return false;
      return compiled.some((re) => re.test(t));
    };
  }

  // 整行像章节标题才算：短、命中自定义规则之一、不以句读结尾。
  function isChapterTitle(text, rules) {
    return makeChapterTester(rules)(text);
  }

  function blockToHtml(b) {
    const tag = String(b.tag || "p").toLowerCase();
    const inner = String(b.html == null ? "" : b.html).trim() || escapeHtml(b.text);
    if (tag === "li") return "<ul><li>" + inner + "</li></ul>";
    if (/^h[1-6]$/.test(tag)) return "<" + tag + ">" + inner + "</" + tag + ">";
    if (tag === "blockquote") return "<blockquote>" + inner + "</blockquote>";
    if (tag === "pre") return "<pre>" + inner + "</pre>";
    return "<p>" + inner + "</p>";
  }

  function blocksToHtml(blocks) {
    return (blocks || []).map(blockToHtml).join("\n");
  }

  function countChars(blocks) {
    return (blocks || []).reduce((n, b) => n + normalize(b.text).replace(/\s+/g, "").length, 0);
  }

  function makeDoc(title, blocks, index) {
    return {
      title: normalize(title).slice(0, 1000) || "未命名章节",
      html: blocksToHtml(blocks),
      chars: countChars(blocks),
      blocks: blocks.length,
      index: index || 0,
    };
  }

  function splitArticle(pageTitle, blocks, rules, excluded) {
    const title = normalize(pageTitle).slice(0, 1000) || "未命名文章";
    const isChapterTitle = makeChapterTester(rules);
    const excludedSet = new Set(Array.from(excluded || []));
    const clean = (Array.isArray(blocks) ? blocks : [])
      .map((b) => ({
        tag: String((b && b.tag) || "p").toLowerCase(),
        text: normalize(b && b.text),
        html: b && b.html != null ? String(b.html) : "",
      }))
      .filter((b) => b.text);

    // 去掉与网页标题相同的前导大标题，避免正文里重复一次标题（章节标题不丢）。
    let start = 0;
    const first = clean[0];
    if (
      first &&
      first.tag === "h1" &&
      !isChapterTitle(first.text) &&
      (first.text === title || (first.text.length >= 2 && title.includes(first.text)))
    ) {
      start = 1;
    }

    const marks = [];
    for (let i = start; i < clean.length; i++) {
      if (isChapterTitle(clean[i].text)) marks.push(i);
    }

    if (!marks.length) {
      const body = clean.slice(start);
      if (!body.length) return { title, hasChapters: false, chapters: [] };
      return { title, hasChapters: false, chapters: [makeDoc(title, body, 0)] };
    }

    const chapters = [];
    const preface = clean.slice(start, marks[0]);
    if (preface.length) chapters.push(makeDoc("前言", preface, 0));
    let rawIndex = chapters.length;
    marks.forEach((idx, k) => {
      const end = k + 1 < marks.length ? marks[k + 1] : clean.length;
      const body = clean.slice(idx + 1, end);
      const current = rawIndex++;
      // 被排除的“章节标题”其实是上一章的正文：标题行和后面的内容一起归入上一章。
      if (current > 0 && excludedSet.has(current) && chapters.length) {
        const prev = chapters[chapters.length - 1];
        const extra = [clean[idx]].concat(body);
        prev.html = [prev.html, blocksToHtml(extra)].filter(Boolean).join("\n");
        prev.chars += countChars(extra);
        prev.blocks += extra.length;
      } else {
        chapters.push(makeDoc(clean[idx].text, body, current));
      }
    });
    return { title, hasChapters: true, chapters };
  }

  return {
    DEFAULT_CHAPTER_RULES, normalize, escapeHtml, parseChapterRules,
    isChapterTitle, blocksToHtml, splitArticle,
  };
});

  const WonderPenCore = globalThis.WonderPenCore;

// 注意：extractArticle 会被 chrome.scripting.executeScript 序列化后注入页面，
// 所以它必须完全自包含（所有函数都写在函数体内部）。
function extractArticle(rulesInput) {
  const BLOCK_SEL = "h1,h2,h3,h4,h5,h6,p,blockquote,li,pre,figcaption,section";
  const CANDIDATE_SEL = [
    "article", "main", '[role="main"]', '[itemprop="articleBody"]',
    '[id*="content"]', '[id*="article"]', '[id*="post"]',
    '[class*="post-content"]', '[class*="article-content"]', '[class*="article_content"]',
    '[class*="entry-content"]', '[class*="post-body"]', '[class*="postBody"]',
    '[class*="article-body"]', '[class*="articleBody"]', '[class*="markdown-body"]',
    '[class*="markdown_views"]', '[class*="rich_media_content"]', '[class*="RichText"]',
    "#js_content", ".post", ".entry", ".content",
  ].join(",");
  const DROP_SEL = [
    "script", "style", "noscript", "template", "iframe", "frame", "frameset",
    "object", "embed", "svg", "canvas", "form", "button", "input", "select",
    "textarea", "option", "nav", "header", "footer", "aside", "dialog",
    "img", "picture", "video", "audio", "source", "link", "meta",
  ].join(",");
  const NOISE_RE = /(^|[\s_-])(?:comments?|comment[-_]list|reply|respond|share|sharing|social|sidebar|related|related[-_]posts|recommend(?:ed|ation)?s?|advert(?:isement)?s?|adv|ads?|ad[-_]?box|banner|breadcrumbs?|crumbs?|toolbar|menu|nav|navbar|navigation|footer|header|pagination|pager|page[-_]nav|copyright|login|signin|register|subscribe|newsletter|qrcode|popup|modal|widget|tags?|rewards?|donate|sponsor|popover|dropdown|hidden|feedback|votes?|voting|ratings?|view[-_]tools|tools[-_]box|author[-_]ext|warning[-_]info|ai[-_]?detection|gift)([\s_-]|$)/i;
  const BLOCK_LINE_RE = /^(p|div|section|article|li|h[1-6]|blockquote|pre|tr|figcaption)$/;

  const normalize = (s) => String(s == null ? "" : s)
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const escapeHtml = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const NUM_CHARS = "0-9０-９零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟";
  const NUM_RUN_RE = new RegExp("[" + NUM_CHARS + "]+", "g");
  const NUM_CLASS = "\\s*[" + NUM_CHARS + "]+\\s*";
  const INDENT_RE = /^(?:\t| {2,}|[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000])/;
  const SENTENCE_END_RE = /(?:[。！？!?…]|\.(?=$|["'”’」』）】》]))["'”’」』）】》]*$/;
  const CONTINUATION_RE = /[，、,;；:：—–\-（(“‘《「『]/;
  const DEFAULT_RULES = [
    "正文第1章", "第1章", "第1节", "第1回", "第1卷", "第1部", "第1篇", "第1集", "第1话",
    "1章", "1节", "1回", "1、", "（1）", "(1)",
    "序章", "楔子", "引子", "序幕", "尾声", "后记", "番外", "番外篇",
  ];

  // 会被 chrome.scripting 注入页面执行，不能引用 core.js 的闭包变量；规则判定在此自包含。
  const isHeading = (() => {
    const raw = Array.isArray(rulesInput) ? rulesInput.join("\n") : String(rulesInput == null ? "" : rulesInput);
    let rules = raw.split(/[\r\n,，;；]+/).map(normalize).filter(Boolean);
    if (!rules.length) rules = DEFAULT_RULES;
    const compiled = [];
    for (const rule of rules.slice(0, 100)) {
      if (rule.length > 40) continue;
      let marked = rule.replace(/\{编号\}|\{n\}/gi, "*");
      if (!marked.includes("*")) marked = marked.replace(NUM_RUN_RE, "*");
      if (!marked.includes("*")) {
        compiled.push(new RegExp("^" + escapeRegExp(rule) + "(?:[\\s:：、.．·\\-—]+.{0,40})?$"));
      } else {
        compiled.push(new RegExp("^" + marked.split("*").map(escapeRegExp).join(NUM_CLASS) + ".*$"));
      }
    }
    return (text) => {
      const t = normalize(text);
      if (!t || t.length > 60) return false;
      if (/[。；;，,]$/.test(t)) return false;
      return compiled.some((re) => re.test(t));
    };
  })();

  function appendFlowLine(lines, tag, text, html, indented, forceBreak) {
    if (!text) return;
    const prev = lines[lines.length - 1];
    const looksWrapped = !!prev && (CONTINUATION_RE.test(prev.text) || prev.text.length >= 5 || /^[A-Za-z]+(?:\s+[A-Za-z]+)*$/.test(prev.text));
    if (prev && !forceBreak && !indented && !SENTENCE_END_RE.test(prev.text) &&
        !isHeading(prev.text) && !isHeading(text) && looksWrapped) {
      const sep = /[A-Za-z0-9,;:]$/.test(prev.text) && /^[A-Za-z0-9]/.test(text) ? " " : "";
      prev.text += sep + text;
      prev.html += sep + html;
      return;
    }
    lines.push({ tag, text, html });
  }

  function cleanInline(el) {
    const nodes = [el].concat(Array.prototype.slice.call(el.querySelectorAll("*")));
    for (const n of nodes) {
      for (const a of Array.prototype.slice.call(n.attributes)) {
        const name = a.name.toLowerCase();
        if (name === "style" || name === "class" || name === "id" || name.startsWith("on")) {
          n.removeAttribute(a.name);
        } else if ((name === "href" || name === "src") && /^\s*(javascript|vbscript|data):/i.test(a.value)) {
          n.removeAttribute(a.name);
        }
      }
    }
  }

  // 一些老论坛把整层正文塞进 <pre>，用空 <p></p> 当段落分隔；不能因含空 p 就整块跳过。
  // 这类 pre 里的文字按行还原成独立段落，并剔除夹在其中的编辑标记和纯链接导航。
  function preBlocks(pre) {
    const out = [];
    let buf = "";
    let forceBreak = false;
    const isEdit = (t) => /^(?:版主|楼主|管理员)[:：].*\d{4}[-_年].*编辑$/.test(t) ||
      /^本帖最后由.{1,40}编辑$/.test(t);
    const addText = (raw) => {
      for (const line of String(raw || "").split(/\r\n?|\n/)) {
        const text = normalize(line);
        if (!text || isEdit(text)) {
          forceBreak = true;
          continue;
        }
        appendFlowLine(out, "p", text, escapeHtml(text), INDENT_RE.test(line), forceBreak);
        forceBreak = false;
      }
    };
    const flush = (blank) => {
      if (buf) addText(buf);
      else if (blank) forceBreak = true;
      buf = "";
    };
    const inlineNoise = (el) => {
      const text = normalize(el.textContent);
      if (!text) return false;
      if (isEdit(text)) return true;
      const links = el.querySelectorAll("a");
      if (links.length >= 2) {
        let linked = 0;
        links.forEach((a) => { linked += normalize(a.textContent).length; });
        if (linked / text.length >= 0.8) return true;
      }
      return false;
    };
    function walk(node) {
      if (node.nodeType === 3) {
        buf += String(node.nodeValue || "").replace(/\u00a0/g, " ");
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (/^(script|style|noscript|template|iframe|object|embed|svg|canvas|button|input|select|textarea|img|picture|video|audio)$/.test(tag)) return;
      if (tag === "br") { flush(true); return; }
      if (BLOCK_LINE_RE.test(tag)) {
        flush(false);
        forceBreak = true;
        addText(node.textContent);
        forceBreak = true;
        flush(false);
        return;
      }
      if (inlineNoise(node)) return;
      buf += node.textContent || "";
    }
    for (const child of pre.childNodes) walk(child);
    flush(false);
    return out;
  }

  // 收集"叶子块"：不含其他块级子元素的段落/标题/列表项等，避免父容器重复计文。
  function collectBlocks(container) {
    const out = [];
    const els = container.querySelectorAll(BLOCK_SEL);
    for (const el of els) {
      const tag = el.tagName.toLowerCase();
      if (tag !== "pre" && el.closest("pre")) continue;
      if (tag === "pre" && el.querySelector(BLOCK_SEL)) {
        out.push(...preBlocks(el));
        continue;
      }
      if (el.querySelector(BLOCK_SEL)) continue;
      cleanInline(el);
      const html = el.innerHTML.trim();
      if (!html) continue;
      // 段落里用 <br> 折行的，按缩进和句末标点判断是续行还是新段。
      if (tag !== "pre" && !/^h[1-6]$/.test(tag) && /<br\b/i.test(html)) {
        const lines = [];
        let forceBreak = false;
        for (const seg of html.split(/<br\b[^>]*>/i)) {
          const piece = seg.trim();
          if (!piece) { forceBreak = true; continue; }
          const tmp = el.ownerDocument.createElement("div");
          tmp.innerHTML = seg;
          const rawText = tmp.textContent || "";
          tmp.innerHTML = piece;
          const text = normalize(rawText);
          if (!text) { forceBreak = true; continue; }
          const indented = INDENT_RE.test(rawText.replace(/^[\r\n]+/, ""));
          appendFlowLine(lines, tag, text, piece, indented, forceBreak);
          forceBreak = false;
        }
        out.push(...lines);
      } else {
        const text = normalize(el.textContent);
        if (text) out.push({ tag, text, html });
      }
    }
    return out;
  }

  function fallbackLines(container) {
    const parts = [];
    const BREAK = "\u0001";
    (function walk(node) {
      if (node.nodeType === 3) {
        parts.push(node.nodeValue);
      } else if (node.nodeType === 1) {
        const tag = node.tagName.toLowerCase();
        if (tag === "br") {
          parts.push("\n");
          return;
        }
        const block = BLOCK_LINE_RE.test(tag);
        if (block) parts.push(BREAK);
        for (const child of node.childNodes) walk(child);
        if (block) parts.push(BREAK);
      }
    })(container);
    const lines = [];
    let forceBreak = true;
    for (const token of parts.join("").split(/([\u0001\n]+)/)) {
      if (!token) continue;
      if (/^[\u0001\n]+$/.test(token)) {
        if (token.includes(BREAK) || (token.match(/\n/g) || []).length >= 2) forceBreak = true;
        continue;
      }
      const text = normalize(token);
      if (text) appendFlowLine(lines, "p", text, escapeHtml(text), INDENT_RE.test(token), forceBreak);
      forceBreak = false;
    }
    return lines;
  }

  let title = normalize(document.title);
  if (!title) {
    const h1 = document.querySelector("h1");
    title = h1 ? normalize(h1.textContent) : "";
  }
  const url = location.href;

  if (!document.body) return { title: title || "未命名文章", url, blocks: [] };
  const clone = document.body.cloneNode(true);

  clone.querySelectorAll(DROP_SEL).forEach((el) => el.remove());
  clone.querySelectorAll('[hidden],[aria-hidden="true"]').forEach((el) => el.remove());
  clone.querySelectorAll("*").forEach((el) => {
    const style = el.getAttribute("style") || "";
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) {
      el.remove();
      return;
    }
    if (el === clone) return;
    const id = el.getAttribute("id") || "";
    const cls = el.getAttribute("class") || "";
    if ((id && NOISE_RE.test(id)) || (cls && NOISE_RE.test(cls))) el.remove();
  });

  let best = null;
  for (const el of clone.querySelectorAll(CANDIDATE_SEL)) {
    const blocks = collectBlocks(el);
    const score = blocks.reduce((n, b) => n + b.text.length, 0);
    if (score > 0 && (!best || score > best.score)) best = { el, blocks, score };
  }

  let blocks;
  if (best && best.score >= 50) {
    blocks = best.blocks;
  } else {
    blocks = collectBlocks(clone);
    if (!blocks.length) blocks = fallbackLines(clone);
  }

  return { title: title || "未命名文章", url, blocks };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { extractArticle };
}


  const VERSION = "1.2.5";
  const STORE_KEY = "wonderpen-web-clipper-userscript";
  const HOST_ID = "wonderpen-web-clipper-userscript-host";
  const PANEL_CSS = ":host {\n  --bg: #f5f4f8;\n  --card: #ffffff;\n  --text: #1f1c2e;\n  --muted: #6f6a80;\n  --line: #e6e2ef;\n  --accent: #5b46d9;\n  --accent-weak: #efecff;\n  --ok: #16835b;\n  --warn: #a86a12;\n  --err: #c33a3a;\n}\n\n* { box-sizing: border-box; }\n\nbody {\n  width: 420px;\n  margin: 0;\n  padding: 14px;\n  background: var(--bg);\n  color: var(--text);\n  font: 13px/1.55 \"Segoe UI\", \"Microsoft YaHei UI\", \"PingFang SC\", sans-serif;\n}\n\nh1 { margin: 0; font-size: 15px; font-weight: 650; }\n\n.top {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  margin-bottom: 10px;\n}\n\n.brand { display: flex; align-items: center; gap: 9px; }\n\n.logo {\n  display: grid;\n  place-items: center;\n  width: 32px;\n  height: 32px;\n  border-radius: 9px;\n  background: var(--accent);\n  color: #fff;\n  font-size: 16px;\n  font-weight: 700;\n}\n\n.sub { margin: 0; font-size: 11px; color: var(--muted); }\n\n.conn { display: flex; align-items: center; gap: 6px; max-width: 190px; font-size: 12px; color: var(--muted); text-align: right; }\n.dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: #b9b5c7; }\n.dot.ok { background: var(--ok); }\n.dot.warn { background: var(--warn); }\n.dot.err { background: var(--err); }\n\n.tabs {\n  display: flex;\n  gap: 4px;\n  margin-bottom: 10px;\n  padding: 3px;\n  border-radius: 9px;\n  background: #e9e6f2;\n}\n.tab {\n  flex: 1;\n  height: 31px;\n  padding: 0 10px;\n  border: 0;\n  border-radius: 7px;\n  background: transparent;\n  color: var(--muted);\n  font: inherit;\n  font-weight: 600;\n  cursor: pointer;\n}\n.tab[aria-selected=\"true\"] {\n  background: #fff;\n  color: var(--accent);\n  box-shadow: 0 1px 3px rgba(31, 28, 46, .14);\n}\n.tab:focus-visible, .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }\n\n.card {\n  margin-bottom: 10px;\n  padding: 11px 12px;\n  border: 1px solid var(--line);\n  border-radius: 10px;\n  background: var(--card);\n}\n\n.settings summary { cursor: pointer; font-weight: 600; user-select: none; }\n.settings[open] summary { margin-bottom: 8px; }\n.hint { color: var(--muted); font-size: 11px; font-weight: 400; }\n\n.field { margin-bottom: 8px; }\n.field label, .field-label { display: block; margin-bottom: 3px; color: var(--muted); font-size: 12px; }\n.field input {\n  width: 100%;\n  height: 31px;\n  padding: 4px 8px;\n  border: 1px solid var(--line);\n  border-radius: 7px;\n  background: #fff;\n  color: var(--text);\n  font: inherit;\n}\n.field input:focus, .tree-trigger:focus-visible { outline: 2px solid var(--accent-weak); border-color: var(--accent); }\n.port input { width: 110px; }\n\n.shortcut-row { display: flex; align-items: center; gap: 8px; margin: 8px 0; }\n.shortcut-row kbd {\n  display: flex;\n  flex: 1;\n  align-items: center;\n  min-height: 31px;\n  padding: 5px 9px;\n  border: 1px solid var(--line);\n  border-bottom-width: 2px;\n  border-radius: 7px;\n  background: #faf9fd;\n  color: var(--text);\n  font: 600 12px/1.4 Consolas, \"Microsoft YaHei UI\", monospace;\n}\n.shortcut-row kbd.unset { color: var(--muted); font: inherit; }\n#chapterRulesInput {\n  display: block;\n  width: 100%;\n  min-height: 132px;\n  padding: 8px;\n  border: 1px solid var(--line);\n  border-radius: 7px;\n  background: #fff;\n  color: var(--text);\n  font: 12px/1.55 Consolas, \"Microsoft YaHei UI\", monospace;\n  resize: vertical;\n}\n#chapterRulesInput:focus { outline: 2px solid var(--accent-weak); border-color: var(--accent); }\n.rules-actions { justify-content: space-between; margin-top: 7px; }\n\n.row { display: flex; align-items: center; gap: 8px; }\n.row.head { justify-content: space-between; margin-bottom: 5px; }\n.row label, .label { font-weight: 600; }\n\n.tree-picker { position: relative; flex: 1; min-width: 0; }\n.tree-trigger {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  width: 100%;\n  height: 31px;\n  padding: 4px 8px;\n  border: 1px solid var(--line);\n  border-radius: 7px;\n  background: #fff;\n  color: var(--text);\n  font: inherit;\n  text-align: left;\n  cursor: pointer;\n}\n.tree-trigger-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.tree-caret { flex: none; color: var(--muted); font-size: 11px; transition: transform .12s ease; }\n.tree-trigger[aria-expanded=\"true\"] .tree-caret { transform: rotate(180deg); }\n.tree-menu {\n  position: absolute;\n  z-index: 10;\n  top: calc(100% + 4px);\n  left: 0;\n  right: 0;\n  max-height: 240px;\n  padding: 4px;\n  overflow-y: auto;\n  border: 1px solid var(--line);\n  border-radius: 8px;\n  background: #fff;\n  box-shadow: 0 8px 24px rgba(31, 28, 46, .14);\n}\n.tree-node {\n  display: flex;\n  align-items: center;\n  min-height: 30px;\n  border-radius: 5px;\n  cursor: pointer;\n}\n.tree-node:hover { background: #f5f3fb; }\n.tree-node:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }\n.tree-node[aria-selected=\"true\"] { background: var(--accent-weak); color: var(--accent); font-weight: 600; }\n.tree-twisty {\n  flex: none;\n  display: grid;\n  place-items: center;\n  width: 24px;\n  height: 28px;\n  padding: 0;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  color: var(--muted);\n  font: 10px/1 \"Segoe UI Symbol\", sans-serif;\n  cursor: pointer;\n}\n.tree-twisty:hover { background: #e9e5f4; color: var(--text); }\n.tree-twisty:focus-visible { outline: 2px solid var(--accent); }\n.tree-twisty.placeholder { pointer-events: none; visibility: hidden; }\n.tree-label { flex: 1; min-width: 0; padding: 4px 8px 4px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n\n.btn {\n  height: 31px;\n  padding: 0 12px;\n  border: 1px solid transparent;\n  border-radius: 7px;\n  font: inherit;\n  cursor: pointer;\n}\n.btn:disabled { cursor: not-allowed; opacity: .5; }\n.btn.primary { width: 100%; height: 36px; background: var(--accent); color: #fff; font-weight: 600; }\n.btn.ghost { border-color: var(--line); background: #fff; color: var(--text); }\n.btn.icon { flex: none; width: 32px; padding: 0; border-color: var(--line); background: #fff; font-size: 16px; }\n.btn.link { height: auto; padding: 0; background: none; color: var(--accent); font-size: 12px; }\n.btn.link:disabled { opacity: .4; }\n\n.page-title {\n  margin: 0 0 2px;\n  font-size: 14px;\n  font-weight: 600;\n  overflow-wrap: anywhere;\n  display: -webkit-box;\n  -webkit-line-clamp: 2;\n  -webkit-box-orient: vertical;\n  overflow: hidden;\n}\n.meta { margin: 0 0 6px; color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }\n.summary { margin: 0 0 4px; color: var(--accent); font-weight: 600; }\n\n.chapters {\n  max-height: 168px;\n  margin: 6px 0 0;\n  padding: 0 0 0 22px;\n  overflow-y: auto;\n  font-size: 12px;\n}\n.chapters li { padding: 3px 0; border-top: 1px dashed var(--line); }\n.chapters li:first-child { border-top: 0; }\n.chapters .ch-title { overflow-wrap: anywhere; }\n.chapters .ch-meta { float: right; margin-left: 8px; color: var(--muted); font-size: 11px; }\n.chapters li.skip .ch-title { color: var(--muted); text-decoration: line-through; }\n.chapters li.excluded .ch-title { color: var(--muted); text-decoration: line-through; }\n.chapters .ch-exclude {\n  margin-left: 6px;\n  padding: 0 5px;\n  border: 1px solid var(--line);\n  border-radius: 4px;\n  background: transparent;\n  color: var(--muted);\n  font: inherit;\n  font-size: 11px;\n  line-height: 17px;\n  cursor: pointer;\n}\n.chapters .ch-exclude:hover { border-color: var(--err); color: var(--err); }\n.chapters li.excluded .ch-exclude:hover { border-color: var(--accent); color: var(--accent); }\n.chapters .ch-exclude:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }\n\n.check { display: flex; align-items: flex-start; gap: 6px; margin-bottom: 9px; color: var(--muted); font-size: 12px; cursor: pointer; }\n.check input { margin-top: 3px; }\n.msg { margin: 6px 0 0; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }\n.msg.ok { color: var(--ok); }\n.msg.err { color: var(--err); }\n\n.results { margin: 7px 0 0; padding: 0; list-style: none; max-height: 110px; overflow-y: auto; font-size: 12px; }\n.results li { padding: 2px 0; overflow-wrap: anywhere; }\n.results li.bad { color: var(--err); }\n.results li.good::before { content: \"✓ \"; color: var(--ok); }\n.results li.bad::before { content: \"✗ \"; }\n\n:host { all: initial; }\n.wp-backdrop { position: fixed; inset: 0; z-index: 1; background: rgba(20, 17, 35, .28); pointer-events: auto; }\n.wp-backdrop[hidden], .wp-panel[hidden] { display: none; }\n.wp-panel {\n  position: fixed;\n  top: 12px;\n  right: 12px;\n  z-index: 2;\n  width: 420px;\n  max-width: calc(100vw - 24px);\n  max-height: calc(100vh - 24px);\n  max-height: calc(100dvh - 24px);\n  overflow-y: auto;\n  border: 1px solid rgba(31, 28, 46, .08);\n  border-radius: 14px;\n  background: var(--bg);\n  color: var(--text);\n  box-shadow: 0 18px 50px rgba(20, 17, 35, .28);\n  font: 13px/1.55 \"Segoe UI\", \"Microsoft YaHei UI\", \"PingFang SC\", sans-serif;\n  pointer-events: auto;\n  overscroll-behavior: contain;\n}\n.wp-panel:focus { outline: none; }\n.wp-launcher {\n  position: fixed;\n  right: 18px;\n  bottom: 18px;\n  z-index: 3;\n  display: grid;\n  place-items: center;\n  width: 42px;\n  height: 42px;\n  padding: 0;\n  border: 0;\n  border-radius: 50%;\n  background: #5b46d9;\n  color: #fff;\n  box-shadow: 0 6px 20px rgba(31, 28, 46, .28);\n  font: 700 18px/1 \"Segoe UI\", \"Microsoft YaHei UI\", sans-serif;\n  cursor: grab;\n  touch-action: none;\n  user-select: none;\n  -webkit-user-select: none;\n  pointer-events: auto;\n  transition: transform .12s ease, box-shadow .12s ease;\n}\n.wp-launcher:hover { transform: translateY(-2px); box-shadow: 0 9px 24px rgba(31, 28, 46, .34); }\n.wp-launcher:active { cursor: grabbing; }\n.wp-launcher:focus-visible { outline: 3px solid rgba(91, 70, 217, .38); outline-offset: 3px; }\n.wp-launcher[aria-expanded=\"true\"] { background: #4936bd; }\n.wp-launcher[hidden] { display: none; }\n.wp-launcher:disabled { opacity: .6; cursor: wait; transform: none; }\n.wp-launcher-mark { pointer-events: none; }\n.top-actions { display: flex; align-items: center; gap: 6px; min-width: 0; }\n.top-actions .conn { min-width: 0; }\n.close-btn { flex: none; color: var(--muted); font-size: 18px; line-height: 1; }\n.close-btn:hover { color: var(--text); background: #f5f3fb; }\n.shortcut-row { margin: 4px 0 6px; }\n@media (prefers-reduced-motion: reduce) {\n  .wp-launcher, .tree-caret { transition: none; }\n}\n";
  const PANEL_HTML = "<div id=\"backdrop\" class=\"wp-backdrop\" hidden></div>\n<button id=\"launcher\" class=\"wp-launcher\" type=\"button\" aria-label=\"打开妙笔网页剪藏\" aria-expanded=\"false\" aria-controls=\"panel\" title=\"妙笔网页剪藏（Alt+Shift+J）\">\n  <span class=\"wp-launcher-mark\" aria-hidden=\"true\">笔</span>\n</button>\n<div id=\"panel\" class=\"wp-panel\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"clipTitle\" hidden>\n  <header class=\"top\">\n    <div class=\"brand\">\n      <span class=\"logo\" aria-hidden=\"true\">笔</span>\n      <div>\n        <h1 id=\"clipTitle\">妙笔网页剪藏</h1>\n        <p class=\"sub\">网页正文 → WonderPen 分章</p>\n      </div>\n    </div>\n    <div class=\"top-actions\">\n      <div class=\"conn\"><span id=\"connDot\" class=\"dot\"></span><span id=\"connText\">未连接</span></div>\n      <button id=\"closeBtn\" class=\"btn icon close-btn\" type=\"button\" aria-label=\"关闭剪藏窗口\" title=\"关闭\">×</button>\n    </div>\n  </header>\n\n  <nav class=\"tabs\" role=\"tablist\" aria-label=\"剪藏设置\">\n    <button id=\"tabClip\" class=\"tab\" type=\"button\" role=\"tab\" aria-selected=\"true\" aria-controls=\"panelClip\">剪藏</button>\n    <button id=\"tabSettings\" class=\"tab\" type=\"button\" role=\"tab\" aria-selected=\"false\" aria-controls=\"panelSettings\" tabindex=\"-1\">设置</button>\n  </nav>\n\n  <div id=\"panelSettings\" role=\"tabpanel\" aria-labelledby=\"tabSettings\" hidden>\n  <details id=\"settings\" class=\"card settings\">\n    <summary>连接设置 <span class=\"hint\">WonderPen 需已运行并开启 API</span></summary>\n    <div class=\"field\">\n      <label for=\"tokenInput\">API 令牌</label>\n      <input id=\"tokenInput\" type=\"password\" placeholder=\"从 WonderPen 设置里的 API 页面复制\" autocomplete=\"off\" spellcheck=\"false\">\n    </div>\n    <div class=\"field port\">\n      <label for=\"portInput\">本地端口</label>\n      <input id=\"portInput\" type=\"number\" min=\"1\" max=\"65535\" step=\"1\" value=\"8022\">\n    </div>\n    <button id=\"saveBtn\" class=\"btn ghost\" type=\"button\">保存并连接</button>\n    <p id=\"settingsMsg\" class=\"msg\"></p>\n  </details>\n\n  <section class=\"card\" aria-labelledby=\"urlsTitle\">\n    <div class=\"row head\">\n      <label id=\"urlsTitle\" for=\"allowedUrlsInput\" class=\"label\">生效网址</label>\n    </div>\n    <textarea id=\"allowedUrlsInput\" rows=\"3\" maxlength=\"4000\" spellcheck=\"false\" placeholder=\"每行一个网址，例如：https://www.cool18.com/\"></textarea>\n    <div class=\"row rules-actions\">\n      <button id=\"saveUrlsBtn\" class=\"btn ghost\" type=\"button\">保存网址</button>\n      <span id=\"urlsState\" class=\"hint\"></span>\n    </div>\n    <p class=\"hint\">只有匹配的网页才会注入脚本并显示悬浮按钮。每行一个 http/https 网址；留空则全部网页都不注入。填写网站地址可匹配该站全部页面，填写具体路径可匹配该路径及其子路径，带 ? 查询参数的网址精确匹配。保存后立即生效；在未生效的网页可从 Tampermonkey 菜单重新打开设置。</p>\n    <p id=\"urlsMsg\" class=\"msg\" role=\"status\"></p>\n  </section>\n\n  <section class=\"card\" aria-labelledby=\"shortcutTitle\">\n    <div class=\"row head\">\n      <span id=\"shortcutTitle\" class=\"label\">唤起快捷键</span>\n      <button id=\"shortcutResetBtn\" class=\"btn link\" type=\"button\">恢复默认</button>\n    </div>\n    <div class=\"shortcut-row\">\n      <kbd id=\"shortcutKeys\">Alt+Shift+J</kbd>\n      <button id=\"shortcutBtn\" class=\"btn ghost\" type=\"button\">修改快捷键</button>\n    </div>\n    <p class=\"hint\">在要剪藏的网页上按这组快捷键即可打开窗口。点「修改快捷键」后直接按新的组合键（至少包含 Ctrl 或 Alt，不要用 Ctrl+Alt），按 Esc 取消。</p>\n    <p id=\"shortcutMsg\" class=\"msg\" role=\"status\"></p>\n  </section>\n\n  <section class=\"card\" aria-labelledby=\"launcherTitle\">\n    <div class=\"row head\">\n      <span id=\"launcherTitle\" class=\"label\">悬浮按钮</span>\n    </div>\n    <label class=\"check\">\n      <input id=\"showLauncher\" type=\"checkbox\" checked>\n      <span>在网页右下角显示悬浮按钮（可拖动位置）</span>\n    </label>\n    <p class=\"hint\">开启后点击右下角「笔」按钮即可打开剪藏窗口；关闭后仍可用快捷键或 Tampermonkey 菜单打开。按钮位置会自动记住。</p>\n  </section>\n\n  <section class=\"card\" aria-labelledby=\"memoryTitle\">\n    <div class=\"row head\">\n      <span id=\"memoryTitle\" class=\"label\">主文档名称</span>\n    </div>\n    <label class=\"check\">\n      <input id=\"rememberMainTitle\" type=\"checkbox\" checked>\n      <span>记住上一次使用的主文档名称</span>\n    </label>\n    <p class=\"hint\">开启后，下次打开剪藏会自动填入上一次上传成功的主文档名称；关闭后会清除已记住的名称。</p>\n  </section>\n\n  <section class=\"card\" aria-labelledby=\"rulesTitle\">\n    <div class=\"row head\">\n      <label id=\"rulesTitle\" for=\"chapterRulesInput\" class=\"label\">章节标题识别规则</label>\n      <button id=\"resetRulesBtn\" class=\"btn link\" type=\"button\">恢复内置默认</button>\n    </div>\n    <textarea id=\"chapterRulesInput\" rows=\"8\" maxlength=\"4000\" spellcheck=\"false\" placeholder=\"每行一条，例如：第1章、1、、（1）\"></textarea>\n    <div class=\"row rules-actions\">\n      <button id=\"saveRulesBtn\" class=\"btn ghost\" type=\"button\">保存并应用</button>\n      <span id=\"rulesState\" class=\"hint\"></span>\n    </div>\n    <p class=\"hint\">每行一条，也可用逗号、分号分隔。模板里的数字（如「第1章」「第一章」「一章」「1、」「（1）」）代表任意编号，也可写 * 或 {编号}；其余文字按原样匹配。留空保存则恢复内置规则。</p>\n    <p id=\"rulesMsg\" class=\"msg\" role=\"status\"></p>\n  </section>\n  </div>\n\n  <div id=\"panelClip\" role=\"tabpanel\" aria-labelledby=\"tabClip\">\n  <section class=\"card\">\n    <div class=\"row head\">\n      <span class=\"label\">上传到</span>\n      <span id=\"libText\" class=\"hint\"></span>\n    </div>\n    <div class=\"field\">\n      <label for=\"mainTitleInput\">主文档名称</label>\n      <input id=\"mainTitleInput\" type=\"text\" maxlength=\"1000\" placeholder=\"输入主文档名，例如：斗破苍穹\" autocomplete=\"off\" spellcheck=\"false\">\n    </div>\n    <div class=\"field\">\n      <span class=\"field-label\" id=\"parentLabel\">存放位置</span>\n      <div class=\"row\">\n        <div class=\"tree-picker\" id=\"parentPicker\">\n          <button id=\"parentTrigger\" class=\"tree-trigger\" type=\"button\" aria-haspopup=\"tree\" aria-expanded=\"false\" aria-controls=\"parentMenu\" aria-labelledby=\"parentLabel parentTriggerText\">\n            <span id=\"parentTriggerText\" class=\"tree-trigger-text\">根目录（不放进其他文档）</span>\n            <span class=\"tree-caret\" aria-hidden=\"true\">▾</span>\n          </button>\n          <div id=\"parentMenu\" class=\"tree-menu\" role=\"tree\" aria-label=\"主文档存放位置\" hidden></div>\n        </div>\n        <button id=\"refreshBtn\" class=\"btn icon\" type=\"button\" title=\"刷新文档目录\" aria-label=\"刷新文档目录\">↻</button>\n      </div>\n    </div>\n    <p class=\"hint\">输入的名称会作为主文档；识别到的章节按顺序放到这个主文档下面。存放位置决定主文档放在哪里。</p>\n  </section>\n\n  <section class=\"card\">\n    <div class=\"row head\">\n      <span class=\"label\">识别结果</span>\n      <button id=\"rescanBtn\" class=\"btn link\" type=\"button\">重新识别</button>\n    </div>\n    <p id=\"pageTitle\" class=\"page-title\">打开剪藏窗口后识别当前网页…</p>\n    <p id=\"pageMeta\" class=\"meta\"></p>\n    <p id=\"summary\" class=\"summary\"></p>\n    <ol id=\"chapterList\" class=\"chapters\" hidden></ol>\n  </section>\n\n  <section class=\"card actions\">\n    <label class=\"check\">\n      <input id=\"skipExisting\" type=\"checkbox\" checked>\n      <span>主文档下已有同名章节时跳过（避免重复上传）</span>\n    </label>\n    <button id=\"uploadBtn\" class=\"btn primary\" type=\"button\" disabled>上传到 WonderPen</button>\n    <p id=\"planHint\" class=\"msg\"></p>\n    <p id=\"statusMsg\" class=\"msg\" role=\"status\"></p>\n    <ul id=\"uploadResult\" class=\"results\" hidden></ul>\n  </section>\n  </div>\n</div>\n";

  const DEFAULT_SHORTCUT = Object.freeze({ code: "KeyJ", ctrl: false, alt: true, shift: true });
  const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock", "ScrollLock", "Fn", "OS"]);

  let uiRoot = null;
  let host = null;
  let els = null;
  let previousFocus = null;
  let shortcutRecording = false;

  const $ = (id) => uiRoot.getElementById(id);

  const state = {
    token: "", port: 8022, connected: false,
    activeTab: "clip", chapterRulesText: "", allowedUrlsText: "", urlAllowed: false,
    libKey: "", libTitle: "", tree: [], parentId: "", savedTarget: null,
    parentExpanded: new Set(), parentMenuOpen: false,
    skipExisting: true, extraction: null, plan: null,
    rememberMainTitle: true, lastMainTitle: "",
    excludedChapters: new Set(),
    scanning: false, scanError: "", uploading: false,
    shortcut: Object.assign({}, DEFAULT_SHORTCUT), showLauncher: true, launcherPos: null, panelOpen: false,
  };

  let rpcSeq = 0;
  let initSig = "";
  let connectSeq = 0;

  /* ---------- 本地存储与快捷键 ---------- */

  function isShortcutCode(code) {
    return /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2]))$/.test(String(code || ""));
  }

  function normalizeShortcut(value) {
    if (!value || typeof value !== "object" || !isShortcutCode(value.code)) return null;
    const ctrl = value.ctrl === true;
    const alt = value.alt === true;
    const shift = value.shift === true;
    if (!ctrl && !alt) return null;
    if (ctrl && alt) return null;
    return { code: String(value.code), ctrl, alt, shift };
  }

  function shortcutLabel(shortcut) {
    if (!shortcut) return "";
    const parts = [];
    if (shortcut.ctrl) parts.push("Ctrl");
    if (shortcut.alt) parts.push("Alt");
    if (shortcut.shift) parts.push("Shift");
    const code = String(shortcut.code || "");
    if (code.startsWith("Key")) parts.push(code.slice(3));
    else if (code.startsWith("Digit")) parts.push(code.slice(5));
    else parts.push(code);
    return parts.join("+");
  }

  function shortcutFromEvent(e) {
    if (e.metaKey) return { error: "暂不支持 Win/Command 键，请使用 Ctrl 或 Alt 组合。" };
    const code = String(e.code || "");
    if (!isShortcutCode(code)) return { error: "主键请使用字母、数字或 F1–F12。" };
    const ctrl = !!e.ctrlKey;
    const alt = !!e.altKey;
    if (!ctrl && !alt) return { error: "快捷键至少需要包含 Ctrl 或 Alt。" };
    if (ctrl && alt) return { error: "不要同时使用 Ctrl+Alt（可能与输入法和 AltGr 冲突）。" };
    return { shortcut: { code, ctrl, alt, shift: !!e.shiftKey } };
  }

  function shortcutMatches(e, shortcut) {
    return !!shortcut && !e.metaKey && e.code === shortcut.code &&
      !!e.ctrlKey === shortcut.ctrl && !!e.altKey === shortcut.alt && !!e.shiftKey === shortcut.shift;
  }

  function parseUrlRules(text) {
    const urls = [];
    const errors = [];
    const lines = String(text || "").split(/\r?\n/);
    lines.forEach((line, index) => {
      const raw = line.trim();
      if (!raw) return;
      let parsed;
      try { parsed = new URL(raw); } catch (_) {
        errors.push("第 " + (index + 1) + " 行不是有效的网址");
        return;
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        errors.push("第 " + (index + 1) + " 行仅支持 http/https 网址");
        return;
      }
      parsed.hash = "";
      const normalized = parsed.href;
      if (!urls.includes(normalized)) urls.push(normalized);
    });
    return { urls, errors, text: urls.join("\n") };
  }

  function urlMatchesRule(href, ruleHref) {
    let page, rule;
    try { page = new URL(href); rule = new URL(ruleHref); } catch (_) { return false; }
    if ((page.protocol !== "http:" && page.protocol !== "https:") ||
        (rule.protocol !== "http:" && rule.protocol !== "https:")) return false;
    page.hash = "";
    if (page.origin !== rule.origin) return false;
    if (rule.search) return page.href === rule.href;
    if (page.pathname === rule.pathname) return true;
    const prefix = rule.pathname.endsWith("/") ? rule.pathname : rule.pathname + "/";
    return page.pathname.startsWith(prefix);
  }

  function urlMatchesAny(href, rulesText) {
    return parseUrlRules(rulesText).urls.some((rule) => urlMatchesRule(href, rule));
  }

  function readSave() {
    const out = {
      token: "", port: 8022, target: null, skipExisting: true, chapterRules: "", allowedUrls: "",
      shortcut: Object.assign({}, DEFAULT_SHORTCUT), showLauncher: true, launcherPos: null,
      rememberMainTitle: true, lastMainTitle: "",
    };
    let raw = null;
    try { raw = GM_getValue(STORE_KEY, null); } catch (_) { raw = null; }
    if (!raw || typeof raw !== "object") return out;
    out.token = typeof raw.token === "string" ? raw.token : "";
    const p = Number(raw.port);
    out.port = Number.isInteger(p) && p >= 1 && p <= 65535 ? p : 8022;
    out.skipExisting = raw.skipExisting !== false;
    out.rememberMainTitle = raw.rememberMainTitle !== false;
    out.lastMainTitle = out.rememberMainTitle && typeof raw.lastMainTitle === "string" ? raw.lastMainTitle : "";
    const t = raw.target;
    if (t && typeof t === "object" && typeof t.libKey === "string" && typeof t.parentId === "string") {
      out.target = { libKey: t.libKey, parentId: t.parentId };
    }
    const rr = typeof raw.chapterRules === "string" ? raw.chapterRules : "";
    out.chapterRules = rr.trim() && !WonderPenCore.parseChapterRules(rr).errors.length ? rr : "";
    out.allowedUrls = parseUrlRules(typeof raw.allowedUrls === "string" ? raw.allowedUrls : "").text;
    out.shortcut = normalizeShortcut(raw.shortcut) || Object.assign({}, DEFAULT_SHORTCUT);
    out.showLauncher = raw.showLauncher !== false;
    const lp = raw.launcherPos;
    if (lp && typeof lp === "object" && Number.isFinite(lp.left) && Number.isFinite(lp.top)) {
      out.launcherPos = { left: Math.round(lp.left), top: Math.round(lp.top) };
    }
    return out;
  }

  function persist(overrides) {
    const data = Object.assign({
      token: state.token,
      port: state.port,
      target: state.savedTarget,
      skipExisting: state.skipExisting,
      chapterRules: state.chapterRulesText,
      allowedUrls: state.allowedUrlsText,
      shortcut: Object.assign({}, state.shortcut),
      showLauncher: state.showLauncher,
      launcherPos: state.launcherPos ? { left: Math.round(state.launcherPos.left), top: Math.round(state.launcherPos.top) } : null,
      rememberMainTitle: state.rememberMainTitle,
      lastMainTitle: state.lastMainTitle,
    }, overrides || {});
    GM_setValue(STORE_KEY, data);
  }

  function updateLauncherUI() {
    els.launcher.hidden = !state.urlAllowed || !state.showLauncher;
    const label = shortcutLabel(state.shortcut);
    els.launcher.setAttribute("aria-expanded", String(state.panelOpen));
    els.launcher.setAttribute("aria-label", state.panelOpen ? "关闭妙笔网页剪藏" : "打开妙笔网页剪藏（" + label + "）");
    els.launcher.title = state.panelOpen ? "关闭妙笔网页剪藏（Esc）" : "妙笔网页剪藏（" + label + "）";
  }

  let launcherDrag = null;
  let launcherJustDragged = false;
  let launcherClickTimer = 0;

  function clampLauncherPosition(left, top) {
    const rect = els.launcher.getBoundingClientRect();
    const width = rect.width || 42;
    const height = rect.height || 42;
    const maxLeft = Math.max(0, (window.innerWidth || document.documentElement.clientWidth || width) - width);
    const maxTop = Math.max(0, (window.innerHeight || document.documentElement.clientHeight || height) - height);
    return {
      left: Math.min(Math.max(0, Math.round(left)), maxLeft),
      top: Math.min(Math.max(0, Math.round(top)), maxTop),
    };
  }

  function setLauncherInlinePosition(pos) {
    els.launcher.style.left = pos.left + "px";
    els.launcher.style.top = pos.top + "px";
    els.launcher.style.right = "auto";
    els.launcher.style.bottom = "auto";
    els.launcher.style.transform = "none";
  }

  function applyLauncherPosition() {
    if (!state.launcherPos) return;
    state.launcherPos = clampLauncherPosition(state.launcherPos.left, state.launcherPos.top);
    setLauncherInlinePosition(state.launcherPos);
  }

  function onLauncherPointerMove(e) {
    if (!launcherDrag) return;
    const dx = e.clientX - launcherDrag.startX;
    const dy = e.clientY - launcherDrag.startY;
    if (!launcherDrag.moved && Math.abs(dx) <= 3 && Math.abs(dy) <= 3) return;
    launcherDrag.moved = true;
    setLauncherInlinePosition(clampLauncherPosition(launcherDrag.originLeft + dx, launcherDrag.originTop + dy));
  }

  function finishLauncherDrag() {
    if (!launcherDrag) return;
    const moved = launcherDrag.moved;
    launcherDrag = null;
    document.removeEventListener("pointermove", onLauncherPointerMove, true);
    document.removeEventListener("pointerup", finishLauncherDrag, true);
    document.removeEventListener("pointercancel", finishLauncherDrag, true);
    if (!moved) return;
    const left = parseFloat(els.launcher.style.left);
    const top = parseFloat(els.launcher.style.top);
    state.launcherPos = clampLauncherPosition(Number.isFinite(left) ? left : 0, Number.isFinite(top) ? top : 0);
    try { persist(); } catch (_) { /* 位置保存失败时仍保留本次拖动位置 */ }
    setLauncherInlinePosition(state.launcherPos);
    launcherJustDragged = true;
    clearTimeout(launcherClickTimer);
    launcherClickTimer = setTimeout(() => { launcherJustDragged = false; }, 0);
  }

  function onLauncherPointerDown(e) {
    if ((typeof e.button === "number" && e.button !== 0) || !state.showLauncher) return;
    const rect = els.launcher.getBoundingClientRect();
    launcherDrag = { startX: e.clientX, startY: e.clientY, originLeft: rect.left, originTop: rect.top, moved: false };
    document.addEventListener("pointermove", onLauncherPointerMove, true);
    document.addEventListener("pointerup", finishLauncherDrag, true);
    document.addEventListener("pointercancel", finishLauncherDrag, true);
  }

  function updateShortcutUI() {
    els.shortcutKeys.textContent = shortcutLabel(state.shortcut);
    els.shortcutKeys.classList.remove("unset");
    els.shortcutBtn.textContent = shortcutRecording ? "取消录制" : "修改快捷键";
    updateLauncherUI();
  }

  function startShortcutRecording() {
    shortcutRecording = true;
    els.shortcutKeys.textContent = "请按组合键…";
    els.shortcutKeys.classList.add("unset");
    els.shortcutBtn.textContent = "取消录制";
    setShortcutMsg("请直接按下新的组合键（至少包含 Ctrl 或 Alt，不要用 Ctrl+Alt）；按 Esc 取消。", "");
    els.shortcutBtn.focus({ preventScroll: true });
  }

  function stopShortcutRecording() {
    shortcutRecording = false;
    updateShortcutUI();
  }

  function cancelShortcutRecording(message) {
    if (!shortcutRecording) return;
    stopShortcutRecording();
    setShortcutMsg(message || "已取消修改快捷键。", "");
  }

  function resetShortcut() {
    if (shortcutRecording) stopShortcutRecording();
    const prev = state.shortcut;
    state.shortcut = Object.assign({}, DEFAULT_SHORTCUT);
    try {
      persist();
    } catch (err) {
      state.shortcut = prev;
      updateShortcutUI();
      setShortcutMsg("恢复默认快捷键失败：" + (err && err.message ? err.message : String(err)), "err");
      return;
    }
    updateShortcutUI();
    setShortcutMsg("已恢复默认快捷键：" + shortcutLabel(state.shortcut) + "。", "ok");
  }

  function handleRecordingKey(e) {
    if (!shortcutRecording) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "Escape") {
      cancelShortcutRecording("已取消修改快捷键。");
      return true;
    }
    if (MODIFIER_KEYS.has(e.key)) return true;
    const parsed = shortcutFromEvent(e);
    if (parsed.error) {
      setShortcutMsg(parsed.error, "err");
      return true;
    }
    const prev = state.shortcut;
    state.shortcut = parsed.shortcut;
    try {
      persist();
    } catch (err) {
      state.shortcut = prev;
      setShortcutMsg("保存快捷键失败：" + (err && err.message ? err.message : String(err)), "err");
      return true;
    }
    stopShortcutRecording();
    setShortcutMsg("已保存快捷键：" + shortcutLabel(state.shortcut) + "。", "ok");
    return true;
  }

  function onGlobalKeydownCapture(e) {
    if (handleRecordingKey(e)) return;
    if (!state.urlAllowed) return;
    if (shortcutMatches(e, state.shortcut)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!state.panelOpen) openPanel();
      return;
    }
    if (state.panelOpen && e.key === "Tab") trapPanelFocus(e);
  }

  function onGlobalKeydownBubble(e) {
    if (!state.panelOpen || e.defaultPrevented || e.isComposing || e.key !== "Escape") return;
    e.preventDefault();
    closePanel();
  }

  function panelFocusables() {
    return Array.from(els.panel.querySelectorAll(
      "button:not([disabled]), input:not([disabled]), textarea:not([disabled]), summary, [tabindex]"
    )).filter((el) => el.tabIndex >= 0 && !el.closest("[hidden]") && el.getClientRects().length > 0);
  }

  function trapPanelFocus(e) {
    const list = panelFocusables();
    if (!list.length) {
      e.preventDefault();
      els.panel.focus({ preventScroll: true });
      return;
    }
    const active = uiRoot.activeElement;
    const first = list[0];
    const last = list[list.length - 1];
    if (!active || !els.panel.contains(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /* ---------- 连接 WonderPen 本地 MCP 服务 ---------- */

  function parseRpcText(text) {
    const raw = String(text || "").trim();
    if (!raw) throw new Error("WonderPen 返回了空响应");
    if (raw[0] === "{") return JSON.parse(raw);
    let found = null;
    for (const line of raw.split(/\r?\n/)) {
      const m = /^data:\s*(.+)$/.exec(line.trim());
      if (!m) continue;
      try {
        const obj = JSON.parse(m[1]);
        if (obj && (Object.prototype.hasOwnProperty.call(obj, "result") || Object.prototype.hasOwnProperty.call(obj, "error"))) found = obj;
      } catch (_) { /* 不是结果行 */ }
    }
    if (found) return found;
    throw new Error("无法解析 WonderPen 的返回：" + raw.slice(0, 80));
  }

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      try {
        GM_xmlhttpRequest({
          method: "POST",
          url: "http://127.0.0.1:" + state.port + "/mcp",
          headers: {
            "content-type": "application/json",
            "accept": "application/json, text/event-stream",
            "authorization": "Bearer " + state.token,
          },
          data: JSON.stringify({ jsonrpc: "2.0", id: ++rpcSeq, method, params }),
          timeout: 30000,
          onload(res) {
            const status = Number(res && res.status || 0);
            const text = String(res && res.responseText || "");
            if (status === 401 || status === 403) {
              reject(new Error("API 令牌无效或没有权限（HTTP " + status + "）"));
              return;
            }
            if (status < 200 || status >= 300) {
              reject(new Error("WonderPen 返回 HTTP " + status + "：" + text.slice(0, 160)));
              return;
            }
            try {
              const msg = parseRpcText(text);
              if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
              else resolve(msg.result);
            } catch (err) {
              reject(err);
            }
          },
          onerror() {
            reject(new Error("无法连接 WonderPen（127.0.0.1:" + state.port + "），请确认软件正在运行且 API 已开启"));
          },
          ontimeout() {
            reject(new Error("连接 WonderPen 超时（127.0.0.1:" + state.port + "），请确认软件正在运行且 API 已开启"));
          },
          onabort() {
            reject(new Error("请求 WonderPen 已取消"));
          },
        });
      } catch (err) {
        reject(new Error("无法发送请求：" + (err && err.message ? err.message : String(err))));
      }
    });
  }

  async function mcpCall(name, args) {
    const result = await rpc("tools/call", { name, arguments: args || {} });
    if (!result) throw new Error("工具 " + name + " 没有返回结果");
    const text = (result.content || [])
      .filter((c) => c && c.type === "text" && typeof c.text === "string")
      .map((c) => c.text).join("\n");
    if (result.isError) throw new Error(text || "工具 " + name + " 调用失败");
    if (result.structuredContent != null) return result.structuredContent;
    try { return JSON.parse(text); } catch (_) { return text; }
  }

  async function ensureInit() {
    const sig = state.port + "|" + state.token;
    if (initSig === sig) return;
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "wonderpen-web-clipper-userscript", version: VERSION },
    });
    initSig = sig;
  }

  function findNode(nodes, id) {
    for (const n of nodes || []) {
      if (n.id === id) return n;
      const hit = findNode(n.children, id);
      if (hit) return hit;
    }
    return null;
  }

  function docListArgs() {
    return state.libKey ? { type: "doc", libKey: state.libKey } : { type: "doc" };
  }

  function extractDocItems(docs) {
    if (Array.isArray(docs)) return docs;
    if (docs && Array.isArray(docs.items)) return docs.items;
    return [];
  }

  function setConn(text, kind) {
    els.connText.textContent = text;
    els.connDot.className = "dot" + (kind ? " " + kind : "");
  }

  function setSettingsMsg(text, kind) {
    els.settingsMsg.textContent = text || "";
    els.settingsMsg.className = "msg" + (kind ? " " + kind : "");
  }

  function setRulesMsg(text, kind) {
    els.rulesMsg.textContent = text || "";
    els.rulesMsg.className = "msg" + (kind ? " " + kind : "");
  }

  function setShortcutMsg(text, kind) {
    els.shortcutMsg.textContent = text || "";
    els.shortcutMsg.className = "msg" + (kind ? " " + kind : "");
  }

  function setUrlsMsg(text, kind) {
    els.urlsMsg.textContent = text || "";
    els.urlsMsg.className = "msg" + (kind ? " " + kind : "");
  }

  function switchTab(name, focusTab) {
    if (name !== "settings" && !state.urlAllowed) name = "settings";
    const tab = name === "settings" ? "settings" : "clip";
    const clip = tab === "clip";
    state.activeTab = tab;
    els.tabClip.setAttribute("aria-selected", String(clip));
    els.tabSettings.setAttribute("aria-selected", String(!clip));
    els.tabClip.tabIndex = clip ? 0 : -1;
    els.tabSettings.tabIndex = clip ? -1 : 0;
    els.panelClip.hidden = !clip;
    els.panelSettings.hidden = clip;
    if (focusTab) (clip ? els.tabClip : els.tabSettings).focus();
  }

  async function connect() {
    const seq = ++connectSeq;
    if (!state.token) {
      state.connected = false; state.libKey = ""; state.libTitle = ""; state.tree = []; state.parentId = "";
      els.settings.open = true;
      switchTab("settings");
      setConn("未配置令牌", "warn");
      renderParentOptions(); updatePreview();
      if (state.panelOpen) els.tokenInput.focus({ preventScroll: true });
      return false;
    }
    setConn("连接中…", "");
    setSettingsMsg("");
    try {
      await ensureInit();
      const cur = await mcpCall("get_current_library", {});
      if (seq !== connectSeq) return false;
      const libKey = cur && cur.libKey ? String(cur.libKey) : "";
      let libs = [];
      try {
        const r = await mcpCall("list_libraries", {});
        if (Array.isArray(r)) libs = r;
      } catch (_) { /* 标题拿不到不影响上传 */ }
      const docs = await mcpCall("list_items", docListArgsFor(libKey));
      if (seq !== connectSeq) return false;
      const items = extractDocItems(docs);
      const lib = libs.find((l) => l && l.libKey === libKey);
      state.connected = true;
      state.libKey = libKey;
      state.libTitle = lib && lib.title ? String(lib.title) : "";
      state.tree = items;
      const saved = state.savedTarget;
      state.parentId = saved && saved.libKey === libKey && typeof saved.parentId === "string" &&
        (saved.parentId === "" || findNode(items, saved.parentId)) ? saved.parentId : "";
      setConn(state.libTitle ? "已连接 · 库「" + state.libTitle + "」" : "已连接", "ok");
      renderParentOptions();
      updatePreview();
      return true;
    } catch (err) {
      if (seq !== connectSeq) return false;
      state.connected = false; state.libKey = ""; state.libTitle = ""; state.tree = []; state.parentId = "";
      setConn("连接失败", "err");
      els.settings.open = true;
      switchTab("settings");
      setSettingsMsg(err && err.message ? err.message : String(err), "err");
      renderParentOptions();
      updatePreview();
      if (state.panelOpen) els.tokenInput.focus({ preventScroll: true });
      return false;
    }
  }

  function docListArgsFor(libKey) {
    return libKey ? { type: "doc", libKey } : { type: "doc" };
  }

  async function refreshTree() {
    state.tree = extractDocItems(await mcpCall("list_items", docListArgs()));
    if (state.parentId && !findNode(state.tree, state.parentId)) state.parentId = "";
    renderParentOptions();
  }

  function nodeLabel(node) {
    return String(node && (node.rendered_title || node.title) || "未命名文档");
  }

  function mainTitleValue() {
    return els.mainTitleInput.value.trim();
  }

  function destinationChildren(parentId) {
    if (!parentId) return state.tree || [];
    const parent = findNode(state.tree, parentId);
    return (parent && parent.children) || [];
  }

  function findMainDoc(title, parentId) {
    if (!title) return null;
    return destinationChildren(parentId).find((node) =>
      node && (String(node.title || "") === title || String(node.rendered_title || "") === title)
    ) || null;
  }

  /* ---------- 网页提取与分章预览 ---------- */

  function hostOf(url) {
    try {
      const u = new URL(url);
      return u.protocol === "file:" ? "本地文件" : u.host;
    } catch (_) { return ""; }
  }

  function totalChars(blocks) {
    return (blocks || []).reduce((n, b) => n + String(b.text || "").replace(/\s+/g, "").length, 0);
  }

  function scan() {
    clearStatus();
    state.extraction = null; state.plan = null; state.scanError = ""; state.scanning = true;
    state.excludedChapters.clear();
    updatePreview();
    try {
      const page = extractArticle(state.chapterRulesText || "");
      if (!page || !Array.isArray(page.blocks) || !page.blocks.length) {
        throw new Error("未识别到正文（页面可能需要先向下滚动加载，或受登录/脚本限制）");
      }
      state.extraction = page;
    } catch (err) {
      state.extraction = null;
      const raw = err && err.message ? err.message : String(err);
      state.scanError = /未识别到正文/.test(raw) ? raw : "无法读取当前页面：" + raw;
    }
    state.scanning = false;
    updatePreview();
  }

  function buildPlan() {
    const page = state.extraction;
    if (!page) return null;
    const raw = WonderPenCore.splitArticle(page.title, page.blocks, state.chapterRulesText || "");
    const split = WonderPenCore.splitArticle(page.title, page.blocks, state.chapterRulesText || "", state.excludedChapters);
    const mainTitle = mainTitleValue();
    const mainDoc = findMainDoc(mainTitle, state.parentId);
    const kids = mainDoc ? (mainDoc.children || []) : [];
    const names = new Set();
    for (const c of kids || []) {
      if (c.title) names.add(String(c.title));
      if (c.rendered_title) names.add(String(c.rendered_title));
    }
    const toUpload = [], skipped = [];
    for (const ch of split.chapters) {
      if (state.skipExisting && names.has(ch.title)) skipped.push(ch);
      else toUpload.push(ch);
    }
    return Object.assign({}, split, {
      rawChapters: raw.chapters, excludedChapters: new Set(state.excludedChapters),
      mainTitle, mainDoc, toUpload, skipped,
    });
  }

  function clearStatus() {
    els.statusMsg.textContent = "";
    els.statusMsg.className = "msg";
    els.uploadResult.replaceChildren();
    els.uploadResult.hidden = true;
  }

  function addResult(text, good) {
    const li = document.createElement("li");
    li.className = good ? "good" : "bad";
    li.textContent = text;
    els.uploadResult.appendChild(li);
    els.uploadResult.hidden = false;
  }

  function updatePreview() {
    els.skipExisting.checked = state.skipExisting;
    const page = state.extraction;
    const plan = page ? buildPlan() : null;
    state.plan = plan;

    els.closeBtn.disabled = state.uploading;
    els.closeBtn.title = state.uploading ? "上传进行中，完成后可关闭" : "关闭";
    els.launcher.disabled = state.uploading;

    els.libText.textContent = state.connected
      ? "当前库：" + (state.libTitle || "未命名")
      : (state.token ? "未连接" : "未配置令牌");

    els.pageMeta.textContent = "";
    els.chapterList.replaceChildren();
    els.chapterList.hidden = true;
    els.summary.className = "summary";

    if (state.scanning) {
      els.pageTitle.textContent = "正在读取当前网页…";
      els.summary.textContent = "正在识别网页正文…";
    } else if (!page) {
      els.pageTitle.textContent = "未能识别当前网页";
      els.summary.textContent = state.scanError || "请等正文加载后点「重新识别」。";
    } else {
      els.pageTitle.textContent = page.title || (plan && plan.title) || "未命名文章";
      els.pageMeta.textContent = [hostOf(page.url), "正文 " + totalChars(page.blocks) + " 字"].filter(Boolean).join(" · ");
      if (!plan || !plan.chapters.length) {
        els.summary.textContent = "未在正文中找到可上传的内容。";
      } else if (plan.hasChapters) {
        const excludedCount = plan.excludedChapters.size;
        els.summary.textContent = excludedCount
          ? "识别到 " + plan.chapters.length + " 个章节（已排除 " + excludedCount + " 个误识别标题）"
          : "识别到 " + plan.chapters.length + " 个章节（按章节标题分章）";
      } else {
        els.summary.textContent = "没有章节标题，将整篇作为一篇文档上传";
      }
      if (plan && plan.chapters.length && plan.rawChapters) {
        const skipped = new Set(plan.skipped.map((ch) => ch.index));
        const excluded = plan.excludedChapters;
        plan.rawChapters.slice(0, 80).forEach((ch, i) => {
          const li = document.createElement("li");
          const isExcluded = plan.hasChapters && excluded.has(i);
          const skip = !isExcluded && skipped.has(i);
          if (skip) li.className = "skip";
          else if (isExcluded) li.className = "excluded";
          let prevTitle = "";
          for (let j = i - 1; j >= 0; j--) {
            if (!excluded.has(j)) { prevTitle = plan.rawChapters[j].title; break; }
          }
          const meta = document.createElement("span");
          meta.className = "ch-meta";
          meta.textContent = (skip ? "跳过 · " : isExcluded ? "已并入上一章 · " : "") + ch.chars + " 字";
          const title = document.createElement("span");
          title.className = "ch-title";
          title.textContent = ch.title;
          li.appendChild(title);
          if (plan.hasChapters && i > 0) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "ch-exclude";
            btn.dataset.index = String(i);
            btn.textContent = isExcluded ? "恢复" : "排除";
            btn.title = isExcluded
              ? "恢复「" + ch.title + "」为独立章节"
              : "章节名识别错误，将「" + ch.title + "」并入上一章「" + prevTitle + "」";
            btn.setAttribute("aria-label", btn.title);
            li.appendChild(btn);
          }
          li.appendChild(meta);
          els.chapterList.appendChild(li);
        });
        if (plan.rawChapters.length > 80) {
          const more = document.createElement("li");
          more.textContent = "…另有 " + (plan.rawChapters.length - 80) + " 章未展开";
          els.chapterList.appendChild(more);
        }
        els.chapterList.hidden = false;
      }
    }

    const canUpload = state.connected && !!state.libKey && !state.uploading &&
      !!plan && !!plan.mainTitle && plan.toUpload.length > 0;
    els.uploadBtn.disabled = !canUpload;
    if (state.uploading) {
      els.uploadBtn.textContent = "正在上传…";
      els.planHint.textContent = "";
    } else {
      els.uploadBtn.textContent = "上传到 WonderPen";
      if (state.scanning || !page) {
        els.planHint.textContent = "";
      } else if (!state.token) {
        els.planHint.textContent = "请先在「设置 → 连接设置」里填写 API 令牌。";
      } else if (!state.connected) {
        els.planHint.textContent = "尚未连接 WonderPen，请检查连接设置。";
      } else if (!plan || !plan.chapters.length) {
        els.planHint.textContent = "没有可上传的正文。";
      } else if (!plan.mainTitle) {
        els.planHint.textContent = "请先填写主文档名称。";
      } else if (!plan.toUpload.length) {
        els.planHint.textContent = "主文档「" + plan.mainTitle + "」下这 " + plan.chapters.length +
          " 篇都已存在，已全部跳过（可取消勾选同名跳过后重试）。";
      } else {
        const sk = plan.skipped.length;
        const main = plan.mainDoc
          ? "将追加到主文档「" + plan.mainTitle + "」"
          : "将新建主文档「" + plan.mainTitle + "」";
        els.planHint.textContent = main + "，上传 " + plan.toUpload.length + " 篇" +
          (sk ? "，跳过同名 " + sk + " 篇。" : "。");
      }
    }
  }

  function onChapterListClick(e) {
    const btn = e.target.closest && e.target.closest(".ch-exclude");
    if (!btn) return;
    const index = Number(btn.dataset.index);
    if (!Number.isInteger(index) || index <= 0) return;
    if (state.excludedChapters.has(index)) state.excludedChapters.delete(index);
    else state.excludedChapters.add(index);
    clearStatus();
    updatePreview();
    const next = els.chapterList.querySelector(".ch-exclude[data-index=\"" + index + "\"]");
    if (next) next.focus();
  }

  /* ---------- 存放位置树形选择 ---------- */

  function treeRows() {
    return [...els.parentMenu.querySelectorAll(".tree-node")];
  }

  function focusTreeRow(row) {
    if (!row) return;
    for (const r of treeRows()) r.tabIndex = r === row ? 0 : -1;
    row.focus();
  }

  function focusTreeRowById(id) {
    const rows = treeRows();
    focusTreeRow(rows.find((r) => r.dataset.id === id && r.tabIndex === 0) || rows.find((r) => r.dataset.id === id) || rows[0]);
  }

  function renderTreeMenu() {
    const frag = document.createDocumentFragment();
    const rows = [];

    function addRow(node, depth, isRoot) {
      const id = isRoot ? "" : String(node.id);
      const label = isRoot ? "根目录（不放进其他文档）" : nodeLabel(node);
      const hasChildren = !isRoot && Array.isArray(node.children) && node.children.length > 0;
      const expanded = hasChildren && state.parentExpanded.has(id);
      const row = document.createElement("div");
      row.className = "tree-node";
      row.dataset.id = id;
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-level", String(depth + 1));
      row.setAttribute("aria-selected", state.parentId === id ? "true" : "false");
      row.setAttribute("aria-label", label);
      row.title = label;
      row.tabIndex = -1;
      row.style.paddingLeft = (Math.min(depth, 10) * 16) + "px";
      if (hasChildren) row.setAttribute("aria-expanded", String(expanded));

      if (hasChildren) {
        const twisty = document.createElement("button");
        twisty.type = "button";
        twisty.className = "tree-twisty";
        twisty.dataset.id = id;
        twisty.tabIndex = -1;
        twisty.setAttribute("aria-label", (expanded ? "收起" : "展开") + "「" + label + "」的子文档");
        twisty.title = twisty.getAttribute("aria-label");
        twisty.setAttribute("aria-expanded", String(expanded));
        twisty.textContent = expanded ? "▼" : "▶";
        row.appendChild(twisty);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "tree-twisty placeholder";
        spacer.setAttribute("aria-hidden", "true");
        spacer.textContent = "▶";
        row.appendChild(spacer);
      }

      const text = document.createElement("span");
      text.className = "tree-label";
      text.textContent = label;
      row.appendChild(text);
      rows.push(row);
      frag.appendChild(row);
      return row;
    }

    function addNodes(nodes, depth) {
      for (const n of nodes || []) {
        addRow(n, depth, false);
        if (state.parentExpanded.has(String(n.id))) addNodes(n.children, depth + 1);
      }
    }

    addRow(null, 0, true);
    addNodes(state.tree, 1);
    els.parentMenu.replaceChildren(frag);
    const active = rows.find((r) => r.getAttribute("aria-selected") === "true") || rows[0];
    if (active) active.tabIndex = 0;
  }

  function renderParentOptions() {
    if (state.parentId && !findNode(state.tree, state.parentId)) state.parentId = "";
    const selected = state.parentId ? findNode(state.tree, state.parentId) : null;
    const label = selected ? nodeLabel(selected) : "根目录（不放进其他文档）";
    els.parentTriggerText.textContent = label;
    els.parentTrigger.title = label;
    if (state.parentMenuOpen) renderTreeMenu();
  }

  function openParentMenu(focus) {
    state.parentMenuOpen = true;
    els.parentMenu.hidden = false;
    els.parentTrigger.setAttribute("aria-expanded", "true");
    renderTreeMenu();
    if (focus) {
      const selected = treeRows().find((r) => r.getAttribute("aria-selected") === "true") || treeRows()[0];
      focusTreeRow(selected);
    }
  }

  function closeParentMenu(restoreFocus) {
    if (!state.parentMenuOpen) return;
    state.parentMenuOpen = false;
    state.parentExpanded.clear();
    els.parentMenu.hidden = true;
    els.parentTrigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) els.parentTrigger.focus();
  }

  function toggleTreeNode(id, focus) {
    if (!id) return;
    if (state.parentExpanded.has(id)) state.parentExpanded.delete(id);
    else state.parentExpanded.add(id);
    renderTreeMenu();
    if (focus) focusTreeRowById(id);
  }

  function chooseParent(id) {
    state.parentId = id && findNode(state.tree, id) ? id : "";
    closeParentMenu(true);
    clearStatus();
    state.savedTarget = { libKey: state.libKey, parentId: state.parentId };
    try { persist(); } catch (_) { /* 保存失败不阻止本次上传 */ }
    renderParentOptions();
    updatePreview();
  }

  function onTreeMenuClick(e) {
    const twisty = e.target.closest(".tree-twisty");
    if (twisty && twisty.dataset.id) {
      e.stopPropagation();
      toggleTreeNode(twisty.dataset.id, true);
      return;
    }
    const row = e.target.closest(".tree-node");
    if (row) chooseParent(row.dataset.id || "");
  }

  function onTreeMenuKeydown(e) {
    const row = e.target.closest && e.target.closest(".tree-node");
    if (!row || !els.parentMenu.contains(row)) return;
    const rows = treeRows();
    const index = rows.indexOf(row);
    const id = row.dataset.id || "";
    const node = id ? findNode(state.tree, id) : null;
    const hasChildren = !!(node && Array.isArray(node.children) && node.children.length);
    const expanded = hasChildren && state.parentExpanded.has(id);
    const level = Number(row.getAttribute("aria-level")) || 1;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusTreeRow(rows[Math.min(index + 1, rows.length - 1)]);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusTreeRow(rows[Math.max(index - 1, 0)]);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusTreeRow(rows[0]);
    } else if (e.key === "End") {
      e.preventDefault();
      focusTreeRow(rows[rows.length - 1]);
    } else if (e.key === "ArrowRight") {
      if (!hasChildren) return;
      e.preventDefault();
      if (!expanded) toggleTreeNode(id, true);
      else {
        const child = rows[index + 1];
        if (child && Number(child.getAttribute("aria-level")) > level) focusTreeRow(child);
      }
    } else if (e.key === "ArrowLeft") {
      if (hasChildren && expanded) {
        e.preventDefault();
        toggleTreeNode(id, true);
      } else {
        for (let i = index - 1; i >= 0; i--) {
          if (Number(rows[i].getAttribute("aria-level")) < level) {
            e.preventDefault();
            focusTreeRow(rows[i]);
            break;
          }
        }
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      chooseParent(id);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeParentMenu(true);
    } else if (e.key === "Tab") {
      closeParentMenu(false);
    }
  }

  /* ---------- 上传 ---------- */

  async function upload() {
    if (state.uploading) return;
    const job = buildPlan();
    if (!job || !job.mainTitle || !job.toUpload.length || !state.connected) return;

    state.uploading = true;
    clearStatus();
    updatePreview();
    const destinationId = state.parentId;
    let mainDoc = job.mainDoc;
    let mainCreated = false;
    let done = 0;
    let fail = null;

    if (!mainDoc) {
      els.statusMsg.className = "msg";
      els.statusMsg.textContent = "正在创建主文档：" + job.mainTitle;
      try {
        const args = { type: "doc", title: job.mainTitle, content: "", format: "html" };
        if (state.libKey) args.libKey = state.libKey;
        if (destinationId) { args.relatedItemId = destinationId; args.where = "in"; }
        const created = await mcpCall("create_item", args);
        const id = created && (created.id || created.itemId || (created.item && created.item.id));
        if (!id) throw new Error("WonderPen 未返回新主文档的 id");
        mainDoc = { id: String(id), title: job.mainTitle };
        mainCreated = true;
      } catch (err) {
        fail = err;
        addResult("主文档「" + job.mainTitle + "」 — " + (err && err.message ? err.message : String(err)), false);
      }
    }

    for (let i = 0; mainDoc && !fail && i < job.toUpload.length; i++) {
      const ch = job.toUpload[i];
      els.uploadBtn.textContent = "正在上传 " + (i + 1) + "/" + job.toUpload.length + "…";
      els.statusMsg.className = "msg";
      els.statusMsg.textContent = "正在上传：" + ch.title;
      try {
        const args = { type: "doc", title: ch.title, content: ch.html || "<p></p>", format: "html" };
        if (state.libKey) args.libKey = state.libKey;
        args.relatedItemId = mainDoc.id;
        args.where = "in";
        await mcpCall("create_item", args);
        done++;
        addResult(ch.title, true);
      } catch (err) {
        fail = err;
        addResult(ch.title + " — " + (err && err.message ? err.message : String(err)), false);
        break;
      }
    }

    state.uploading = false;
    try { if (state.connected) await refreshTree(); } catch (_) { /* 下次刷新会重新拉取 */ }
    updatePreview();
    const skipNote = job.skipped.length ? "，跳过同名 " + job.skipped.length + " 篇" : "";
    if (fail) {
      const reason = fail && fail.message ? fail.message : String(fail);
      if (!mainDoc) {
        els.statusMsg.textContent = "上传中断：未能创建主文档「" + job.mainTitle + "」：" + reason;
      } else {
        const left = job.toUpload.length - done;
        const mainState = mainCreated ? "主文档「" + job.mainTitle + "」已新建" : "主文档「" + job.mainTitle + "」";
        els.statusMsg.textContent = "上传中断：" + mainState + "，成功 " + done + " 篇" + skipNote +
          "；剩余 " + left + " 篇未上传。" + reason;
      }
      els.statusMsg.className = "msg err";
    } else {
      const prefix = mainCreated
        ? "上传完成：已新建主文档「" + job.mainTitle + "」"
        : "上传完成：已追加到主文档「" + job.mainTitle + "」";
      els.statusMsg.textContent = prefix + "，成功上传 " + done + " 篇" + skipNote + "。";
      els.statusMsg.className = "msg ok";
      if (state.rememberMainTitle) {
        state.lastMainTitle = job.mainTitle;
        try { persist(); } catch (_) { /* 下次再试 */ }
      }
    }
  }

  /* ---------- 设置与事件 ---------- */

  async function onSave() {
    const token = els.tokenInput.value.trim();
    const port = Number(els.portInput.value);
    if (!token) {
      setSettingsMsg("请填写 API 令牌（在 WonderPen 设置的 API 页面复制）。", "err");
      els.tokenInput.focus();
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setSettingsMsg("端口需是 1–65535 之间的整数，默认 8022。", "err");
      els.portInput.focus();
      return;
    }
    const prevToken = state.token;
    const prevPort = state.port;
    state.token = token; state.port = port;
    try {
      persist();
    } catch (err) {
      state.token = prevToken; state.port = prevPort;
      setSettingsMsg("保存设置失败：" + (err && err.message ? err.message : String(err)), "err");
      return;
    }
    initSig = "";
    setSettingsMsg("正在保存并连接…");
    els.saveBtn.disabled = true;
    const ok = await connect();
    els.saveBtn.disabled = false;
    if (ok) {
      setSettingsMsg("已保存并连接成功。", "ok");
      els.settings.open = false;
      switchTab("clip");
      if (state.panelOpen) els.mainTitleInput.focus({ preventScroll: true });
    } else if (!els.settingsMsg.textContent) {
      setSettingsMsg("连接失败，请检查令牌、端口和 WonderPen 的 API 开关。", "err");
    }
  }

  function defaultRulesText() {
    return WonderPenCore.DEFAULT_CHAPTER_RULES.join("\n");
  }

  function saveChapterRules(reset) {
    if (reset) els.chapterRulesInput.value = defaultRulesText();
    const parsed = WonderPenCore.parseChapterRules(els.chapterRulesInput.value);
    if (parsed.errors.length) {
      setRulesMsg(parsed.errors.join("；"), "err");
      els.chapterRulesInput.focus();
      return false;
    }
    const stored = parsed.isDefault ? "" : parsed.rules.join("\n");
    const prev = state.chapterRulesText;
    state.chapterRulesText = stored;
    try {
      persist();
    } catch (err) {
      state.chapterRulesText = prev;
      setRulesMsg("保存规则失败：" + (err && err.message ? err.message : String(err)), "err");
      return false;
    }
    state.excludedChapters.clear();
    els.chapterRulesInput.value = stored || defaultRulesText();
    els.rulesState.textContent = stored ? "已保存自定义规则（" + parsed.rules.length + " 条）" : "当前使用内置默认规则";
    setRulesMsg(stored ? "已保存 " + parsed.rules.length + " 条规则，并应用到当前预览。" : "已恢复内置默认规则，并应用到当前预览。", "ok");
    clearStatus();
    updatePreview();
    return true;
  }

  function saveAllowedUrls() {
    const parsed = parseUrlRules(els.allowedUrlsInput.value);
    if (parsed.errors.length) {
      setUrlsMsg(parsed.errors.join("；"), "err");
      els.allowedUrlsInput.focus();
      return false;
    }
    const prevText = state.allowedUrlsText;
    const prevAllowed = state.urlAllowed;
    state.allowedUrlsText = parsed.text;
    state.urlAllowed = urlMatchesAny(location.href, state.allowedUrlsText);
    try {
      persist();
    } catch (err) {
      state.allowedUrlsText = prevText;
      state.urlAllowed = prevAllowed;
      setUrlsMsg("保存网址失败：" + (err && err.message ? err.message : String(err)), "err");
      return false;
    }
    els.allowedUrlsInput.value = state.allowedUrlsText;
    els.urlsState.textContent = state.allowedUrlsText ? "已保存 " + parsed.urls.length + " 个网址" : "未设置（全部网页不注入）";
    updateLauncherUI();
    if (!state.urlAllowed && state.activeTab === "clip") switchTab("settings", false);
    if (state.urlAllowed) {
      setUrlsMsg("已保存，当前页面已启用。", "ok");
    } else if (state.allowedUrlsText) {
      setUrlsMsg("已保存。当前页面不在生效网址内，请前往对应网址；可从 Tampermonkey 菜单重新打开设置。", "ok");
    } else {
      setUrlsMsg("已清空，已停止在所有网页注入；可从 Tampermonkey 菜单重新打开设置。", "ok");
    }
    return true;
  }

  function onTabKeydown(e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    switchTab(e.key === "Home" ? "clip" : e.key === "End" ? "settings" : state.activeTab === "clip" ? "settings" : "clip", true);
  }

  function bindEvents() {
    for (const tab of [els.tabClip, els.tabSettings]) {
      tab.addEventListener("click", () => switchTab(tab === els.tabSettings ? "settings" : "clip", false));
      tab.addEventListener("keydown", onTabKeydown);
    }
    els.closeBtn.addEventListener("click", () => closePanel());
    els.backdrop.addEventListener("click", () => closePanel());
    els.launcher.addEventListener("pointerdown", onLauncherPointerDown);
    els.launcher.addEventListener("click", () => {
      if (launcherJustDragged) { launcherJustDragged = false; return; }
      if (state.panelOpen) closePanel();
      else openPanel();
    });
    els.showLauncher.addEventListener("change", () => {
      state.showLauncher = els.showLauncher.checked;
      try { persist(); } catch (_) { /* 下次再试 */ }
      updateLauncherUI();
    });
    els.shortcutBtn.addEventListener("click", () => {
      if (shortcutRecording) cancelShortcutRecording("已取消修改快捷键。");
      else startShortcutRecording();
    });
    els.shortcutResetBtn.addEventListener("click", resetShortcut);
    els.allowedUrlsInput.addEventListener("input", () => {
      els.urlsState.textContent = "有未保存修改";
      setUrlsMsg("");
    });
    els.saveUrlsBtn.addEventListener("click", saveAllowedUrls);
    els.chapterRulesInput.addEventListener("input", () => {
      els.rulesState.textContent = "有未保存修改";
      setRulesMsg("");
    });
    els.saveRulesBtn.addEventListener("click", () => saveChapterRules(false));
    els.resetRulesBtn.addEventListener("click", () => saveChapterRules(true));
    els.saveBtn.addEventListener("click", onSave);
    els.tokenInput.addEventListener("keydown", (e) => { if (e.key === "Enter") onSave(); });
    els.portInput.addEventListener("keydown", (e) => { if (e.key === "Enter") onSave(); });
    els.refreshBtn.addEventListener("click", async () => {
      clearStatus();
      els.refreshBtn.disabled = true;
      await connect();
      els.refreshBtn.disabled = false;
    });
    els.mainTitleInput.addEventListener("input", () => {
      clearStatus();
      updatePreview();
    });
    els.parentTrigger.addEventListener("click", () => {
      if (state.parentMenuOpen) closeParentMenu(true);
      else openParentMenu(true);
    });
    els.parentTrigger.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!state.parentMenuOpen) openParentMenu(true);
      }
    });
    els.parentMenu.addEventListener("click", onTreeMenuClick);
    els.parentMenu.addEventListener("keydown", onTreeMenuKeydown);
    uiRoot.addEventListener("pointerdown", (e) => {
      if (state.parentMenuOpen && !els.parentPicker.contains(e.target)) closeParentMenu(false);
    });
    els.skipExisting.addEventListener("change", () => {
      state.skipExisting = els.skipExisting.checked;
      clearStatus();
      try { persist(); } catch (_) { /* 下次再试 */ }
      updatePreview();
    });
    els.rememberMainTitle.addEventListener("change", () => {
      state.rememberMainTitle = els.rememberMainTitle.checked;
      if (!state.rememberMainTitle) state.lastMainTitle = "";
      try { persist(); } catch (_) { /* 下次再试 */ }
    });
    els.rescanBtn.addEventListener("click", () => { scan(); });
    els.chapterList.addEventListener("click", onChapterListClick);
    els.uploadBtn.addEventListener("click", () => { upload(); });
  }

  function openPanel(settingsOnly) {
    if (state.panelOpen) {
      if (settingsOnly) switchTab("settings", false);
      return;
    }
    if (!state.urlAllowed && !settingsOnly) return;
    if (shortcutRecording) stopShortcutRecording();
    if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);
    const active = document.activeElement;
    previousFocus = active && active !== document.body && active !== host ? active : null;
    state.panelOpen = true;
    els.backdrop.hidden = false;
    els.panel.hidden = false;
    updateLauncherUI();
    if (!state.urlAllowed) switchTab("settings", false);
    scan();
    connect();
    if (state.token && state.activeTab !== "settings") els.mainTitleInput.focus({ preventScroll: true });
    else els.tokenInput.focus({ preventScroll: true });
  }

  function closePanel() {
    if (!state.panelOpen || state.uploading) return;
    if (shortcutRecording) stopShortcutRecording();
    closeParentMenu(false);
    state.panelOpen = false;
    els.panel.hidden = true;
    els.backdrop.hidden = true;
    updateLauncherUI();
    const target = previousFocus;
    previousFocus = null;
    if (target && target.isConnected && typeof target.focus === "function") {
      try { target.focus({ preventScroll: true }); } catch (_) { /* 页面原焦点已不可用 */ }
    }
  }

  function buildUI() {
    host = document.createElement("div");
    host.id = HOST_ID;
    const styles = {
      all: "initial", position: "fixed", inset: "0", width: "0", height: "0",
      margin: "0", padding: "0", border: "0", overflow: "visible",
      "z-index": "2147483647", "pointer-events": "none", background: "transparent",
    };
    for (const [name, value] of Object.entries(styles)) host.style.setProperty(name, value, "important");
    uiRoot = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;
    uiRoot.appendChild(style);
    const tpl = document.createElement("template");
    tpl.innerHTML = PANEL_HTML;
    uiRoot.appendChild(tpl.content.cloneNode(true));

    els = {
      backdrop: $("backdrop"), launcher: $("launcher"), panel: $("panel"),
      closeBtn: $("closeBtn"), tabClip: $("tabClip"), tabSettings: $("tabSettings"),
      panelClip: $("panelClip"), panelSettings: $("panelSettings"),
      connDot: $("connDot"), connText: $("connText"), settings: $("settings"),
      tokenInput: $("tokenInput"), portInput: $("portInput"), saveBtn: $("saveBtn"), settingsMsg: $("settingsMsg"),
      shortcutKeys: $("shortcutKeys"), shortcutBtn: $("shortcutBtn"), shortcutResetBtn: $("shortcutResetBtn"), shortcutMsg: $("shortcutMsg"),
      allowedUrlsInput: $("allowedUrlsInput"), saveUrlsBtn: $("saveUrlsBtn"), urlsState: $("urlsState"), urlsMsg: $("urlsMsg"),
      chapterRulesInput: $("chapterRulesInput"), resetRulesBtn: $("resetRulesBtn"), saveRulesBtn: $("saveRulesBtn"),
      rulesState: $("rulesState"), rulesMsg: $("rulesMsg"),
      mainTitleInput: $("mainTitleInput"), parentPicker: $("parentPicker"), parentTrigger: $("parentTrigger"),
      parentTriggerText: $("parentTriggerText"), parentMenu: $("parentMenu"), refreshBtn: $("refreshBtn"), libText: $("libText"),
      pageTitle: $("pageTitle"), pageMeta: $("pageMeta"), summary: $("summary"), chapterList: $("chapterList"),
      rescanBtn: $("rescanBtn"), skipExisting: $("skipExisting"), uploadBtn: $("uploadBtn"),
      planHint: $("planHint"), statusMsg: $("statusMsg"), uploadResult: $("uploadResult"),
      showLauncher: $("showLauncher"),
      rememberMainTitle: $("rememberMainTitle"),
    };
    document.documentElement.appendChild(host);
  }

  function loadSettingsIntoUI() {
    const saved = readSave();
    state.token = saved.token;
    state.port = saved.port;
    state.savedTarget = saved.target;
    state.skipExisting = saved.skipExisting;
    state.chapterRulesText = saved.chapterRules;
    state.allowedUrlsText = saved.allowedUrls;
    state.urlAllowed = urlMatchesAny(location.href, state.allowedUrlsText);
    state.shortcut = saved.shortcut;
    state.showLauncher = saved.showLauncher;
    state.launcherPos = saved.launcherPos;
    state.rememberMainTitle = saved.rememberMainTitle;
    state.lastMainTitle = saved.lastMainTitle;

    els.tokenInput.value = state.token;
    els.portInput.value = state.port;
    els.skipExisting.checked = state.skipExisting;
    els.showLauncher.checked = state.showLauncher;
    els.rememberMainTitle.checked = state.rememberMainTitle;
    if (state.rememberMainTitle && state.lastMainTitle) els.mainTitleInput.value = state.lastMainTitle;
    els.allowedUrlsInput.value = state.allowedUrlsText;
    const urlCount = parseUrlRules(state.allowedUrlsText).urls.length;
    els.urlsState.textContent = urlCount ? "已保存 " + urlCount + " 个网址" : "未设置（全部网页不注入）";
    els.chapterRulesInput.value = state.chapterRulesText || defaultRulesText();
    els.rulesState.textContent = state.chapterRulesText ? "已保存自定义规则" : "当前使用内置默认规则";
    renderParentOptions();
    updateShortcutUI();
    applyLauncherPosition();
  }

  function initApp(settingsOnly) {
    if (document.getElementById(HOST_ID)) return;
    buildUI();
    bindEvents();
    loadSettingsIntoUI();
    window.addEventListener("keydown", onGlobalKeydownCapture, true);
    window.addEventListener("keydown", onGlobalKeydownBubble, false);
    window.addEventListener("resize", () => { if (state.launcherPos) applyLauncherPosition(); });
    if (settingsOnly) {
      switchTab("settings", false);
      openPanel(true);
    }
  }

  function boot() {
    const saved = readSave();
    const allowed = urlMatchesAny(location.href, saved.allowedUrls);
    try {
      GM_registerMenuCommand("打开妙笔网页剪藏", () => {
        if (!host) {
          initApp(true);
          return;
        }
        if (state.urlAllowed) {
          openPanel();
        } else {
          switchTab("settings", false);
          openPanel(true);
        }
      });
    } catch (_) { /* 菜单注册失败不影响按钮和快捷键 */ }
    if (allowed) initApp(false);
  }

  if (document.documentElement) boot();
  else document.addEventListener("DOMContentLoaded", boot, { once: true });
})();
