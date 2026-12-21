// 注意：extractArticle 会被 chrome.scripting.executeScript 序列化后注入页面，
// 所以它必须完全自包含（所有函数都写在函数体内部）。
function extractArticle() {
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

  const normalize = (s) => String(s == null ? "" : s).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const escapeHtml = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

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
    const isEdit = (t) => /^(?:版主|楼主|管理员)[:：].*\d{4}[-_年].*编辑$/.test(t) ||
      /^本帖最后由.{1,40}编辑$/.test(t);
    const addText = (raw) => {
      for (const line of String(raw || "").split(/\r?\n/)) {
        const text = normalize(line);
        if (text && !isEdit(text)) out.push({ tag: "p", text, html: escapeHtml(text) });
      }
    };
    const flush = () => { if (buf) addText(buf); buf = ""; };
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
      if (tag === "br") { flush(); return; }
      if (BLOCK_LINE_RE.test(tag)) {
        flush();
        addText(node.textContent);
        flush();
        return;
      }
      if (inlineNoise(node)) return;
      buf += node.textContent || "";
    }
    for (const child of pre.childNodes) walk(child);
    flush();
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
      // 段落里用 <br> 分行的，拆成独立行，章节标题才不会和正文粘在一起。
      if (tag !== "pre" && !/^h[1-6]$/.test(tag) && /<br\b/i.test(html)) {
        for (const seg of html.split(/<br\s*\/?>/i)) {
          const piece = seg.trim();
          if (!piece) continue;
          const tmp = el.ownerDocument.createElement("div");
          tmp.innerHTML = piece;
          const text = normalize(tmp.textContent);
          if (text) out.push({ tag, text, html: piece });
        }
      } else {
        const text = normalize(el.textContent);
        if (text) out.push({ tag, text, html });
      }
    }
    return out;
  }

  function fallbackLines(container) {
    const parts = [];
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
        if (block) parts.push("\n");
        for (const child of node.childNodes) walk(child);
        if (block) parts.push("\n");
      }
    })(container);
    return parts.join("")
      .replace(/\u00a0/g, " ")
      .split(/\n+/)
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .filter(Boolean)
      .map((line) => ({ tag: "p", text: line, html: escapeHtml(line) }));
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
