const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../wonderpen-web-clipper/core.js");

test("有章节标记时按顺序切分，标题单独做文档名，前置内容归入前言", () => {
  const blocks = [
    { tag: "h1", text: "星海旅人" },
    { tag: "p", text: "作者：张三", html: "作者：张三" },
    { tag: "p", text: "简介段。", html: "简介段。" },
    { tag: "h2", text: "第一章 启程", html: "第一章 启程" },
    { tag: "p", text: "第一段。", html: "第一段。" },
    { tag: "p", text: "第二段。", html: "第二段。" },
    { tag: "h2", text: "第二章 风暴", html: "第二章 风暴" },
    { tag: "p", text: "第三段。", html: "第三段。" },
    { tag: "h2", text: "第10章 数字标题" },
    { tag: "p", text: "第十段。" },
    { tag: "h3", text: "尾声" },
    { tag: "p", text: "结束。" },
  ];
  const result = core.splitArticle("星海旅人 - 小站的博客", blocks);
  assert.equal(result.hasChapters, true);
  assert.deepEqual(
    result.chapters.map((c) => c.title),
    ["前言", "第一章 启程", "第二章 风暴", "第10章 数字标题", "尾声"]
  );
  assert.match(result.chapters[0].html, /作者：张三/);
  assert.doesNotMatch(result.chapters[0].html, /星海旅人/);
  assert.equal(result.chapters[1].html, "<p>第一段。</p>\n<p>第二段。</p>");
  assert.equal(result.chapters[1].chars, 8);
  assert.equal(result.chapters[2].html, "<p>第三段。</p>");
  assert.equal(result.chapters[3].title, "第10章 数字标题");
  assert.equal(result.chapters[4].html, "<p>结束。</p>");
});

test("没有章节标记时整篇作为一篇文档，并保留常见格式", () => {
  const blocks = [
    { tag: "h1", text: "一篇随笔" },
    { tag: "p", text: "正文开头。", html: "正文<em>开头</em>。" },
    { tag: "h2", text: "小标题" },
    { tag: "blockquote", text: "引用一句。" },
    { tag: "li", text: "列表甲" },
    { tag: "li", text: "列表乙" },
    { tag: "pre", text: "const a = 1 < 2;", html: "const a = 1 &lt; 2;" },
    { tag: "figcaption", text: "图注" },
  ];
  const result = core.splitArticle("一篇随笔 | 博客", blocks);
  assert.equal(result.hasChapters, false);
  assert.equal(result.chapters.length, 1);
  assert.equal(result.chapters[0].title, "一篇随笔 | 博客");
  const html = result.chapters[0].html;
  assert.ok(html.startsWith("<p>正文<em>开头</em>。</p>"));
  assert.match(html, /<h2>小标题<\/h2>/);
  assert.match(html, /<blockquote>引用一句。<\/blockquote>/);
  assert.match(html, /<ul><li>列表甲<\/li><\/ul>/);
  assert.match(html, /<ul><li>列表乙<\/li><\/ul>/);
  assert.match(html, /<pre>const a = 1 &lt; 2;<\/pre>/);
  assert.ok(html.endsWith("<p>图注</p>"));
  assert.doesNotMatch(html, /一篇随笔/);
});

test("章节标题判定覆盖中文/全角数字与卷首卷尾，不误伤叙述长句", () => {
  for (const t of ["第一章", "第 3 回 再会", "第１２章 全角数字", "第一百零三章 大战", "第十二节", "第一卷 风起",
    "序章", "楔子 起源", "引子", "尾声", "后记：写在后头", "番外 1", "番外篇：日常"]) {
    assert.equal(core.isChapterTitle(t), true, t);
  }
  for (const t of ["第一章就这样结束了，谁也没想到。", "他在第一章里写道", "第三次见面", "第一幕", "", "第一章 " + "长".repeat(70)]) {
    assert.equal(core.isChapterTitle(t), false, t);
  }
});

test("文本内容在缺少 html 时被转义，不会注入标签", () => {
  const result = core.splitArticle("", [{ tag: "p", text: '<script>alert("x")</script> & 结束' }]);
  assert.equal(result.title, "未命名文章");
  const html = result.chapters[0].html;
  assert.ok(!html.includes("<script>"));
  assert.equal(html, "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; 结束</p>");
});

test("空内容不生成章节", () => {
  assert.deepEqual(core.splitArticle("空页", []).chapters, []);
  assert.deepEqual(core.splitArticle("空页", [{ tag: "p", text: "   " }]).chapters, []);
  const onlyTitle = core.splitArticle("只有标题", [{ tag: "h1", text: "只有标题" }]);
  assert.deepEqual(onlyTitle.chapters, []);
});

test("正文里与网页标题无关的 h1 不会被丢弃", () => {
  const result = core.splitArticle("站点名", [
    { tag: "h1", text: "真正的文章标题" },
    { tag: "p", text: "正文。" },
  ]);
  assert.equal(result.hasChapters, false);
  assert.match(result.chapters[0].html, /<h1>真正的文章标题<\/h1>/);
});

test("内置规则覆盖数字、中文、顿号与括号编号", () => {
  for (const t of [
    "第1章 启程", "第 12 节 再会", "第一章 启程", "一章 启程", "1、启程", "一、启程",
    "（1）启程", "（一）启程", "(2) 归途", "1章 开端", "12、回合",
  ]) {
    assert.equal(core.isChapterTitle(t), true, t);
  }
  assert.deepEqual(core.parseChapterRules("").rules, [...core.DEFAULT_CHAPTER_RULES]);
  assert.equal(core.parseChapterRules("").isDefault, true);
});

test("自定义章节规则支持模板、字面匹配并校验输入", () => {
  const parsed = core.parseChapterRules("Chapter 1, §{编号}，*卷；终章");
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rules, ["Chapter 1", "§{编号}", "*卷", "终章"]);
  assert.equal(core.isChapterTitle("Chapter 12: Return", parsed.rules), true);
  assert.equal(core.isChapterTitle("§ 7 尾声", parsed.rules), true);
  assert.equal(core.isChapterTitle("3卷 开端", parsed.rules), true);
  assert.equal(core.isChapterTitle("终章：归途", parsed.rules), true);
  assert.equal(core.isChapterTitle("第一章 启程", parsed.rules), false);

  const long = core.parseChapterRules("规".repeat(41));
  assert.equal(long.errors.length, 1);
  const tooMany = core.parseChapterRules(Array.from({ length: 101 }, (_, i) => `第${i + 1}节`));
  assert.ok(tooMany.errors.some((e) => e.includes("最多")));
});

test("自定义规则直接参与分章，正则元字符按字面处理", () => {
  const result = core.splitArticle("星海旅人", [
    { tag: "h1", text: "误判标题" },
    { tag: "h2", text: "Chapter 12 起航", html: "Chapter 12 起航" },
    { tag: "p", text: "甲。" },
    { tag: "h2", text: "Chapter 13 风暴", html: "Chapter 13 风暴" },
    { tag: "p", text: "乙。" },
  ], "Chapter 1");
  assert.equal(result.hasChapters, true);
  assert.deepEqual(result.chapters.map((c) => c.title), ["前言", "Chapter 12 起航", "Chapter 13 风暴"]);
  assert.match(result.chapters[0].html, /<h1>误判标题<\/h1>/);

  const literal = core.parseChapterRules("结局（上）[终]");
  assert.deepEqual(literal.errors, []);
  assert.equal(core.isChapterTitle("结局（上）[终]：后来", literal.rules), true);
  assert.equal(core.isChapterTitle("结局上终", literal.rules), false);
});
