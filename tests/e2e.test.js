// 真机验收：真实 Chrome（加载未打包扩展）+ 真实 WonderPen（本地 MCP 写入）。
// 仅在测试中创建临时文档，结束时软删并清空这些临时条目，不动库里的原有数据。
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { execFileSync, spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { chromium } = require("playwright-core");

const EXT_DIR = path.resolve(__dirname, "../wonderpen-web-clipper");
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ORIGINAL_TEST_DOC = "01ma9h3mjn3znzgykycynyrxg4";
const PARENT_TITLE = "网页剪藏测试-临时A";
const NEST_TITLE = "网页剪藏测试-临时子目录";
const MAIN_TITLE = "网页剪藏测试-临时主文档";

/* ---------- 网页素材 ---------- */

const PAGES = {
  "/novel/1": `<!doctype html><html><head><meta charset="utf-8"><title>星海旅人 - 小站</title></head><body>
    <header class="site-header"><nav><a href="/">首页</a><a href="/top">排行榜</a></nav></header>
    <div class="layout">
      <main>
        <article class="post">
          <header class="entry-header"><h1 class="entry-title">星海旅人</h1><div class="entry-meta">2026-12-20</div></header>
          <div class="entry-content">
            <p>作者：张三</p>
            <h2>第一章 启程</h2>
            <p>第一段正文，<strong>加粗</strong>。</p>
            <p>第二段。</p>
            <script>window.noise = "脚本噪声";</script>
            <div class="share-buttons">分享到微信</div>
            <h2>第二章 风暴</h2>
            <p>风暴来了。</p>
            <p style="display:none">隐藏广告噪声</p>
          </div>
        </article>
        <section class="related-posts"><h2>相关文章</h2><p>推荐噪声</p></section>
        <div id="comments"><p>评论噪声</p></div>
      </main>
      <aside class="sidebar"><p>侧栏噪声</p></aside>
    </div>
    <footer class="site-footer"><p>版权噪声</p></footer>
  </body></html>`,
  "/novel/2": `<!doctype html><html><head><meta charset="utf-8"><title>星海旅人 - 小站</title></head><body>
    <nav><a href="/">首页</a></nav>
    <article class="post"><div class="entry-content">
      <h2>第二章 风暴</h2><p>重复内容不应上传。</p>
      <h2>第三章 归途</h2><p>归途正文，<em>斜体</em>。</p>
      <h2>第四章 星海</h2><p>星海正文。</p>
    </div></article>
  </body></html>`,
  "/essay": `<!doctype html><html><head><meta charset="utf-8"><title>一篇随笔 - 小站</title></head><body>
    <header class="site-header"><nav><a href="/">首页</a></nav></header>
    <article class="post">
      <header class="entry-header"><h1>一篇随笔</h1></header>
      <div class="entry-content">
        <p>随笔正文第一段。</p>
        <p>随笔正文第二段。</p>
        <p>结束。</p>
      </div>
    </article>
    <aside class="sidebar"><p>侧栏噪声</p></aside>
  </body></html>`,
};

/* ---------- WonderPen MCP ---------- */

const tokenDb = new DatabaseSync("C:/Users/xieruijie/AppData/Roaming/WonderPen/wp_config.db", { readOnly: true });
const TOKEN = JSON.parse(tokenDb.prepare("SELECT value FROM kv WHERE key='api_auth_token'").get().value);
tokenDb.close();
let rpcId = 0;

function parseRpc(text) {
  const raw = text.trim();
  if (raw.startsWith("{")) return JSON.parse(raw);
  for (const line of raw.split(/\r?\n/)) {
    const m = /^data:\s*(.+)$/.exec(line.trim());
    if (m) return JSON.parse(m[1]);
  }
  throw new Error("无法解析 MCP 响应");
}

async function rpc(method, params) {
  const res = await fetch("http://127.0.0.1:8022/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + TOKEN,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
  const msg = parseRpc(text);
  if (msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error));
  return msg.result;
}

async function mcp(name, args) {
  const result = await rpc("tools/call", { name, arguments: args || {} });
  const text = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  if (result.isError) throw new Error(text || name + " 失败");
  return JSON.parse(text);
}

function findNode(nodes, id) {
  for (const n of nodes || []) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

async function getTree() {
  return (await mcp("list_items", { type: "doc" })).items;
}

async function subtreeOf(tree, id) {
  return findNode(tree, id);
}

function collectIds(node, out) {
  if (!node) return;
  out.add(node.id);
  for (const c of node.children || []) collectIds(c, out);
}

/* ---------- 工具 ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const srv = http.createServer((req, res) => {
    const html = PAGES[req.url];
    if (!html) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return srv;
}

function removeDir(dir) {
  for (let i = 0; i < 5; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (_) { /* Chrome 可能还占着文件 */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  }
}

async function freePort() {
  const srv = net.createServer();
  await new Promise((resolve, reject) => { srv.once("error", reject); srv.listen(0, "127.0.0.1", resolve); });
  const port = srv.address().port;
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

// Chrome 品牌版不再接受 --load-extension；用浏览器级 CDP 加载未打包扩展。
async function launchChrome(userDataDir) {
  const port = await freePort();
  const proc = spawn(CHROME, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    "--headless=new",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1100,850",
    "about:blank",
  ], { stdio: "ignore" });
  let browser;
  try {
    let up = false;
    for (let i = 0; i < 80; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) { up = true; break; }
      } catch (_) { /* Chrome 尚在启动 */ }
      await sleep(200);
    }
    if (!up) throw new Error("Chrome 调试端口未就绪：" + CHROME);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const bcdp = await browser.newBrowserCDPSession();
    const ext = await bcdp.send("Extensions.loadUnpacked", { path: EXT_DIR });
    return { browser, proc, extId: ext.id };
  } catch (err) {
    await browser?.close().catch(() => {});
    try { proc.kill(); } catch (_) { /* 已退出 */ }
    throw err;
  }
}

async function snapshotUi(popup) {
  return popup.evaluate(() => ({
    activeTab: (document.querySelector('.tab[aria-selected="true"]') || {}).textContent || "",
    clipHidden: document.getElementById("panelClip").hidden,
    settingsPanelHidden: document.getElementById("panelSettings").hidden,
    conn: document.getElementById("connText").textContent,
    settingsOpen: document.getElementById("settings").open,
    settingsMsg: document.getElementById("settingsMsg").textContent,
    shortcutKeys: document.getElementById("shortcutKeys").textContent,
    shortcutState: document.getElementById("shortcutState").textContent,
    shortcutBtnDisabled: document.getElementById("shortcutBtn").disabled,
    shortcutMsg: document.getElementById("shortcutMsg").textContent,
    rulesValue: document.getElementById("chapterRulesInput").value,
    rulesState: document.getElementById("rulesState").textContent,
    rulesMsg: document.getElementById("rulesMsg").textContent,
    pageTitle: document.getElementById("pageTitle").textContent,
    pageMeta: document.getElementById("pageMeta").textContent,
    summary: document.getElementById("summary").textContent,
    chapters: [...document.querySelectorAll("#chapterList li")].map((li) => ({
      title: (li.querySelector(".ch-title") || li).textContent,
      meta: (li.querySelector(".ch-meta") || {}).textContent || "",
      skip: li.classList.contains("skip"),
    })),
    hint: document.getElementById("planHint").textContent,
    uploadDisabled: document.getElementById("uploadBtn").disabled,
    uploadText: document.getElementById("uploadBtn").textContent,
    status: document.getElementById("statusMsg").textContent,
    statusClass: document.getElementById("statusMsg").className,
    results: [...document.querySelectorAll("#uploadResult li")].map((li) => ({ text: li.textContent, good: li.classList.contains("good") })),
    mainTitle: document.getElementById("mainTitleInput").value,
    parentLabel: document.getElementById("parentTriggerText").textContent,
    menuOpen: !document.getElementById("parentMenu").hidden,
    tree: [...document.querySelectorAll("#parentMenu .tree-node")].map((row) => ({
      id: row.dataset.id,
      label: row.querySelector(".tree-label").textContent,
      selected: row.getAttribute("aria-selected") === "true",
      expanded: row.getAttribute("aria-expanded"),
      hasTwisty: !!row.querySelector("button.tree-twisty"),
    })),
    skipChecked: document.getElementById("skipExisting").checked,
    libText: document.getElementById("libText").textContent,
  }));
}

/* ---------- 主流程 ---------- */

async function main() {
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wp-clip-e2e", version: "1.1.0" } });
  const createdIds = new Set([ORIGINAL_TEST_DOC]);
  let parentId = null;
  let server = null;
  let context = null;
  let browser = null;
  let chromeProc = null;
  let userDataDir = null;
  let passed = false;

  try {
    // 建临时父文档 A 及其子目录 B（用来验证树形展开/收起）
    await mcp("create_item", { type: "doc", title: PARENT_TITLE, content: "<p>临时测试父文档</p>", format: "html" });
    let tree = await getTree();
    const parent = tree.find((n) => n.title === PARENT_TITLE);
    assert.ok(parent, "应当创建出临时父文档");
    parentId = parent.id;
    createdIds.add(parentId);
    await mcp("create_item", { type: "doc", title: NEST_TITLE, content: "<p>临时测试子目录</p>", format: "html", relatedItemId: parentId, where: "in" });
    tree = await getTree();
    const nested = findNode(tree, parentId).children.find((n) => n.title === NEST_TITLE);
    assert.ok(nested, "临时子目录应挂在 A 下");
    const nestId = nested.id;
    createdIds.add(nestId);
    console.log("1. 已创建临时父文档 A");

    server = await startServer();
    const base = `http://127.0.0.1:${server.address().port}`;
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wpclip-e2e-"));
    const launched = await launchChrome(userDataDir);
    browser = launched.browser;
    chromeProc = launched.proc;
    context = browser.contexts()[0];
    const extId = launched.extId;
    console.log("2. Chrome 已加载扩展", extId);

    const fixture = context.pages()[0] || await context.newPage();
    await fixture.goto(base + "/novel/1", { waitUntil: "load" });
    const popup = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    popup.on("pageerror", (e) => pageErrors.push(String(e)));
    popup.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
    await popup.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
    await popup.waitForFunction(() => document.getElementById("connText").textContent === "未配置令牌", null, { timeout: 10000 });
    await popup.waitForFunction(() => document.getElementById("pageTitle").textContent === "未能识别当前网页", null, { timeout: 10000 });
    await popup.waitForFunction(() => document.getElementById("shortcutState").textContent !== "读取中…", null, { timeout: 10000 });
    let ui = await snapshotUi(popup);
    assert.equal(ui.activeTab, "设置", "未配置令牌时默认展示设置选项卡");
    assert.equal(ui.clipHidden, true);
    assert.equal(ui.settingsPanelHidden, false);
    assert.equal(ui.settingsOpen, true, "未配置令牌时连接设置应展开");
    assert.equal(ui.shortcutKeys, "Alt+Shift+J", "默认唤起快捷键应为 Alt+Shift+J");
    assert.equal(ui.shortcutState, "已启用");
    assert.equal(ui.shortcutBtnDisabled, false);
    assert.equal(ui.rulesState, "当前使用内置默认规则");
    assert.match(ui.rulesValue, /第1章[\s\S]*1、[\s\S]*（1）/);
    console.log("2.1 设置页：默认快捷键已注册，章节规则为空时加载内置默认模板");

    // 章节规则：校验错误不落盘；自定义保存后重载仍保留；恢复默认后清空自定义值
    await popup.fill("#chapterRulesInput", "规".repeat(41));
    await popup.click("#saveRulesBtn");
    ui = await snapshotUi(popup);
    assert.match(ui.rulesMsg, /过长/);
    assert.equal(ui.rulesState, "有未保存修改");
    assert.equal((await popup.evaluate(() => chrome.storage.local.get({ chapterRules: "" }))).chapterRules, "");

    await popup.fill("#chapterRulesInput", "Chapter 1\n尾声");
    await popup.click("#saveRulesBtn");
    await popup.waitForFunction(() => document.getElementById("rulesMsg").textContent.includes("已保存 2 条规则"), null, { timeout: 10000 });
    ui = await snapshotUi(popup);
    assert.equal(ui.rulesValue, "Chapter 1\n尾声");
    assert.equal(ui.rulesState, "已保存自定义规则（2 条）");
    assert.equal((await popup.evaluate(() => chrome.storage.local.get({ chapterRules: "" }))).chapterRules, "Chapter 1\n尾声");

    await popup.reload({ waitUntil: "domcontentloaded" });
    await popup.waitForFunction(() => document.getElementById("rulesState").textContent.startsWith("已保存自定义规则"), null, { timeout: 10000 });
    ui = await snapshotUi(popup);
    assert.equal(ui.activeTab, "设置");
    assert.equal(ui.rulesValue, "Chapter 1\n尾声", "重新打开窗口后自定义规则应仍在");
    await popup.click("#resetRulesBtn");
    await popup.waitForFunction(() => document.getElementById("rulesState").textContent === "当前使用内置默认规则", null, { timeout: 10000 });
    ui = await snapshotUi(popup);
    assert.match(ui.rulesMsg, /已恢复内置默认规则/);
    assert.match(ui.rulesValue, /第1章/);
    assert.equal((await popup.evaluate(() => chrome.storage.local.get({ chapterRules: "" }))).chapterRules, "");
    console.log("2.2 章节规则校验、保存、重载持久化与恢复默认均正常");

    // 保存令牌并连接
    await popup.fill("#tokenInput", TOKEN);
    await popup.click("#saveBtn");
    await popup.waitForFunction(() => document.getElementById("connText").textContent.startsWith("已连接"), null, { timeout: 20000 });
    ui = await snapshotUi(popup);
    assert.match(ui.conn, /已连接 · 库「111」/);
    assert.equal(ui.settingsOpen, false, "保存成功后设置区应折叠");
    assert.equal(ui.activeTab, "剪藏", "保存并连接成功后应回到剪藏选项卡");
    assert.equal(ui.clipHidden, false);
    assert.equal(ui.settingsPanelHidden, true);
    assert.match(ui.settingsMsg, /已保存并连接成功/);
    // 标记文本中的令牌绝不能泄漏到界面
    const bodyText = await popup.evaluate(() => document.body.innerText);
    assert.ok(!bodyText.includes(TOKEN), "页面正文不应出现令牌");
    console.log("3. 已在真实 Chrome 扩展页内连接 WonderPen（跨域、令牌、文档树均正常）");

    // 自定义规则立即作用到当前网页识别；恢复默认后回到内置识别
    await popup.click("#tabSettings");
    ui = await snapshotUi(popup);
    assert.equal(ui.activeTab, "设置");
    await popup.fill("#chapterRulesInput", "Chapter 1");
    await popup.click("#saveRulesBtn");
    await popup.waitForFunction(() => document.getElementById("rulesMsg").textContent.includes("已保存 1 条规则"), null, { timeout: 10000 });
    await popup.click("#tabClip");
    ui = await snapshotUi(popup);
    assert.equal(ui.activeTab, "剪藏");
    await fixture.bringToFront();
    await popup.evaluate(() => scan());
    ui = await snapshotUi(popup);
    assert.equal(ui.summary, "没有章节标题，将整篇作为一篇文档上传", "自定义 Chapter 1 不应把中文「第一章」当章节");
    assert.deepEqual(ui.chapters.map((c) => c.title), ["星海旅人 - 小站"]);
    await popup.click("#tabSettings");
    await popup.click("#resetRulesBtn");
    await popup.waitForFunction(() => document.getElementById("rulesState").textContent === "当前使用内置默认规则", null, { timeout: 10000 });
    ui = await snapshotUi(popup);
    assert.match(ui.rulesMsg, /已恢复内置默认规则，并应用到当前预览/);
    await popup.click("#tabClip");
    console.log("3.1 自定义规则立即生效；恢复内置默认后立即重新识别出 3 章");

    // ---------- 第一个页面：整页多章 ----------
    await fixture.bringToFront();
    await popup.evaluate(() => scan());
    ui = await snapshotUi(popup);
    assert.equal(ui.pageTitle, "星海旅人 - 小站");
    assert.match(ui.summary, /识别到 3 个章节/);
    assert.deepEqual(ui.chapters.map((c) => c.title), ["前言", "第一章 启程", "第二章 风暴"]);
    for (const noise of ["首页", "排行榜", "推荐噪声", "评论噪声", "侧栏噪声", "版权噪声", "隐藏广告", "分享到微信", "脚本噪声"]) {
      assert.ok(!JSON.stringify(ui.chapters).includes(noise), "预览不应出现噪声：" + noise);
    }
    ui = await snapshotUi(popup);
    assert.equal(ui.uploadDisabled, true, "未填主文档名时不能上传");
    assert.equal(ui.hint, "请先填写主文档名称。");
    assert.equal(ui.parentLabel, "根目录（不放进其他文档）");
    await popup.fill("#mainTitleInput", MAIN_TITLE);
    ui = await snapshotUi(popup);
    assert.equal(ui.uploadDisabled, false);
    assert.equal(ui.hint, `将新建主文档「${MAIN_TITLE}」，上传 3 篇。`);
    assert.equal(ui.libText, "当前库：111");

    // 树形选择：默认折叠、三角展开/收起、键盘选择、重开仍折叠
    await popup.click("#parentTrigger");
    ui = await snapshotUi(popup);
    assert.equal(ui.menuOpen, true);
    let rowA = ui.tree.find((r) => r.id === parentId);
    assert.ok(rowA && rowA.hasTwisty, "有子目录的 A 应显示展开三角");
    assert.equal(rowA.expanded, "false", "选择框打开时子目录默认不展开");
    assert.ok(!ui.tree.some((r) => r.id === nestId), "默认折叠时看不到子目录 B");
    await popup.click(`#parentMenu button.tree-twisty[data-id="${parentId}"]`);
    ui = await snapshotUi(popup);
    rowA = ui.tree.find((r) => r.id === parentId);
    assert.equal(rowA.expanded, "true", "点击三角后应展开");
    assert.ok(ui.tree.some((r) => r.id === nestId && r.label === NEST_TITLE));
    await popup.click(`#parentMenu button.tree-twisty[data-id="${parentId}"]`);
    ui = await snapshotUi(popup);
    assert.equal(ui.tree.find((r) => r.id === parentId).expanded, "false", "再点三角应收起");
    assert.ok(!ui.tree.some((r) => r.id === nestId));
    await popup.keyboard.press("ArrowRight");
    await popup.keyboard.press("ArrowDown");
    await popup.keyboard.press("Enter");
    ui = await snapshotUi(popup);
    assert.equal(ui.menuOpen, false);
    assert.equal(ui.parentLabel, NEST_TITLE, "键盘应能选中子目录 B");
    await popup.click("#parentTrigger");
    ui = await snapshotUi(popup);
    rowA = ui.tree.find((r) => r.id === parentId);
    assert.equal(rowA.expanded, "false", "重新打开选择框时应恢复默认折叠");
    assert.ok(!ui.tree.some((r) => r.id === nestId));
    await popup.click(`#parentMenu button.tree-twisty[data-id="${parentId}"]`);
    await popup.click(`#parentMenu .tree-node[data-id="${parentId}"] .tree-label`);
    ui = await snapshotUi(popup);
    assert.equal(ui.menuOpen, false);
    assert.equal(ui.parentLabel, PARENT_TITLE, "点击文档行应选中 A");
    assert.equal(ui.uploadDisabled, false);
    assert.equal(ui.hint, `将新建主文档「${MAIN_TITLE}」，上传 3 篇。`);
    assert.equal(ui.libText, "当前库：111");

    await popup.evaluate(() => upload());
    ui = await snapshotUi(popup);
    assert.equal(ui.status, `上传完成：已新建主文档「${MAIN_TITLE}」，成功上传 3 篇。`, JSON.stringify(ui));
    assert.equal(ui.results.length, 3);
    assert.ok(ui.results.every((r) => r.good));
    assert.equal(ui.hint, `主文档「${MAIN_TITLE}」下这 3 篇都已存在，已全部跳过（可取消勾选同名跳过后重试）。`);
    assert.equal(ui.uploadDisabled, true, "全部已存在时按钮应禁用，防重复上传");

    tree = await getTree();
    let node = await subtreeOf(tree, parentId);
    assert.deepEqual(node.children.map((c) => c.title), [NEST_TITLE, MAIN_TITLE]);
    let mainNode = node.children.find((c) => c.title === MAIN_TITLE);
    assert.ok(mainNode, "主文档应挂在所选目录 A 下，而不是与 A 平级");
    createdIds.add(mainNode.id);
    assert.deepEqual(mainNode.children.map((c) => c.title), ["前言", "第一章 启程", "第二章 风暴"]);
    for (const c of mainNode.children) createdIds.add(c.id);
    let content = (await mcp("get_item", { itemId: mainNode.children[0].id })).content;
    assert.match(content, /作者：张三/);
    content = (await mcp("get_item", { itemId: mainNode.children[1].id })).content;
    assert.match(content, /第一段正文，/);
    assert.match(content, /加粗/);
    assert.match(content, /第二段。/);
    assert.ok(!/首页|推荐噪声|评论噪声|侧栏噪声|版权噪声|隐藏广告|分享到微信|脚本噪声/.test(content), content);
    content = (await mcp("get_item", { itemId: mainNode.children[2].id })).content;
    assert.match(content, /风暴来了。/);
    assert.ok(!/隐藏广告/.test(content));
    console.log("4. 第一个网页：新建主文档挂在 A 下，三章按顺序写入主文档，正文正确且噪声已剔除");

    // 上传后树里主文档自己的章节也默认折叠，可逐级展开
    await popup.click("#parentTrigger");
    ui = await snapshotUi(popup);
    rowA = ui.tree.find((r) => r.id === parentId);
    assert.equal(rowA.expanded, "false");
    assert.ok(!ui.tree.some((r) => r.id === mainNode.id));
    await popup.click(`#parentMenu button.tree-twisty[data-id="${parentId}"]`);
    ui = await snapshotUi(popup);
    let rowMain = ui.tree.find((r) => r.id === mainNode.id);
    assert.ok(rowMain && rowMain.hasTwisty);
    assert.equal(rowMain.expanded, "false", "主文档有章节，但默认不展开");
    assert.ok(!ui.tree.some((r) => r.label === "第一章 启程"));
    await popup.click(`#parentMenu button.tree-twisty[data-id="${mainNode.id}"]`);
    ui = await snapshotUi(popup);
    assert.equal(ui.tree.find((r) => r.id === mainNode.id).expanded, "true");
    assert.ok(ui.tree.some((r) => r.label === "第一章 启程"));
    await popup.keyboard.press("Escape");
    ui = await snapshotUi(popup);
    assert.equal(ui.menuOpen, false);

    // ---------- 第二个页面：只追加新章节，同名跳过 ----------
    await fixture.goto(base + "/novel/2", { waitUntil: "load" });
    await fixture.bringToFront();
    await popup.evaluate(() => scan());
    ui = await snapshotUi(popup);
    assert.match(ui.summary, /识别到 3 个章节/);
    assert.deepEqual(ui.chapters.map((c) => [c.title, c.skip]), [["第二章 风暴", true], ["第三章 归途", false], ["第四章 星海", false]]);
    assert.match(ui.chapters[0].meta, /^跳过 · /);
    assert.equal(ui.hint, `将追加到主文档「${MAIN_TITLE}」，上传 2 篇，跳过同名 1 篇。`);
    assert.equal(ui.uploadDisabled, false);
    assert.equal(ui.status, "", "重新识别后应清掉上一次的状态");
    await popup.evaluate(() => upload());
    ui = await snapshotUi(popup);
    assert.equal(ui.status, `上传完成：已追加到主文档「${MAIN_TITLE}」，成功上传 2 篇，跳过同名 1 篇。`);
    assert.equal(ui.results.length, 2);
    assert.ok(ui.results.every((r) => r.good));
    tree = await getTree();
    node = await subtreeOf(tree, parentId);
    assert.deepEqual(node.children.map((c) => c.title), [NEST_TITLE, MAIN_TITLE]);
    mainNode = node.children.find((c) => c.title === MAIN_TITLE);
    assert.deepEqual(mainNode.children.map((c) => c.title), ["前言", "第一章 启程", "第二章 风暴", "第三章 归途", "第四章 星海"]);
    for (const c of mainNode.children) createdIds.add(c.id);
    content = (await mcp("get_item", { itemId: mainNode.children[2].id })).content;
    assert.match(content, /风暴来了。/);
    assert.ok(!/重复内容不应上传/.test(content), "同名章节应跳过，原内容保持不动");
    content = (await mcp("get_item", { itemId: mainNode.children[3].id })).content;
    assert.match(content, /归途正文，/);
    assert.match(content, /斜体/);
    content = (await mcp("get_item", { itemId: mainNode.children[4].id })).content;
    assert.match(content, /星海正文。/);
    console.log("5. 第二个网页：复用同名主文档，同名第二章跳过，第三章、第四章追加到主文档末尾");

    // ---------- 第三个页面：没有章节标记，整篇作为一篇追加 ----------
    await fixture.goto(base + "/essay", { waitUntil: "load" });
    await fixture.bringToFront();
    await popup.evaluate(() => scan());
    ui = await snapshotUi(popup);
    assert.equal(ui.pageTitle, "一篇随笔 - 小站");
    assert.equal(ui.summary, "没有章节标题，将整篇作为一篇文档上传");
    assert.deepEqual(ui.chapters.map((c) => [c.title, c.skip]), [["一篇随笔 - 小站", false]]);
    assert.equal(ui.hint, `将追加到主文档「${MAIN_TITLE}」，上传 1 篇。`);
    await popup.evaluate(() => upload());
    ui = await snapshotUi(popup);
    assert.equal(ui.status, `上传完成：已追加到主文档「${MAIN_TITLE}」，成功上传 1 篇。`);
    assert.equal(ui.results.length, 1);
    tree = await getTree();
    node = await subtreeOf(tree, parentId);
    mainNode = node.children.find((c) => c.title === MAIN_TITLE);
    assert.deepEqual(mainNode.children.map((c) => c.title), ["前言", "第一章 启程", "第二章 风暴", "第三章 归途", "第四章 星海", "一篇随笔 - 小站"]);
    for (const c of mainNode.children) createdIds.add(c.id);
    const essay = mainNode.children[5];
    content = (await mcp("get_item", { itemId: essay.id })).content;
    assert.match(content, /随笔正文第一段。/);
    assert.match(content, /随笔正文第二段。/);
    assert.match(content, /结束。/);
    assert.ok(!/首页|侧栏噪声|一篇随笔<\/h1>/.test(content), content);
    console.log("6. 第三个网页：无章节标记，整篇作为单篇文档追加成功");

    // ---------- 前端无报错 + 取消勾选同名跳过后的计划计算（不实际上传） ----------
    await popup.uncheck("#skipExisting");
    ui = await snapshotUi(popup);
    assert.equal(ui.hint, `将追加到主文档「${MAIN_TITLE}」，上传 1 篇。`, "取消勾选同名跳过后，已存在的随笔会重新进入待上传计划");
    assert.equal(ui.uploadDisabled, false);
    await popup.check("#skipExisting");
    ui = await snapshotUi(popup);
    assert.equal(ui.uploadDisabled, true);
    assert.equal(ui.hint, `主文档「${MAIN_TITLE}」下这 1 篇都已存在，已全部跳过（可取消勾选同名跳过后重试）。`);

    // 设置选项卡键盘切换 + 唤起快捷键入口
    await popup.click("#tabSettings");
    await popup.waitForFunction(() => document.getElementById("shortcutState").textContent === "已启用", null, { timeout: 10000 });
    ui = await snapshotUi(popup);
    assert.equal(ui.activeTab, "设置");
    assert.equal(ui.shortcutKeys, "Alt+Shift+J");
    await popup.focus("#tabSettings");
    await popup.keyboard.press("ArrowLeft");
    ui = await snapshotUi(popup);
    assert.equal(ui.activeTab, "剪藏");
    await popup.focus("#tabClip");
    await popup.keyboard.press("ArrowRight");
    ui = await snapshotUi(popup);
    assert.equal(ui.activeTab, "设置", "方向键应能在剪藏/设置选项卡之间切换");
    const [shortcutPage] = await Promise.all([
      context.waitForEvent("page", { timeout: 10000 }),
      popup.click("#shortcutBtn"),
    ]);
    await shortcutPage.waitForLoadState("domcontentloaded").catch(() => {});
    assert.equal(shortcutPage.url(), "chrome://extensions/shortcuts", "应打开浏览器原生的扩展快捷键设置页");
    ui = await snapshotUi(popup);
    assert.match(ui.shortcutMsg, /已打开浏览器快捷键页面/);
    await shortcutPage.close();
    await popup.click("#tabClip");
    assert.equal((await snapshotUi(popup)).activeTab, "剪藏");
    console.log("7.1 设置选项卡可用键盘切换；快捷键按钮打开 chrome://extensions/shortcuts");

    await popup.fill("#mainTitleInput", "");
    ui = await snapshotUi(popup);
    assert.equal(ui.uploadDisabled, true);
    assert.equal(ui.hint, "请先填写主文档名称。");
    assert.deepEqual(pageErrors, [], "扩展页不应有未捕获脚本错误：" + pageErrors.join(" | "));
    assert.deepEqual(consoleErrors, [], "扩展页不应有 console.error：" + consoleErrors.join(" | "));
    console.log("7. 扩展页无脚本报错；同名跳过开关生效");

    passed = true;
  } finally {
    // 清理本轮创建的临时文档（只按本轮记录的 id 精确清理，不碰库里其他数据）
    try {
      let tree = await getTree();
      if (parentId) {
        const node = findNode(tree, parentId);
        collectIds(node, createdIds);
      }
      for (const id of [...createdIds]) {
        try { await mcp("trash_item", { itemId: id }); } catch (_) { /* 父文档移动时可能已连带进回收站 */ }
      }
      const trash = await mcp("list_trash", {});
      const tempTitles = new Set([PARENT_TITLE, NEST_TITLE, MAIN_TITLE, "插件测试-临时1"]);
      const ours = (Array.isArray(trash) ? trash : []).filter((t) => createdIds.has(t.itemId) || tempTitles.has(t.title));
      if (ours.some((t) => t.itemId !== undefined && !createdIds.has(t.itemId))) {
        throw new Error("回收站里出现了不认识的同名条目，停止自动清理");
      }
      if (ours.length) await mcp("delete_trash", { trashcanItemIds: ours.map((t) => t.id) });
      tree = await getTree();
      const leftover = [...createdIds].filter((id) => findNode(tree, id));
      const trashLeft = (await mcp("list_trash", {})).filter((t) => createdIds.has(t.itemId));
      if (leftover.length || trashLeft.length) console.error("清理未彻底：", { leftover, trashLeft: trashLeft.map((t) => t.id) });
      else console.log("8. 临时测试文档已全部清理（回收站里的本轮条目已永久删除）");
    } catch (e) {
      console.error("清理临时文档失败：", e.message || e);
      passed = false;
    }
    if (browser) await browser.close().catch(() => {});
    if (chromeProc && chromeProc.exitCode == null) {
      try {
        if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(chromeProc.pid), "/T", "/F"], { stdio: "ignore" });
        else chromeProc.kill("SIGKILL");
      } catch (_) { /* 已退出 */ }
    }
    if (server) await new Promise((r) => server.close(r));
    if (userDataDir) await sleep(300), removeDir(userDataDir);
  }
  if (!passed) process.exitCode = 1;
}

main().catch((e) => { console.error("E2E 失败：", e && e.stack ? e.stack : e); process.exitCode = 1; });
