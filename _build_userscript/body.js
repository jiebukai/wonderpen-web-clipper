// ==UserScript==
// @name         妙笔网页剪藏 · WonderPen
// @namespace    wonderpen-web-clipper
// @version      1.0.0
// @description  识别当前网页正文，按章节标题分章写入 WonderPen；支持自定义快捷键与章节识别规则。
// @match        http://*/*
// @match        https://*/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// ==/UserScript==

(function () {
  "use strict";

/*__CORE__*/
  const WonderPenCore = globalThis.WonderPenCore;

/*__EXTRACT__*/

  const VERSION = "__VERSION__";
  const STORE_KEY = "wonderpen-web-clipper-userscript";
  const HOST_ID = "wonderpen-web-clipper-userscript-host";
  const PANEL_CSS = __PANEL_CSS_JSON__;
  const PANEL_HTML = __PANEL_HTML_JSON__;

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
    activeTab: "clip", chapterRulesText: "",
    libKey: "", libTitle: "", tree: [], parentId: "", savedTarget: null,
    parentExpanded: new Set(), parentMenuOpen: false,
    skipExisting: true, extraction: null, plan: null,
    scanning: false, scanError: "", uploading: false,
    shortcut: Object.assign({}, DEFAULT_SHORTCUT), panelOpen: false,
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

  function readSave() {
    const out = {
      token: "", port: 8022, target: null, skipExisting: true, chapterRules: "",
      shortcut: Object.assign({}, DEFAULT_SHORTCUT),
    };
    let raw = null;
    try { raw = GM_getValue(STORE_KEY, null); } catch (_) { raw = null; }
    if (!raw || typeof raw !== "object") return out;
    out.token = typeof raw.token === "string" ? raw.token : "";
    const p = Number(raw.port);
    out.port = Number.isInteger(p) && p >= 1 && p <= 65535 ? p : 8022;
    out.skipExisting = raw.skipExisting !== false;
    const t = raw.target;
    if (t && typeof t === "object" && typeof t.libKey === "string" && typeof t.parentId === "string") {
      out.target = { libKey: t.libKey, parentId: t.parentId };
    }
    const rr = typeof raw.chapterRules === "string" ? raw.chapterRules : "";
    out.chapterRules = rr.trim() && !WonderPenCore.parseChapterRules(rr).errors.length ? rr : "";
    out.shortcut = normalizeShortcut(raw.shortcut) || Object.assign({}, DEFAULT_SHORTCUT);
    return out;
  }

  function persist(overrides) {
    const data = Object.assign({
      token: state.token,
      port: state.port,
      target: state.savedTarget,
      skipExisting: state.skipExisting,
      chapterRules: state.chapterRulesText,
      shortcut: Object.assign({}, state.shortcut),
    }, overrides || {});
    GM_setValue(STORE_KEY, data);
  }

  function updateLauncherUI() {
    const label = shortcutLabel(state.shortcut);
    els.launcher.setAttribute("aria-expanded", String(state.panelOpen));
    els.launcher.setAttribute("aria-label", state.panelOpen ? "关闭妙笔网页剪藏" : "打开妙笔网页剪藏（" + label + "）");
    els.launcher.title = state.panelOpen ? "关闭妙笔网页剪藏（Esc）" : "妙笔网页剪藏（" + label + "）";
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

  function switchTab(name, focusTab) {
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
    updatePreview();
    try {
      const page = extractArticle();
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
    const split = WonderPenCore.splitArticle(page.title, page.blocks, state.chapterRulesText || "");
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
    return Object.assign({}, split, { mainTitle, mainDoc, toUpload, skipped });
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
        els.summary.textContent = "识别到 " + plan.chapters.length + " 个章节（按章节标题分章）";
      } else {
        els.summary.textContent = "没有章节标题，将整篇作为一篇文档上传";
      }
      if (plan && plan.chapters.length) {
        const skipped = new Set(plan.skipped);
        plan.chapters.slice(0, 80).forEach((ch) => {
          const li = document.createElement("li");
          const skip = skipped.has(ch);
          if (skip) li.className = "skip";
          const meta = document.createElement("span");
          meta.className = "ch-meta";
          meta.textContent = (skip ? "跳过 · " : "") + ch.chars + " 字";
          const title = document.createElement("span");
          title.className = "ch-title";
          title.textContent = ch.title;
          li.append(title, meta);
          els.chapterList.appendChild(li);
        });
        if (plan.chapters.length > 80) {
          const more = document.createElement("li");
          more.textContent = "…另有 " + (plan.chapters.length - 80) + " 章未展开";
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
    els.chapterRulesInput.value = stored || defaultRulesText();
    els.rulesState.textContent = stored ? "已保存自定义规则（" + parsed.rules.length + " 条）" : "当前使用内置默认规则";
    setRulesMsg(stored ? "已保存 " + parsed.rules.length + " 条规则，并应用到当前预览。" : "已恢复内置默认规则，并应用到当前预览。", "ok");
    clearStatus();
    updatePreview();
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
    els.launcher.addEventListener("click", () => {
      if (state.panelOpen) closePanel();
      else openPanel();
    });
    els.shortcutBtn.addEventListener("click", () => {
      if (shortcutRecording) cancelShortcutRecording("已取消修改快捷键。");
      else startShortcutRecording();
    });
    els.shortcutResetBtn.addEventListener("click", resetShortcut);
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
    els.rescanBtn.addEventListener("click", () => { scan(); });
    els.uploadBtn.addEventListener("click", () => { upload(); });
  }

  function openPanel() {
    if (state.panelOpen) return;
    if (shortcutRecording) stopShortcutRecording();
    if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);
    const active = document.activeElement;
    previousFocus = active && active !== document.body && active !== host ? active : null;
    state.panelOpen = true;
    els.backdrop.hidden = false;
    els.panel.hidden = false;
    updateLauncherUI();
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
      chapterRulesInput: $("chapterRulesInput"), resetRulesBtn: $("resetRulesBtn"), saveRulesBtn: $("saveRulesBtn"),
      rulesState: $("rulesState"), rulesMsg: $("rulesMsg"),
      mainTitleInput: $("mainTitleInput"), parentPicker: $("parentPicker"), parentTrigger: $("parentTrigger"),
      parentTriggerText: $("parentTriggerText"), parentMenu: $("parentMenu"), refreshBtn: $("refreshBtn"), libText: $("libText"),
      pageTitle: $("pageTitle"), pageMeta: $("pageMeta"), summary: $("summary"), chapterList: $("chapterList"),
      rescanBtn: $("rescanBtn"), skipExisting: $("skipExisting"), uploadBtn: $("uploadBtn"),
      planHint: $("planHint"), statusMsg: $("statusMsg"), uploadResult: $("uploadResult"),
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
    state.shortcut = saved.shortcut;

    els.tokenInput.value = state.token;
    els.portInput.value = state.port;
    els.skipExisting.checked = state.skipExisting;
    els.chapterRulesInput.value = state.chapterRulesText || defaultRulesText();
    els.rulesState.textContent = state.chapterRulesText ? "已保存自定义规则" : "当前使用内置默认规则";
    renderParentOptions();
    updateShortcutUI();
  }

  function initApp() {
    if (document.getElementById(HOST_ID)) return;
    buildUI();
    bindEvents();
    loadSettingsIntoUI();
    window.addEventListener("keydown", onGlobalKeydownCapture, true);
    window.addEventListener("keydown", onGlobalKeydownBubble, false);
    try {
      GM_registerMenuCommand("打开妙笔网页剪藏", () => openPanel());
    } catch (_) { /* 菜单注册失败不影响按钮和快捷键 */ }
  }

  if (document.documentElement) initApp();
  else document.addEventListener("DOMContentLoaded", initApp, { once: true });
})();
