// 真机浏览器验证：真实 Chrome + 构建出的 Tampermonkey 脚本 + 本机模拟 MCP（不接触用户的 WonderPen 数据）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright-core");

const SCRIPT_PATH = path.resolve(__dirname, "../wonderpen-web-clipper.user.js");
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => fs.existsSync(p));

const PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>测试书页 - 小站</title>
<style>body{font-family:Georgia,"Microsoft YaHei",serif;margin:0;background:#f4efe4;color:#2d2a24}.wrap{max-width:720px;margin:36px auto;background:#fffdf8;padding:36px 44px;box-shadow:0 8px 30px #0001}nav{padding:14px 24px;background:#2f3e35;color:#fff}nav a{color:#fff;margin-right:16px}h1{margin-top:0;font-size:28px}.lead{color:#766a5b}aside,footer{color:#8a7b6a;font-size:13px}</style></head>
<body><nav><a href="/">首页</a><a href="/top">排行榜</a></nav>
<div class="wrap"><h1>测试书页</h1><p class="lead">2026-12-21 · 连载中</p>
<article class="post"><div class="entry-content">
<h2>卷首语</h2><p>开场正文，<strong>加粗</strong>。</p>
<h2>第一回 启程</h2><p>第一回正文，这一章此前已经上传过。</p>
<h2>尾声</h2><p>收尾正文，<em>斜体</em>。</p>
</div></article><aside><p>侧栏噪声</p></aside></div><footer><p>版权噪声</p></footer>
</body></html>`;

function findNode(nodes, id) {
  for (const n of nodes || []) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

function startMock() {
  const state = {
    tree: [
      {
        id: "dir1", title: "目录一", children: [
          {
            id: "main-existing", title: "我的新书", children: [
              { id: "ch-existing", title: "第一回 启程", children: [] },
            ],
          },
        ],
      },
      { id: "other", title: "别的文档", children: [] },
    ],
    uploaded: [],
    rpc: [],
    seq: 0,
  };

  function tool(req) {
    const name = req.params.name;
    const args = req.params.arguments || {};
    if (name === "get_current_library") return { libKey: "lib-browser", title: "浏览器测试库" };
    if (name === "list_libraries") return [{ libKey: "lib-browser", title: "浏览器测试库" }];
    if (name === "list_items") return { items: JSON.parse(JSON.stringify(state.tree)) };
    if (name === "create_item") {
      const parent = findNode(state.tree, args.relatedItemId);
      if (!parent) throw new Error("找不到父文档 " + args.relatedItemId);
      const node = { id: "new-" + (++state.seq), title: args.title, children: [] };
      if (!Array.isArray(parent.children)) parent.children = [];
      parent.children.push(node);
      state.uploaded.push(JSON.parse(JSON.stringify(args)));
      return JSON.parse(JSON.stringify(node));
    }
    throw new Error("未预期的工具 " + name);
  }

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/read/1") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(PAGE);
      return;
    }
    if (req.method === "POST" && req.url === "/mcp") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        try {
          assert.equal(req.headers.authorization, "Bearer browser-token");
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          state.rpc.push(body);
          let result;
          if (body.method === "initialize") {
            result = { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "mock" } };
          } else if (body.method === "tools/call") {
            const data = tool(body);
            result = { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false };
          } else {
            throw new Error("未知方法 " + body.method);
          }
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
        } catch (err) {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          // 读到错误后返回 JSON-RPC error；认证断言失败则在测试结束时由状态断言兜底。
          res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: err.message } }));
        }
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, state, port: server.address().port }));
  });
}

test("真实 Chrome：Tampermonkey 用户脚本快捷键唤起、预览、树形展开选择、上传与刷新后持久化", { skip: !CHROME && "未找到本机 Chrome" }, async () => {
  const mock = await startMock();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    const seed = {
      token: "browser-token", port: mock.port, target: null, skipExisting: true,
      allowedUrls: `http://127.0.0.1:${mock.port}/`,
      chapterRules: "卷首语\n第一回\n尾声",
      shortcut: { code: "KeyJ", ctrl: false, alt: true, shift: true },
    };
    await page.addInitScript(({ seed }) => {
      const KEY = "wonderpen-web-clipper-userscript";
      if (!window.localStorage.getItem(KEY)) window.localStorage.setItem(KEY, JSON.stringify(seed));
      window.GM_getValue = (key, fallback) => {
        const raw = window.localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      };
      window.GM_setValue = (key, value) => window.localStorage.setItem(key, JSON.stringify(value));
      window.GM_registerMenuCommand = (name, callback) => { window.__gmMenu = { name, callback }; return 1; };
      window.GM_xmlhttpRequest = (options) => {
        const controller = new AbortController();
        fetch(options.url, { method: options.method, headers: options.headers, body: options.data, signal: controller.signal })
          .then(async (res) => {
            if (options.onload) options.onload({ status: res.status, responseText: await res.text() });
          })
          .catch((err) => {
            if (err.name === "AbortError") { if (options.onabort) options.onabort(); }
            else if (options.onerror) options.onerror({ error: err });
          });
        return { abort() { controller.abort(); } };
      };
    }, { seed });

    const pageUrl = `http://127.0.0.1:${mock.port}/read/1`;
    await page.goto(pageUrl, { waitUntil: "load" });
    const script = fs.readFileSync(SCRIPT_PATH, "utf8");
    await page.addScriptTag({ content: script });
    await page.locator("#wonderpen-web-clipper-userscript-host").waitFor({ state: "attached" });

    const q = (id) => page.locator("#wonderpen-web-clipper-userscript-host").locator("#" + id);
    assert.equal(await page.locator("#wonderpen-web-clipper-userscript-host").evaluate((h) => !!h.shadowRoot), true);
    assert.equal(await q("panel").isVisible(), false);
    assert.equal(await q("launcher").isVisible(), true);
    assert.equal(await q("shortcutKeys").innerText(), "Alt+Shift+J");
    assert.equal(await q("showLauncher").isChecked(), true);

    // 悬浮按钮可拖动到新位置，拖动结束不应误触打开主界面。
    const initialLauncherBox = await q("launcher").boundingBox();
    assert.ok(initialLauncherBox, "应取得悬浮按钮位置");
    const dragTarget = { x: initialLauncherBox.x - 140, y: initialLauncherBox.y - 100 };
    await page.mouse.move(initialLauncherBox.x + initialLauncherBox.width / 2, initialLauncherBox.y + initialLauncherBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(dragTarget.x + initialLauncherBox.width / 2, dragTarget.y + initialLauncherBox.height / 2, { steps: 6 });
    await page.mouse.up();
    const movedLauncherBox = await q("launcher").boundingBox();
    assert.ok(Math.abs(movedLauncherBox.x - dragTarget.x) <= 1, "悬浮按钮应跟随鼠标水平移动");
    assert.ok(Math.abs(movedLauncherBox.y - dragTarget.y) <= 1, "悬浮按钮应跟随鼠标垂直移动");
    assert.equal(await q("panel").isVisible(), false, "拖动悬浮按钮不应打开主界面");

    // 真实键盘事件唤起；脚本在 Shadow DOM 中渲染预览并通过 fetch 调本地 MCP。
    await page.keyboard.press("Alt+Shift+J");
    await q("panel").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const h = document.getElementById("wonderpen-web-clipper-userscript-host");
      const t = h && h.shadowRoot && h.shadowRoot.getElementById("connText");
      return t && /已连接/.test(t.textContent);
    });
    assert.equal(await q("pageTitle").innerText(), "测试书页 - 小站");
    // 正文里首个章节标题之前的页面标题 / 导语会归入「前言」。
    assert.equal(await q("summary").innerText(), "识别到 4 个章节（按章节标题分章）");
    assert.deepEqual(await q("chapterList").locator(".ch-title").allInnerTexts(), ["前言", "卷首语", "第一回 启程", "尾声"]);
    assert.equal(await q("chapterList").locator(".ch-exclude").count(), 3, "每个有上一章的章节都应显示排除按钮");
    const prefaceRow = q("chapterList").locator("li").filter({ hasText: "卷首语" });
    await prefaceRow.locator(".ch-exclude").click();
    assert.equal(await q("summary").innerText(), "识别到 3 个章节（已排除 1 个误识别标题）");
    assert.equal(await prefaceRow.getAttribute("class"), "excluded");
    assert.match(await prefaceRow.locator(".ch-meta").innerText(), /已并入上一章/);
    assert.equal(await prefaceRow.locator(".ch-exclude").innerText(), "恢复");
    await prefaceRow.locator(".ch-exclude").click();
    assert.equal(await q("summary").innerText(), "识别到 4 个章节（按章节标题分章）");
    assert.doesNotMatch((await prefaceRow.getAttribute("class")) || "", /excluded/);
    assert.equal(await prefaceRow.locator(".ch-exclude").innerText(), "排除");
    assert.match(await q("connText").innerText(), /浏览器测试库/);
    const panelLook = await q("panel").evaluate((el) => {
      const s = getComputedStyle(el);
      return { background: s.backgroundColor, color: s.color, position: s.position };
    });
    assert.equal(panelLook.background, "rgb(245, 244, 248)", "Shadow DOM 内应正确解析主题变量");
    assert.equal(panelLook.color, "rgb(31, 28, 46)");
    assert.equal(panelLook.position, "fixed");

    // 树形菜单：默认折叠；点三角展开、再收起，再展开选择「目录一」。
    await q("parentTrigger").click();
    await q("parentMenu").waitFor({ state: "visible" });
    assert.equal(await q("parentMenu").locator(".tree-node").count(), 3);
    const dirRow = q("parentMenu").locator('.tree-node[data-id="dir1"]');
    await dirRow.locator(".tree-twisty").click();
    assert.equal(await dirRow.getAttribute("aria-expanded"), "true");
    assert.equal(await q("parentMenu").locator(".tree-node").count(), 4);
    assert.match(await q("parentMenu").innerText(), /我的新书/);
    await dirRow.locator(".tree-twisty").click();
    assert.equal(await dirRow.getAttribute("aria-expanded"), "false");
    assert.equal(await q("parentMenu").locator(".tree-node").count(), 3);
    await dirRow.locator(".tree-twisty").click();
    await dirRow.locator(".tree-label").click();
    assert.equal(await q("parentMenu").isVisible(), false);
    assert.equal(await q("parentTriggerText").innerText(), "目录一");

    await q("mainTitleInput").fill("我的新书");
    await page.waitForFunction(() => {
      const h = document.getElementById("wonderpen-web-clipper-userscript-host");
      const btn = h && h.shadowRoot && h.shadowRoot.getElementById("uploadBtn");
      return btn && !btn.disabled;
    });
    assert.match(await q("planHint").innerText(), /将追加到主文档「我的新书」，上传 3 篇，跳过同名 1 篇/);
    assert.deepEqual(await q("chapterList").locator("li.skip .ch-title").allInnerTexts(), ["第一回 启程"]);

    // 保存一张真机截图，供检查面板实际排版（仅开发过程产物，不交付）。
    await page.screenshot({ path: path.resolve(__dirname, "../_build_userscript/chrome-panel.png"), fullPage: false });

    await q("uploadBtn").click();
    await page.waitForFunction(() => {
      const h = document.getElementById("wonderpen-web-clipper-userscript-host");
      const msg = h && h.shadowRoot && h.shadowRoot.getElementById("statusMsg");
      return msg && /上传完成/.test(msg.textContent);
    });
    assert.match(await q("statusMsg").innerText(), /已追加到主文档「我的新书」，成功上传 3 篇，跳过同名 1 篇/);
    assert.deepEqual(mock.state.uploaded.map((x) => x.title), ["前言", "卷首语", "尾声"]);
    assert.deepEqual(mock.state.uploaded.map((x) => x.relatedItemId), ["main-existing", "main-existing", "main-existing"]);
    assert.match(mock.state.uploaded[1].content, /<strong>加粗<\/strong>/);
    assert.match(mock.state.uploaded[2].content, /<em>斜体<\/em>/);

    // 修改快捷键为 Ctrl+Shift+U，刷新页面后确认 GM 存储持久化且新快捷键仍生效。
    await q("tabSettings").click();
    await q("settings").evaluate((el) => { el.open = true; });
    await q("shortcutBtn").click();
    await page.keyboard.press("Control+Shift+U");
    assert.equal(await q("shortcutKeys").innerText(), "Ctrl+Shift+U");
    await q("closeBtn").click();
    assert.equal(await q("panel").isVisible(), false);
    await page.reload({ waitUntil: "load" });
    await page.addScriptTag({ content: script });
    await page.locator("#wonderpen-web-clipper-userscript-host").waitFor({ state: "attached" });
    assert.equal(await q("shortcutKeys").innerText(), "Ctrl+Shift+U");
    assert.equal(await q("rememberMainTitle").isChecked(), true);
    assert.equal(await q("mainTitleInput").inputValue(), "我的新书", "刷新后应自动填入上一次上传的主文档名称");
    const restoredLauncherBox = await q("launcher").boundingBox();
    assert.ok(Math.abs(restoredLauncherBox.x - movedLauncherBox.x) <= 1, "刷新后应记住悬浮按钮水平位置");
    assert.ok(Math.abs(restoredLauncherBox.y - movedLauncherBox.y) <= 1, "刷新后应记住悬浮按钮垂直位置");
    await page.keyboard.press("Alt+Shift+J");
    assert.equal(await q("panel").isVisible(), false, "旧默认快捷键已失效");
    await page.keyboard.press("Control+Shift+U");
    await q("panel").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    assert.equal(await q("panel").isVisible(), false, "Esc 关闭面板");

    // Tampermonkey 菜单命令也能打开。
    await page.evaluate(() => window.__gmMenu.callback());
    await q("panel").waitFor({ state: "visible" });

    // 设置里可关闭悬浮按钮；刷新后保持隐藏，快捷键仍可打开；重新开启后按钮立即出现并可点击。
    await q("tabSettings").click();
    await q("showLauncher").uncheck();
    assert.equal(await q("launcher").isVisible(), false, "关闭开关后应隐藏悬浮按钮");
    await q("closeBtn").click();
    assert.equal(await q("panel").isVisible(), false);
    await page.reload({ waitUntil: "load" });
    await page.addScriptTag({ content: script });
    await page.locator("#wonderpen-web-clipper-userscript-host").waitFor({ state: "attached" });
    assert.equal(await q("showLauncher").isChecked(), false);
    assert.equal(await q("launcher").isVisible(), false, "刷新后应保持隐藏");
    await page.keyboard.press("Control+Shift+U");
    await q("panel").waitFor({ state: "visible" });
    assert.equal(await q("launcher").isVisible(), false, "隐藏悬浮按钮时快捷键仍可打开主界面");
    await q("tabSettings").click();
    await q("showLauncher").check();
    assert.equal(await q("launcher").isVisible(), true, "重新开启后应显示悬浮按钮");
    await page.keyboard.press("Escape");
    assert.equal(await q("panel").isVisible(), false);
    await q("launcher").click();
    await q("panel").waitFor({ state: "visible" });
    const finalLauncherBox = await q("launcher").boundingBox();
    assert.ok(Math.abs(finalLauncherBox.x - movedLauncherBox.x) <= 1);
    assert.ok(Math.abs(finalLauncherBox.y - movedLauncherBox.y) <= 1);

    // 关闭主文档名称记忆后，刷新不再自动填入；设置状态本身仍保留为关闭。
    await q("tabSettings").click();
    await q("rememberMainTitle").uncheck();
    await page.reload({ waitUntil: "load" });
    await page.addScriptTag({ content: script });
    await page.locator("#wonderpen-web-clipper-userscript-host").waitFor({ state: "attached" });
    assert.equal(await q("rememberMainTitle").isChecked(), false);
    assert.equal(await q("mainTitleInput").inputValue(), "", "关闭记忆后刷新不应自动填入主文档名称");

    assert.equal(pageErrors.length, 0, "页面运行时错误：" + pageErrors.join("\n"));
    await context.close();
  } finally {
    await browser.close();
    await new Promise((resolve) => mock.server.close(resolve));
  }
});
