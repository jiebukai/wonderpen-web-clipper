// 用户脚本自动化测试：在 jsdom 中加载构建产物，模拟 Tampermonkey GM_* 与 WonderPen MCP。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const SCRIPT = fs.readFileSync(path.resolve(__dirname, "../wonderpen-web-clipper.user.js"), "utf8");

test("用户脚本：公开仓库安装、更新与反馈元数据", () => {
  const raw = "https://raw.githubusercontent.com/jiebukai/wonderpen-web-clipper/main/wonderpen-web-clipper.user.js";
  assert.match(SCRIPT, /\/\/ @version\s+1\.2\.5\r?\n/);
  assert.match(SCRIPT, /\/\/ @namespace\s+wonderpen-web-clipper\r?\n/);
  assert.ok(SCRIPT.includes("// @downloadURL  " + raw));
  assert.ok(SCRIPT.includes("// @updateURL    " + raw));
  assert.ok(SCRIPT.includes("// @supportURL   https://github.com/jiebukai/wonderpen-web-clipper/issues"));
  assert.ok(SCRIPT.includes("// @homepageURL  https://github.com/jiebukai/wonderpen-web-clipper"));
});

const PAGE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>测试书页 - 小站</title></head>
<body>
  <header class="site-header"><nav><a href="/">首页</a><a href="/top">排行榜</a></nav></header>
  <main>
    <article class="post">
      <header class="entry-header"><h1 class="entry-title">网页标题噪声</h1></header>
      <div class="entry-content">
        <h2>卷首语</h2>
        <p>开场正文，<strong>加粗</strong>。</p>
        <h2>第一回 启程</h2>
        <p>第一回正文。</p>
        <h2>尾声</h2>
        <p>收尾正文，<em>斜体</em>。</p>
      </div>
    </article>
    <aside class="sidebar"><p>侧栏噪声</p></aside>
  </main>
  <footer class="site-footer"><p>版权噪声</p></footer>
</body></html>`;

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function findNode(nodes, id) {
  for (const n of nodes || []) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

function bootUserscript(seed, options = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (err) => errors.push(err));
  const dom = new JSDOM(options.pageHtml || PAGE_HTML, {
    url: options.url || "https://example.test/read/1",
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
  });
  const { window } = dom;
  const document = window.document;

  const store = clone(seed);
  const rpcCalls = [];
  const created = [];
  let menuCommand = null;
  let seq = 0;
  const db = {
    libKey: "lib-test",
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
  };

  function respondTool(name, args) {
    if (name === "get_current_library") return { libKey: db.libKey, title: "测试库" };
    if (name === "list_libraries") return [{ libKey: db.libKey, title: "测试库" }];
    if (name === "list_items") return { items: clone(db.tree) };
    if (name === "create_item") {
      if (!args.relatedItemId) {
        const node = { id: "new-" + (++seq), title: args.title, children: [] };
        db.tree.push(node);
        created.push(clone(args));
        return clone(node);
      }
      const parent = findNode(db.tree, args.relatedItemId);
      if (!parent) throw new Error("找不到父文档 " + args.relatedItemId);
      const node = { id: "new-" + (++seq), title: args.title, children: [] };
      if (!Array.isArray(parent.children)) parent.children = [];
      parent.children.push(node);
      created.push(clone(args));
      return clone(node);
    }
    throw new Error("未预期的工具：" + name);
  }

  window.GM_getValue = (key, fallback) => {
    if (key === "wonderpen-web-clipper-userscript" && store.__exists) return clone(store.value);
    return fallback;
  };
  window.GM_setValue = (key, value) => {
    if (key !== "wonderpen-web-clipper-userscript") throw new Error("unexpected storage key");
    store.__exists = true;
    store.value = clone(value);
  };
  window.GM_registerMenuCommand = (name, callback) => {
    menuCommand = { name, callback };
    return 0;
  };
  window.GM_xmlhttpRequest = (options) => {
    const req = JSON.parse(options.data || "{}");
    rpcCalls.push({ method: req.method, name: req.params && req.params.name, args: req.params && req.params.arguments });
    setImmediate(() => {
      try {
        assert.equal(options.method, "POST");
        assert.equal(options.url, "http://127.0.0.1:8022/mcp");
        assert.equal(options.headers.authorization, "Bearer test-token");
        let result;
        if (req.method === "initialize") {
          result = { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } };
        } else if (req.method === "tools/call") {
          const data = respondTool(req.params.name, req.params.arguments || {});
          const text = JSON.stringify(data);
          result = { content: [{ type: "text", text }], structuredContent: data, isError: false };
        } else {
          throw new Error("未知 RPC 方法 " + req.method);
        }
        options.onload({ status: 200, responseText: JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) });
      } catch (err) {
        options.onload({
          status: 200,
          responseText: JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: err.message } }),
        });
      }
    });
    return { abort() {} };
  };

  window.eval(SCRIPT + "\n//# sourceURL=wonderpen-web-clipper.user.js");
  const host = document.getElementById("wonderpen-web-clipper-userscript-host");
  if (options.expectHost !== false) assert.ok(host, "脚本应挂载 Shadow DOM 宿主");
  const shadow = host ? host.shadowRoot : null;
  const q = (id) => {
    const current = document.getElementById("wonderpen-web-clipper-userscript-host");
    assert.ok(current && current.shadowRoot, "脚本尚未挂载 Shadow DOM 宿主");
    return current.shadowRoot.getElementById(id);
  };

  function keydown(target, code, key, mods = {}) {
    const event = new window.KeyboardEvent("keydown", {
      code, key,
      ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: !!mods.meta,
      bubbles: true, cancelable: true, composed: true,
    });
    (target || window).dispatchEvent(event);
    return event;
  }

  async function waitFor(check, message, timeout = 2500) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail("等待超时：" + message);
  }

  return { dom, window, document, host, shadow, q, store, db, rpcCalls, created, keydown, waitFor, errors, getMenu: () => menuCommand };
}

test("用户脚本：快捷键唤起、自定义分章、树形存放位置、跳过同名、上传、快捷键修改与重置", async () => {
  const app = bootUserscript({
    __exists: true,
    value: {
      token: "test-token", port: 8022, target: null, skipExisting: true, allowedUrls: "https://example.test/",
      chapterRules: "卷首语\n第一回\n尾声",
      shortcut: { code: "KeyJ", ctrl: false, alt: true, shift: true },
    },
  });
  const { window, document, host, shadow, q, store, created, rpcCalls, keydown, waitFor, errors, getMenu } = app;

  assert.ok(document.documentElement.contains(host));
  assert.ok(host.style.getPropertyValue("z-index"));
  assert.equal(q("panel").hidden, true);
  assert.equal(q("launcher").getAttribute("aria-expanded"), "false");
  assert.equal(q("launcher").hidden, false);
  assert.equal(q("showLauncher").checked, true);
  assert.equal(q("shortcutKeys").textContent, "Alt+Shift+J");
  assert.equal(q("mainTitleInput").getAttribute("placeholder"), "输入主文档名，例如：斗破苍穹");
  assert.equal(q("chapterRulesInput").value, "卷首语\n第一回\n尾声");
  assert.equal(q("rulesState").textContent, "已保存自定义规则");
  assert.match(q("launcher").getAttribute("aria-label"), /打开妙笔网页剪藏（Alt\+Shift\+J）/);
  assert.ok(getMenu(), "应注册 Tampermonkey 菜单命令");
  assert.equal(getMenu().name, "打开妙笔网页剪藏");

  // 用快捷键打开面板；脚本识别正文并异步连接本地 MCP。
  const openEvent = keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(openEvent.defaultPrevented, true);
  assert.equal(q("panel").hidden, false);
  assert.equal(q("backdrop").hidden, false);
  assert.equal(q("launcher").getAttribute("aria-expanded"), "true");
  assert.equal(q("pageTitle").textContent, "测试书页 - 小站");
  assert.match(q("pageMeta").textContent, /example\.test/);
  assert.match(q("summary").textContent, /3 个章节/);
  assert.equal(q("chapterList").hidden, false);
  const chapterTitles = Array.from(q("chapterList").querySelectorAll(".ch-title")).map((el) => el.textContent);
  assert.deepEqual(chapterTitles, ["卷首语", "第一回 启程", "尾声"], "三个标题都应由已保存的自定义规则识别");

  await waitFor(() => /已连接/.test(q("connText").textContent), "连接成功状态");
  assert.match(q("connText").textContent, /测试库/);
  assert.equal(q("libText").textContent, "当前库：测试库");
  assert.match(q("planHint").textContent, /请先填写主文档名称/);
  assert.equal(q("uploadBtn").disabled, true);
  assert.ok(rpcCalls.some((c) => c.method === "initialize"));
  assert.ok(rpcCalls.some((c) => c.name === "get_current_library"));
  assert.ok(rpcCalls.some((c) => c.name === "list_items"));
  assert.ok(!rpcCalls.some((c) => c.name === "create_item"), "未填写主文档名时不应上传");

  // 树形选择框：默认折叠，三角标展开/收起，选中「目录一」。
  q("parentTrigger").click();
  assert.equal(q("parentMenu").hidden, false);
  assert.equal(q("parentTrigger").getAttribute("aria-expanded"), "true");
  const rowTexts = () => Array.from(q("parentMenu").querySelectorAll(".tree-node")).map((r) => r.getAttribute("aria-label"));
  assert.deepEqual(rowTexts(), ["根目录（不放进其他文档）", "目录一", "别的文档"], "默认不展开子文件夹");
  let dirRow = Array.from(q("parentMenu").querySelectorAll(".tree-node")).find((r) => r.dataset.id === "dir1");
  assert.equal(dirRow.getAttribute("aria-expanded"), "false");
  let twisty = dirRow.querySelector(".tree-twisty");
  assert.equal(twisty.tagName, "BUTTON");
  assert.equal(twisty.textContent, "▶");
  assert.match(twisty.getAttribute("aria-label"), /展开「目录一」的子文档/);
  twisty.click();
  dirRow = Array.from(q("parentMenu").querySelectorAll(".tree-node")).find((r) => r.dataset.id === "dir1");
  assert.equal(dirRow.getAttribute("aria-expanded"), "true");
  assert.equal(dirRow.querySelector(".tree-twisty").textContent, "▼");
  assert.ok(rowTexts().includes("我的新书"), "展开后应显示子文档");
  dirRow.querySelector(".tree-twisty").click();
  assert.ok(!rowTexts().includes("我的新书"), "收起后应隐藏子文档");
  dirRow = Array.from(q("parentMenu").querySelectorAll(".tree-node")).find((r) => r.dataset.id === "dir1");
  dirRow.querySelector(".tree-twisty").click();
  dirRow = Array.from(q("parentMenu").querySelectorAll(".tree-node")).find((r) => r.dataset.id === "dir1");
  // 点击目录自身文字选中它，而不是点三角标。
  dirRow.querySelector(".tree-label").click();
  assert.equal(q("parentMenu").hidden, true);
  assert.equal(q("parentTriggerText").textContent, "目录一");
  assert.equal(store.value.target.libKey, "lib-test");
  assert.equal(store.value.target.parentId, "dir1");

  // 输入主文档名后，识别到目录一下已有「我的新书」，并跳过已存在的「第一回 启程」。
  const titleInput = q("mainTitleInput");
  titleInput.value = "我的新书";
  titleInput.dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
  assert.match(q("planHint").textContent, /将追加到主文档「我的新书」/);
  assert.match(q("planHint").textContent, /上传 2 篇/);
  assert.match(q("planHint").textContent, /跳过同名 1 篇/);
  assert.equal(q("uploadBtn").disabled, false);
  assert.equal(q("uploadBtn").textContent, "上传到 WonderPen");
  const skippedRows = Array.from(q("chapterList").querySelectorAll("li.skip .ch-title")).map((el) => el.textContent);
  assert.deepEqual(skippedRows, ["第一回 启程"]);

  // 上传：只新建两个缺失章节，不重复创建主文档，也不重建已存在章节。
  q("uploadBtn").click();
  assert.match(q("uploadBtn").textContent, /正在上传/);
  assert.equal(q("uploadBtn").disabled, true);
  assert.equal(q("closeBtn").disabled, true);
  assert.equal(q("launcher").disabled, true);
  await waitFor(() => /上传完成/.test(q("statusMsg").textContent) && !q("closeBtn").disabled, "上传完成");
  assert.match(q("statusMsg").textContent, /已追加到主文档「我的新书」/);
  assert.match(q("statusMsg").textContent, /成功上传 2 篇/);
  assert.match(q("statusMsg").textContent, /跳过同名 1 篇/);
  assert.equal(q("closeBtn").disabled, false);
  assert.equal(q("launcher").disabled, false);
  assert.match(q("uploadBtn").textContent, /上传到 WonderPen/);
  assert.equal(q("uploadBtn").disabled, true, "上传完成且列表已刷新后没有待上传章节");
  assert.match(q("planHint").textContent, /都已存在/);
  assert.deepEqual(created.map((c) => c.title), ["卷首语", "尾声"], "只应上传缺失的两篇");
  for (const args of created) {
    assert.equal(args.type, "doc");
    assert.equal(args.relatedItemId, "main-existing");
    assert.equal(args.where, "in");
    assert.equal(args.libKey, "lib-test");
    assert.equal(args.format, "html");
    assert.match(args.content, /正文/);
  }
  assert.match(created[0].content, /<strong>加粗<\/strong>/);
  assert.match(created[1].content, /<em>斜体<\/em>/);
  assert.doesNotMatch(created[0].content + created[1].content, /侧栏噪声|版权噪声|首页/);
  assert.deepEqual(
    Array.from(q("uploadResult").querySelectorAll("li")).map((li) => [li.className, li.textContent]),
    [["good", "卷首语"], ["good", "尾声"]]
  );

  // 修改快捷键：录制中 Esc 取消；非法组合给出提示；有效组合保存并立即生效。
  q("shortcutBtn").click();
  assert.equal(q("shortcutBtn").textContent, "取消录制");
  assert.match(q("shortcutKeys").textContent, /请按组合键/);
  keydown(window, "Escape", "Escape");
  assert.equal(q("shortcutBtn").textContent, "修改快捷键");
  assert.equal(q("shortcutKeys").textContent, "Alt+Shift+J");
  assert.match(q("shortcutMsg").textContent, /已取消修改快捷键/);
  assert.equal(q("panel").hidden, false, "录制中按 Esc 只取消录制，不关闭面板");

  q("shortcutBtn").click();
  keydown(window, "KeyK", "k", { ctrl: true, alt: true });
  assert.match(q("shortcutMsg").textContent, /不要同时使用 Ctrl\+Alt/);
  assert.equal(q("shortcutBtn").textContent, "取消录制");
  keydown(window, "KeyU", "u", { ctrl: true, shift: true });
  assert.equal(q("shortcutBtn").textContent, "修改快捷键");
  assert.equal(q("shortcutKeys").textContent, "Ctrl+Shift+U");
  assert.match(q("shortcutMsg").textContent, /已保存快捷键：Ctrl\+Shift\+U/);
  assert.deepEqual(store.value.shortcut, { code: "KeyU", ctrl: true, alt: false, shift: true });

  q("closeBtn").click();
  assert.equal(q("panel").hidden, true);
  assert.equal(q("launcher").getAttribute("aria-expanded"), "false");
  assert.match(q("launcher").getAttribute("aria-label"), /Ctrl\+Shift\+U/);
  // 旧默认组合已失效，新组合生效。
  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(q("panel").hidden, true, "旧快捷键不应再打开面板");
  const newOpen = keydown(window, "KeyU", "u", { ctrl: true, shift: true });
  assert.equal(newOpen.defaultPrevented, true);
  assert.equal(q("panel").hidden, false, "新快捷键应打开面板");
  await waitFor(() => /已连接/.test(q("connText").textContent), "重新打开后连接");

  // 恢复默认快捷键。
  q("shortcutResetBtn").click();
  assert.equal(q("shortcutKeys").textContent, "Alt+Shift+J");
  assert.deepEqual(store.value.shortcut, { code: "KeyJ", ctrl: false, alt: true, shift: true });
  assert.match(q("shortcutMsg").textContent, /已恢复默认快捷键：Alt\+Shift\+J/);

  // 面板打开时 Esc 关闭；Tampermonkey 菜单命令可打开。
  keydown(window, "Escape", "Escape");
  assert.equal(q("panel").hidden, true);
  getMenu().callback();
  assert.equal(q("panel").hidden, false);
  assert.match(q("pageTitle").textContent, /测试书页/);
  await waitFor(() => /已连接/.test(q("connText").textContent), "菜单打开后连接");
  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));

  window.close();
});

test("用户脚本：悬浮按钮开关可隐藏、恢复并记住位置，隐藏时仍可用快捷键打开", async () => {
  const app = bootUserscript({
    __exists: true,
    value: {
      token: "test-token", port: 8022, target: null, skipExisting: true, allowedUrls: "https://example.test/",
      shortcut: { code: "KeyJ", ctrl: false, alt: true, shift: true },
      showLauncher: false, launcherPos: { left: 120, top: 72 },
    },
  });
  const { window, q, store, keydown, waitFor, errors } = app;

  assert.equal(q("showLauncher").checked, false);
  assert.equal(q("launcher").hidden, true, "关闭开关后不显示悬浮按钮");
  assert.equal(q("launcher").style.left, "120px");
  assert.equal(q("launcher").style.top, "72px");

  // 隐藏悬浮按钮时，快捷键仍能打开主界面。
  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(q("panel").hidden, false);
  assert.equal(q("launcher").hidden, true);
  await waitFor(() => /已连接/.test(q("connText").textContent), "连接成功");

  q("tabSettings").click();
  assert.equal(q("panelSettings").hidden, false);
  q("showLauncher").checked = true;
  q("showLauncher").dispatchEvent(new window.Event("change", { bubbles: true, composed: true }));
  assert.equal(q("launcher").hidden, false, "开启开关后应立即显示悬浮按钮");
  assert.equal(store.value.showLauncher, true);
  assert.deepEqual(store.value.launcherPos, { left: 120, top: 72 });

  keydown(window, "Escape", "Escape");
  assert.equal(q("panel").hidden, true);
  q("launcher").click();
  assert.equal(q("panel").hidden, false, "点击悬浮按钮应打开主界面");
  await waitFor(() => /已连接/.test(q("connText").textContent), "点击悬浮按钮打开后连接");

  q("showLauncher").checked = false;
  q("showLauncher").dispatchEvent(new window.Event("change", { bubbles: true, composed: true }));
  assert.equal(q("launcher").hidden, true, "关闭开关后应立即隐藏悬浮按钮");
  assert.equal(store.value.showLauncher, false);
  assert.deepEqual(store.value.launcherPos, { left: 120, top: 72 });
  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));
  window.close();
});

test("用户脚本：无令牌时引导到设置页；修改规则实时生效并持久化；无效规则不保存", async () => {
  const app = bootUserscript({
    __exists: true,
    value: {
      token: "", port: 8022, target: null, skipExisting: true, chapterRules: "", allowedUrls: "https://example.test/",
      shortcut: { code: "KeyJ", ctrl: false, alt: true, shift: true },
    },
  });
  const { window, q, store, keydown, waitFor, errors } = app;

  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(q("panel").hidden, false);
  assert.equal(q("tabSettings").getAttribute("aria-selected"), "true");
  assert.equal(q("panelSettings").hidden, false);
  assert.equal(q("panelClip").hidden, true);
  assert.equal(q("settings").open, true);
  assert.equal(q("connText").textContent, "未配置令牌");
  assert.match(q("planHint").textContent, /请先在「设置 → 连接设置」里填写 API 令牌/);
  assert.equal(q("uploadBtn").disabled, true);

  q("tabClip").click();
  assert.equal(q("tabClip").getAttribute("aria-selected"), "true");
  assert.equal(q("panelClip").hidden, false);
  // 默认规则会把「第一回 启程」「尾声」当章节；当前自定义为空 -> 使用内置规则。
  assert.match(q("summary").textContent, /3 个章节/);
  assert.deepEqual(
    Array.from(q("chapterList").querySelectorAll(".ch-title")).map((el) => el.textContent),
    ["前言", "第一回 启程", "尾声"]
  );
  assert.equal(q("rulesState").textContent, "当前使用内置默认规则");

  const rules = q("chapterRulesInput");
  rules.value = "卷首语\n" + "超长规则".repeat(11);
  rules.dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
  assert.equal(q("rulesState").textContent, "有未保存修改");
  q("saveRulesBtn").click();
  assert.match(q("rulesMsg").textContent, /过长/);
  assert.match(q("rulesMsg").className, /err/);
  assert.equal(store.value.chapterRules, "", "校验失败不应保存");

  rules.value = "卷首语\n第一回\n尾声";
  rules.dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
  q("saveRulesBtn").click();
  assert.match(q("rulesMsg").textContent, /已保存 3 条规则/);
  assert.equal(store.value.chapterRules, "卷首语\n第一回\n尾声");
  assert.equal(q("rulesState").textContent, "已保存自定义规则（3 条）");
  assert.match(q("summary").textContent, /3 个章节/);
  assert.deepEqual(
    Array.from(q("chapterList").querySelectorAll(".ch-title")).map((el) => el.textContent),
    ["卷首语", "第一回 启程", "尾声"]
  );

  q("resetRulesBtn").click();
  assert.match(q("rulesMsg").textContent, /已恢复内置默认规则/);
  assert.equal(store.value.chapterRules, "");
  assert.equal(q("rulesState").textContent, "当前使用内置默认规则");
  assert.match(q("summary").textContent, /3 个章节/);

  // 设置页切换键盘左右方向键。
  q("tabClip").focus();
  keydown(q("tabClip"), "ArrowRight", "ArrowRight");
  assert.equal(q("tabSettings").getAttribute("aria-selected"), "true");
  assert.equal(q("panelSettings").hidden, false);

  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));
  window.close();
});

test("用户脚本：网址白名单为空时不注入；可从菜单打开设置；网址匹配与持久化生效", async () => {
  const app = bootUserscript({
    __exists: true,
    value: {
      token: "", port: 8022, target: null, skipExisting: true,
      shortcut: { code: "KeyJ", ctrl: false, alt: true, shift: true },
      allowedUrls: "",
    },
  }, { expectHost: false });
  const { window, document, q, store, keydown, waitFor, errors, getMenu } = app;
  const hostId = "wonderpen-web-clipper-userscript-host";

  assert.equal(document.getElementById(hostId), null, "未设置生效网址时不应挂载界面");
  assert.equal(getMenu().name, "打开妙笔网页剪藏");
  const ignored = keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(ignored.defaultPrevented, false, "未启用页面不应拦截快捷键");
  assert.equal(document.getElementById(hostId), null, "未启用页面按快捷键也不应注入界面");

  // 未启用页面仍可从 Tampermonkey 菜单打开设置，避免填错网址后无法修改。
  getMenu().callback();
  const host = document.getElementById(hostId);
  assert.ok(host, "菜单应能临时挂载设置界面");
  assert.equal(q("panel").hidden, false);
  assert.equal(q("tabSettings").getAttribute("aria-selected"), "true");
  assert.equal(q("panelSettings").hidden, false);
  assert.equal(q("panelClip").hidden, true);
  assert.equal(q("launcher").hidden, true, "未启用页面不显示悬浮按钮");
  assert.equal(q("allowedUrlsInput").value, "");
  assert.match(q("urlsState").textContent, /未设置/);

  const input = q("allowedUrlsInput");
  const save = q("saveUrlsBtn");
  input.value = "ftp://example.test/";
  save.click();
  assert.match(q("urlsMsg").textContent, /仅支持 http\/https/);
  assert.equal(store.value.allowedUrls, "", "无效网址不应保存");

  input.value = "https://example.test/read";
  save.click();
  assert.equal(store.value.allowedUrls, "https://example.test/read");
  assert.equal(q("launcher").hidden, false, "当前页面匹配路径前缀后应立即显示按钮");
  assert.match(q("urlsState").textContent, /已保存 1 个网址/);
  assert.match(q("urlsMsg").textContent, /当前页面已启用/);
  q("closeBtn").click();
  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(q("panel").hidden, false, "启用后快捷键应打开面板");
  q("tabClip").click();
  assert.equal(q("panelClip").hidden, false);

  // 带查询参数的网址精确匹配；查询不同则不匹配当前页。
  q("tabSettings").click();
  input.value = "https://example.test/read/1?chapter=2#frag";
  save.click();
  assert.equal(store.value.allowedUrls, "https://example.test/read/1?chapter=2");
  assert.equal(q("launcher").hidden, true, "查询参数不匹配时应隐藏按钮");
  assert.equal(q("tabSettings").getAttribute("aria-selected"), "true");
  assert.match(q("urlsMsg").textContent, /当前页面不在生效网址内/);
  q("closeBtn").click();
  const disabledKey = keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(disabledKey.defaultPrevented, false, "取消启用后不应拦截快捷键");
  assert.equal(q("panel").hidden, true, "停用页面快捷键不应打开面板");

  // 清空后恢复为任何网页都不注入，但菜单入口仍在。
  getMenu().callback();
  assert.equal(q("panel").hidden, false);
  input.value = "   ";
  save.click();
  assert.equal(store.value.allowedUrls, "");
  assert.equal(q("launcher").hidden, true);
  assert.match(q("urlsMsg").textContent, /已清空/);
  q("closeBtn").click();
  const clearedKey = keydown(window, "KeyJ", "j", { alt: true, shift: true });
  assert.equal(clearedKey.defaultPrevented, false, "清空白名单后不应拦截快捷键");
  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));
  window.close();
});

test("用户脚本：排除误识别的章节标题后并入上一章，可恢复并按合并结果上传", async () => {
  const app = bootUserscript({
    __exists: true,
    value: {
      token: "test-token", port: 8022, target: null, skipExisting: true,
      allowedUrls: "https://example.test/", chapterRules: "",
      shortcut: { code: "KeyJ", ctrl: false, alt: true, shift: true },
    },
  });
  const { window, q, created, keydown, waitFor, errors } = app;
  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  await waitFor(() => /已连接/.test(q("connText").textContent), "连接成功");
  const titles = () => Array.from(q("chapterList").querySelectorAll(".ch-title")).map((el) => el.textContent);
  assert.deepEqual(titles(), ["前言", "第一回 启程", "尾声"]);
  assert.match(q("summary").textContent, /识别到 3 个章节（按章节标题分章）/);
  assert.deepEqual(
    Array.from(q("chapterList").querySelectorAll(".ch-exclude")).map((b) => [b.dataset.index, b.textContent]),
    [["1", "排除"], ["2", "排除"]],
    "第一章没有上一章，不应显示排除按钮"
  );

  q("chapterList").querySelector('.ch-exclude[data-index="2"]').click();
  assert.match(q("summary").textContent, /识别到 2 个章节（已排除 1 个误识别标题）/);
  let row = q("chapterList").querySelector('.ch-exclude[data-index="2"]').closest("li");
  assert.equal(row.className, "excluded");
  assert.match(row.querySelector(".ch-meta").textContent, /已并入上一章/);
  assert.equal(row.querySelector(".ch-exclude").textContent, "恢复");

  row.querySelector(".ch-exclude").click();
  assert.match(q("summary").textContent, /识别到 3 个章节（按章节标题分章）/);
  assert.equal(q("chapterList").querySelector('.ch-exclude[data-index="2"]').textContent, "排除");
  q("chapterList").querySelector('.ch-exclude[data-index="2"]').click();

  const titleInput = q("mainTitleInput");
  titleInput.value = "排除测试书";
  titleInput.dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
  assert.match(q("planHint").textContent, /将新建主文档「排除测试书」，上传 2 篇/);
  q("uploadBtn").click();
  await waitFor(() => /上传完成/.test(q("statusMsg").textContent), "上传完成");
  assert.deepEqual(created.map((c) => c.title), ["排除测试书", "前言", "第一回 启程"]);
  const merged = created[2].content;
  assert.match(merged, /第一回正文/);
  assert.match(merged, /<h2>尾声<\/h2>/);
  assert.match(merged, /<em>斜体<\/em>/);
  assert.doesNotMatch(merged, /开场正文/);

  // 重新识别网页后，按新内容重新分章，不沿用旧的排除编号。
  q("rescanBtn").click();
  assert.match(q("summary").textContent, /识别到 3 个章节（按章节标题分章）/);
  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));
  window.close();
});

test("用户脚本：记住上一次使用的主文档名称，设置中关闭后清除且不再自动填入", async () => {
  const seed = {
    __exists: true,
    value: {
      token: "test-token", port: 8022, target: null, skipExisting: true,
      allowedUrls: "https://example.test/", chapterRules: "",
      rememberMainTitle: true, lastMainTitle: "上次的书",
    },
  };
  const app = bootUserscript(seed);
  let { window, q, keydown, waitFor, errors } = app;
  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  await waitFor(() => /已连接/.test(q("connText").textContent), "连接成功");
  assert.equal(q("rememberMainTitle").checked, true);
  assert.equal(q("mainTitleInput").value, "上次的书", "重新打开后应自动填入上一次的主文档名称");

  q("mainTitleInput").value = "记忆测试书";
  q("mainTitleInput").dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
  q("uploadBtn").click();
  await waitFor(() => /上传完成/.test(q("statusMsg").textContent), "上传完成");
  assert.equal(app.store.value.lastMainTitle, "记忆测试书", "上传成功后应记住本次主文档名称");

  q("tabSettings").click();
  q("rememberMainTitle").checked = false;
  q("rememberMainTitle").dispatchEvent(new window.Event("change", { bubbles: true, composed: true }));
  assert.equal(app.store.value.rememberMainTitle, false);
  assert.equal(app.store.value.lastMainTitle, "", "关闭记忆后应清除已保存的名称");
  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));
  window.close();

  const saved = { __exists: true, value: clone(app.store.value) };
  const app2 = bootUserscript(saved);
  ({ window, q, keydown, waitFor, errors } = app2);
  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  await waitFor(() => /已连接/.test(q("connText").textContent), "再次连接成功");
  assert.equal(q("rememberMainTitle").checked, false, "关闭状态应在重新打开后保留");
  assert.equal(q("mainTitleInput").value, "", "关闭记忆后重新打开不应自动填入");

  q("tabSettings").click();
  q("rememberMainTitle").checked = true;
  q("rememberMainTitle").dispatchEvent(new window.Event("change", { bubbles: true, composed: true }));
  q("tabClip").click();
  q("mainTitleInput").value = "第二次记住";
  q("mainTitleInput").dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
  q("uploadBtn").click();
  await waitFor(() => /上传完成/.test(q("statusMsg").textContent), "第二次上传完成");
  assert.equal(app2.store.value.rememberMainTitle, true);
  assert.equal(app2.store.value.lastMainTitle, "第二次记住", "重新开启后应继续记住新的主文档名称");
  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));
  window.close();
});

async function uploadExtracted(pageHtml, chapterRules = "") {
  const seed = {
    __exists: true,
    value: {
      token: "test-token", port: 8022, target: null, skipExisting: false,
      allowedUrls: "https://example.test/", chapterRules,
      rememberMainTitle: false,
      shortcut: { code: "KeyJ", ctrl: false, alt: true, shift: true },
    },
  };
  const app = bootUserscript(seed, { pageHtml });
  const { window, q, keydown, waitFor, errors, created } = app;
  keydown(window, "KeyJ", "j", { alt: true, shift: true });
  await waitFor(() => /已连接/.test(q("connText").textContent), "连接成功");
  q("mainTitleInput").value = "格式提取测试";
  q("mainTitleInput").dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
  q("uploadBtn").click();
  await waitFor(() => /上传(?:完成|中断)/.test(q("statusMsg").textContent), "上传完成");
  assert.match(q("statusMsg").textContent, /上传完成/);
  assert.equal(errors.length, 0, "脚本不应产生运行时错误：" + errors.map(String).join("\n"));
  window.close();
  return created.filter((item) => item.relatedItemId);
}

test("用户脚本：提取时合并无缩进的段内硬折行，保留缩进、空行、句末和章节边界", async () => {
  const pageHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>硬折行格式测试</title></head>
  <body><main><article class="post"><div class="entry-content"><section>
    <h2>第一章 仲夏</h2>
    <p>　　仲夏的早晨，阳光趁着窗帘的缝隙挤进了屋内。</p>
    <p>　　脚心传来的瘙痒和哥哥的叫床声惹得她不耐烦地摇了摇头，让本就因睡觉而<br>散乱的秀发变得更乱了。</p>
    <p>她没有缩进，但<strong>强调</strong><br>仍然属于同一段。</p>
    <p>上一行没有标点<br>
    　　<span>这一段有缩进。</span></p>
    <p>上一行没有标点<br><br>空行之后另起一段。</p>
    <p>第一句。<br>第二句独立成段。</p>
    <p>This is a soft<br>wrapped line.</p>
  </section></div></article></main></body></html>`;
  const docs = await uploadExtracted(pageHtml);
  assert.deepEqual(docs.map((d) => d.title), ["第一章 仲夏"]);
  assert.equal(docs[0].content, [
    "<p>仲夏的早晨，阳光趁着窗帘的缝隙挤进了屋内。</p>",
    "<p>脚心传来的瘙痒和哥哥的叫床声惹得她不耐烦地摇了摇头，让本就因睡觉而散乱的秀发变得更乱了。</p>",
    "<p>她没有缩进，但<strong>强调</strong>仍然属于同一段。</p>",
    "<p>上一行没有标点</p>",
    "<p><span>这一段有缩进。</span></p>",
    "<p>上一行没有标点</p>",
    "<p>空行之后另起一段。</p>",
    "<p>第一句。</p>",
    "<p>第二句独立成段。</p>",
    "<p>This is a soft wrapped line.</p>",
  ].join("\n"));
});

test("用户脚本：pre 和老式 div 兜底排版也按同一规则合并软折行", async () => {
  const preHtml = `<!doctype html><html><head><meta charset="utf-8"><title>老论坛测试</title></head>
  <body><article class="post"><pre>卷之一<br>山雨欲来，<br>风满楼。<br><br>风从山谷吹来，灯火摇晃。<br>　　院中一片寂静。<br>后来他推开门，看见<br>院中无人。<p></p>这一段是软<br>折行实验。</pre></article></body></html>`;
  const preDocs = await uploadExtracted(preHtml, "卷之一");
  assert.deepEqual(preDocs.map((d) => d.title), ["卷之一"]);
  assert.equal(preDocs[0].content, [
    "<p>山雨欲来，风满楼。</p>",
    "<p>风从山谷吹来，灯火摇晃。</p>",
    "<p>院中一片寂静。</p>",
    "<p>后来他推开门，看见院中无人。</p>",
    "<p>这一段是软折行实验。</p>",
  ].join("\n"));

  const fallbackHtml = '<!doctype html><html><head><meta charset="utf-8"><title>兜底测试</title></head><body><div class="wrap">第一章 风起<br>风从山谷吹来，灯火<br>摇晃，路人裹紧了衣裳。<br>第一句没有标点<br>　　缩进的下一行。<br>第一行未结束<br><br>空行之后另起一段。<br>上一句结束。<br>这一句另起一段。</div></body></html>';
  const fallbackDocs = await uploadExtracted(fallbackHtml);
  assert.deepEqual(fallbackDocs.map((d) => d.title), ["第一章 风起"]);
  assert.equal(fallbackDocs[0].content, [
    "<p>风从山谷吹来，灯火摇晃，路人裹紧了衣裳。</p>",
    "<p>第一句没有标点</p>",
    "<p>缩进的下一行。</p>",
    "<p>第一行未结束</p>",
    "<p>空行之后另起一段。</p>",
    "<p>上一句结束。</p>",
    "<p>这一句另起一段。</p>",
  ].join("\n"));
});

test("用户脚本：便于排版的分隔标签和零宽字符不会吞掉章节标题", async () => {
  const pageHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>小说阅读</title></head>
  <body><main><article class="post"><div class="entry-content">
    <p>第01\u200b章：顾婉馨临阵脱逃<br style="line-height: 2">她推开门，看见屋里空无一人。窗外的雨声越来越密，远处亮起了一盏灯。</p>
  </div></article></main></body></html>`;
  const docs = await uploadExtracted(pageHtml);
  assert.deepEqual(docs.map((d) => d.title), ["第01章：顾婉馨临阵脱逃"]);
  assert.equal(docs[0].content, "<p>她推开门，看见屋里空无一人。窗外的雨声越来越密，远处亮起了一盏灯。</p>");
});
