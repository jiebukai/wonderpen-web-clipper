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
    return String(s == null ? "" : s).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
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
      if (/[。！？!?；;，,]$/.test(t)) return false;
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

  function makeDoc(title, blocks) {
    return {
      title: normalize(title).slice(0, 1000) || "未命名章节",
      html: blocksToHtml(blocks),
      chars: countChars(blocks),
      blocks: blocks.length,
    };
  }

  function splitArticle(pageTitle, blocks, rules) {
    const title = normalize(pageTitle).slice(0, 1000) || "未命名文章";
    const isChapterTitle = makeChapterTester(rules);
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
      return { title, hasChapters: false, chapters: [makeDoc(title, body)] };
    }

    const chapters = [];
    const preface = clean.slice(start, marks[0]);
    if (preface.length) chapters.push(makeDoc("前言", preface));
    marks.forEach((idx, k) => {
      const end = k + 1 < marks.length ? marks[k + 1] : clean.length;
      chapters.push(makeDoc(clean[idx].text, clean.slice(idx + 1, end)));
    });
    return { title, hasChapters: true, chapters };
  }

  return {
    DEFAULT_CHAPTER_RULES, normalize, escapeHtml, parseChapterRules,
    isChapterTitle, blocksToHtml, splitArticle,
  };
});
