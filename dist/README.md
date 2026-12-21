# 妙笔网页剪藏 · Tampermonkey 用户脚本（v1.0.0）

把当前网页正文识别出来，按章节标题分章，再写入本机 WonderPen。与浏览器扩展功能一致，但不需加载解压目录，装进 Tampermonkey 即可使用。

## 安装

1. 在 Chrome 或 Edge 安装 Tampermonkey 扩展并启用。
2. 打开 Tampermonkey 管理面板 →「添加新脚本」。
3. 删除模板内容，把同目录的 `wonderpen-web-clipper.user.js` 全文粘贴进去，保存（Ctrl+S）。
4. 打开任意普通 http/https 网页，页面右下角会出现紫色「笔」按钮；按默认快捷键 `Alt+Shift+J` 也可打开面板。

> 脚本首行写有 UserScript 元数据，Tampermonkey 会自动识别并接管更新。脚本默认匹配所有 http/https 网页，但只有在你点开面板或按快捷键时才读取当前页正文。

## 首次设置

1. 打开 WonderPen，开启 API 服务，记下端口（默认 `8022`）和访问令牌。
2. 在要剪藏的网页按 `Alt+Shift+J` 唤出面板。未配置令牌时自动停留在「设置」。
3. 粘贴令牌、确认端口，点「保存并连接」。连接成功后顶部显示绿色圆点和当前库名。
4. 切回「剪藏」：填写主文档名、选择存放位置（点三角标逐级展开目录，默认折叠），检查识别结果后点「上传到 WonderPen」。

令牌、端口、存放位置、跳过同名开关、章节规则和快捷键保存在 Tampermonkey 脚本存储中；只把令牌发给 `http://127.0.0.1` 的 WonderPen，不访问外网。

## 面板功能

- **上传到**：输入主文档名，章节作为它的子文档按顺序追加到下面；主文档放在「存放位置」选择的位置。可选库根目录或子目录，目录树可展开/收起，也支持键盘方向键、Enter、空格操作。
- **跳过同名**：默认开启。主文档下已有同名章节时跳过，只补新章节；关闭后重复章节也会再次追加。
- **识别规则**：识别到几章、章节名与字数一目了然；长文预览最多列前 80 章，不影响完整上传。
- **设置 → 唤起快捷键**：默认 `Alt+Shift+J`。点「修改快捷键」后直接按新组合键录制，按 Esc 取消，保存到脚本存储；至少带 Ctrl 或 Alt，不建议 Ctrl+Alt。关闭面板、刷新网页或更换网站后仍沿用。也可从 Tampermonkey 扩展菜单里的脚本命令打开面板。
- **设置 → 章节标题识别规则**：多行文本框，每行一条规则，支持编号占位、显式 `*` / `{编号}` / `{n}` 与纯文字规则；保存后立即按新规则重新识别当前页面。内置规则覆盖「第1章 / 第一章 / 一章 / 1、 / （1）/ 卷首语 / 尾声」等常见写法。规则有误时提示且不覆盖旧规则。
- **关闭**：按 Esc 或点右上角 ×。

## 与浏览器扩展版的区别

- 安装方式是 Tampermonkey 用户脚本，不再需要「加载已解压的扩展程序」。
- 快捷键在脚本设置里直接录制并保存（不是跳转浏览器扩展快捷键页），不受浏览器扩展快捷键槽位占用影响；若与网页或系统冲突，换一个组合即可。
- 脚本以悬浮「笔」按钮和快捷键呼出；其余分章、树形目录、同名跳过、上传与 WonderPen API 调用流程与扩展版相同。

## 已知边界

- 只支持普通 http/https 网页，浏览器内置页、扩展商店等受保护页面无法注入脚本。
- 只保存正文文字和基本排版（段落、标题、粗体/斜体、列表、引用等），**不保存图片、表格、音视频**。
- 正文识别依赖页面结构和可读文本打分，不运行网页的滚动加载或登录流程；先让正文显示出来再剪藏。
- 动态加载或特殊站点的分章不准时，在设置里增删章节规则后重新识别；正文抽取本身不对请检查页面结构。
- 同名比较只比较主文档下的直接子文档标题，不比较内容；需要同名章节时关闭跳过同名。
- 上传中断时，已成功的章节会保留；再次上传默认会跳过同名章节继续补齐。

## 开发与验证

单文件产物由 `_build_userscript/body.js`、扩展版的 `core.js` / `extract.js` 与 `_build_userscript/extra.css`、`panel.html` 构建：

```powershell
node _build_userscript/build.js
node --check dist/wonderpen-web-clipper.user.js
node --test tests/userscript.test.js tests/userscript.chrome.test.js
```

- `tests/userscript.test.js`：jsdom + 假 GM 接口测试快捷键、自定义分章、树形选择、跳过同名、上传、改键/重置、无令牌引导、规则校验与持久化。
- `tests/userscript.chrome.test.js`：真实 Google Chrome 加载构建后的脚本并注入 GM 兼容层，连本地模拟 MCP 服务验证真实键盘唤起、预览、上传与刷新后持久化；不接触真实 WonderPen 数据。截图 `_build_userscript/chrome-panel.png` 是开发过程产物，不属于交付。
- `tests/e2e.test.js`、`tests/core.test.js`、`tests/extract.test.js` 为原扩展与核心逻辑测试。

## 权限说明

脚本元数据申请的 `@grant` 仅四项：`GM_xmlhttpRequest`（只连接 `127.0.0.1` 的 WonderPen API）、`GM_getValue`、`GM_setValue`（保存本地设置）、`GM_registerMenuCommand`（Tampermonkey 菜单入口）。无远程代码、无统计、无第三方请求。
