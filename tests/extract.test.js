const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const core = require("../wonderpen-web-clipper/core.js");
const { extractArticle } = require("../wonderpen-web-clipper/extract.js");

function run(html, url = "https://blog.example.com/p/1") {
  const dom = new JSDOM(html, { url });
  global.document = dom.window.document;
  global.location = dom.window.location;
  return extractArticle();
}

test("博客页面：只取文章正文，剔除导航、分享、推荐、评论、侧栏和隐藏广告", () => {
  const html = `<!doctype html><html><head><title>星海旅人 - 小站的博客</title></head><body>
  <header class="site-header"><nav><a href="/">首页</a><a href="/about">关于</a></nav></header>
  <div id="page" class="site">
    <main id="main">
      <article class="post">
        <header class="entry-header"><h1 class="entry-title">星海旅人</h1><div class="entry-meta">2026-12-20</div></header>
        <div class="entry-content">
          <p>作者：张三</p>
          <h2>第一章 启程</h2>
          <p>第一段正文，<strong>加粗</strong>。</p>
          <p>第二段<br>换行第二句。</p>
          <script>window.x = "脚本不应出现";</script>
          <div class="share-buttons">分享到微信</div>
          <h2>第二章 风暴</h2>
          <p>风暴来了。</p>
          <p style="display:none">隐藏广告文字</p>
          <p hidden>属性隐藏文字</p>
        </div>
        <footer class="entry-footer">标签：科幻</footer>
      </article>
      <section class="related-posts"><h2>相关文章</h2><p>别的文章推荐内容</p></section>
      <div id="comments" class="comments-area"><p>这是一条读者评论，不应进入正文。</p></div>
    </main>
    <aside id="secondary" class="sidebar"><p>侧栏文字</p></aside>
  </div>
  <footer class="site-footer"><p>版权所有</p></footer>
  </body></html>`;
  const page = run(html);
  assert.equal(page.title, "星海旅人 - 小站的博客");
  assert.equal(page.url, "https://blog.example.com/p/1");
  const allText = page.blocks.map((b) => b.text).join("|");
  for (const bad of ["首页", "关于", "分享到微信", "相关文章", "读者评论", "侧栏文字", "版权所有", "隐藏广告", "属性隐藏", "脚本不应出现", "标签：科幻", "2026-12-20"]) {
    assert.ok(!allText.includes(bad), "不应包含：" + bad);
  }
  assert.ok(page.blocks.some((b) => b.text === "第二段" && b.html === "第二段"));
  assert.ok(page.blocks.some((b) => b.text === "换行第二句。"));
  assert.ok(page.blocks.some((b) => b.html.includes("<strong>加粗</strong>")));

  const result = core.splitArticle(page.title, page.blocks);
  assert.equal(result.hasChapters, true);
  assert.deepEqual(result.chapters.map((c) => c.title), ["前言", "第一章 启程", "第二章 风暴"]);
  assert.equal(result.chapters[0].html, "<p>作者：张三</p>");
  assert.match(result.chapters[1].html, /<p>第一段正文，<strong>加粗<\/strong>。<\/p>/);
  assert.match(result.chapters[1].html, /<p>第二段<\/p>\n<p>换行第二句。<\/p>/);
  assert.equal(result.chapters[2].html, "<p>风暴来了。</p>");
});

test("微信公众号式 section + br 正文：保留段落并从 br 处断行", () => {
  const html = `<!doctype html><html><head><title>公众号文章</title></head><body>
    <div id="js_content" style="visibility: visible;">
      <section><span>第一章 偶遇</span></section>
      <section>她走进咖啡馆。<br>他抬头看见了她。</section>
      <section><strong>第二章</strong> 重逢</section>
      <section>后来他们成了朋友。<br><br>故事结束。</section>
    </div>
    <div id="js_pc_qr_code">二维码区域</div>
  </body></html>`;
  const page = run(html, "https://mp.weixin.qq.com/s/abc");
  const texts = page.blocks.map((b) => b.text);
  assert.ok(texts.includes("她走进咖啡馆。"));
  assert.ok(texts.includes("他抬头看见了她。"));
  assert.ok(!texts.join("").includes("二维码区域"));
  const result = core.splitArticle(page.title, page.blocks);
  assert.deepEqual(result.chapters.map((c) => c.title), ["第一章 偶遇", "第二章 重逢"]);
  assert.match(result.chapters[0].html, /<p>她走进咖啡馆。<\/p>\n<p>他抬头看见了她。<\/p>/);
  assert.match(result.chapters[1].html, /<p>后来他们成了朋友。<\/p>/);
  assert.match(result.chapters[1].html, /<p>故事结束。<\/p>/);
});

test("没有段落标签、只用 div + br 排版的页面走纯文本兜底并保留章节", () => {
  const html = `<!doctype html><html><head><title>无标签小说</title></head><body>
    <div>第一章 开始<br>正文一<br><br>第二章 继续<br>正文二 &amp; 尾声</div>
  </body></html>`;
  const page = run(html, "https://example.com/novel");
  const result = core.splitArticle(page.title, page.blocks);
  assert.deepEqual(result.chapters.map((c) => c.title), ["第一章 开始", "第二章 继续"]);
  assert.equal(result.chapters[0].html, "<p>正文一</p>");
  assert.equal(result.chapters[1].html, "<p>正文二 &amp; 尾声</p>");
});

test("正文块里的脚本、事件属性和 javascript: 链接会被清理", () => {
  const html = `<!doctype html><html><head><title>净化测试</title></head><body>
    <article class="post-content">
      <p onclick="alert(1)" style="color:red" class="x">段落文字 <a href="javascript:alert(2)">坏链接</a> <a href="https://example.com/good">好链接</a></p>
    </article>
  </body></html>`;
  const page = run(html);
  const htmlOut = core.blocksToHtml(page.blocks);
  assert.ok(!/onclick|style=|class=|javascript:/i.test(htmlOut), htmlOut);
  assert.match(htmlOut, /<a href="https:\/\/example\.com\/good">好链接<\/a>/);
  assert.match(htmlOut, /段落文字/);
});

test("pre + 空 p 分段的老论坛正文完整保留，帖子导航和模板噪声不进正文", () => {
  const html = `<!doctype html><html><head><title>旧帖测试 - 老论坛</title></head><body>
    <div class="post-content">
      <div id="content-section" class="content-section">
        <pre>
  首发平台：示例<p></p>
  楔子·风起<p></p>
  风从山谷吹来，<b>灯火</b>摇晃。<p></p>
  第一章 启程<p></p>
  他推开门。<p></p>
  第二章 远行<p></p>
  天亮以后，他出发了。<p></p>
  <b><font><a href="/1">第一章 导航</a><a href="/2">第二章 导航</a></font></b>
  <p></p>
  <b>版主:某某版主于2026_12_04 8:23:36编辑</b>
        </pre>
        <div class="adv-6park">广告位</div>
      </div>
      <div class="ai-detection-feedback"><p>请标记本帖是否由AI生成？</p></div>
      <div class="vote-section"><p>喜欢这个帖子的话，请点击投票支持！</p></div>
      <div class="view_tools_box"><p class="author-ext">用户前期主贴 返回主贴</p><p class="warning-info">内容由网友发布，侵权请联系删除。</p></div>
    </div>
  </body></html>`;
  const page = run(html, "https://example.com/bbs/thread/1");
  assert.deepEqual(page.blocks.map((b) => b.text), [
    "首发平台：示例",
    "楔子·风起",
    "风从山谷吹来，灯火摇晃。",
    "第一章 启程",
    "他推开门。",
    "第二章 远行",
    "天亮以后，他出发了。",
  ]);
  const result = core.splitArticle(page.title, page.blocks);
  assert.deepEqual(result.chapters.map((c) => c.title), ["前言", "楔子·风起", "第一章 启程", "第二章 远行"]);
  assert.equal(result.chapters[1].chars, 12);
  assert.equal(result.chapters[2].html, "<p>他推开门。</p>");
});
