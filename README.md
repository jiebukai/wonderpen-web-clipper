# 妙笔网页剪藏 · WonderPen

把当前网页正文识别出来，按章节标题分章，再写入本机 [WonderPen](https://wonderpen.app/) 的 Tampermonkey 用户脚本。

## 安装

| 脚本 | 版本 | 适用页面 |
| --- | --- | --- |
| [wonderpen-web-clipper.user.js](https://raw.githubusercontent.com/jiebukai/wonderpen-web-clipper/main/wonderpen-web-clipper.user.js) | 1.1.0 | 普通 `http://` / `https://` 网页 |

**安装链接：** <https://raw.githubusercontent.com/jiebukai/wonderpen-web-clipper/main/wonderpen-web-clipper.user.js>

1. 在 Chrome 或 Edge 安装并启用 [Tampermonkey](https://www.tampermonkey.net/)。
2. 点击上面的安装链接，在打开的安装页点「安装」。
3. 打开任意普通网页，右下角会出现可拖动的紫色「笔」悬浮按钮（可在「设置 → 悬浮按钮」关闭）；点击它或按默认快捷键 `Alt+Shift+J` 即可打开面板。

也可以下载仓库根目录的 [wonderpen-web-clipper.user.js](wonderpen-web-clipper.user.js) 后拖入浏览器安装。脚本头部已写入 `@downloadURL` / `@updateURL`，后续更新会从本仓库读取。首次打开面板或按快捷键前，脚本不会读取当前页正文。

## 首次设置

1. 打开 WonderPen，开启 API 服务，记下端口（默认 `8022`）和访问令牌。
2. 在网页按 `Alt+Shift+J` 唤出面板；未配置令牌时自动停留在「设置」。
3. 粘贴令牌、确认端口，点「保存并连接」。连接成功后顶部显示绿色圆点和当前库名。
4. 切回「剪藏」：填写主文档名、选择存放位置（点三角标逐级展开目录，默认折叠），检查识别结果后点「上传到 WonderPen」。

令牌、端口、存放位置、跳过同名开关、章节规则和快捷键保存在 Tampermonkey 脚本存储中；只把令牌发给本机 `http://127.0.0.1` 的 WonderPen，不向其他站点发送。

## 面板功能

- **上传到**：输入主文档名，章节作为它的子文档按顺序追加到下面；主文档放在「存放位置」选择的位置（库根目录或子目录）。目录树可展开 / 收起，也支持键盘方向键、Enter、空格操作。
- **跳过同名**：默认开启。主文档下已有同名章节时跳过，只补新章节；关闭后重复章节也会再次追加。
- **识别规则**：识别到几章、章节名与字数一目了然；长文预览最多列前 80 章，不影响完整上传。
- **设置 → 唤起快捷键**：默认 `Alt+Shift+J`。点「修改快捷键」后直接按新组合键录制，按 Esc 取消，保存到脚本存储；至少带 Ctrl 或 Alt，不建议 Ctrl+Alt。关闭面板、刷新网页或更换网站后仍沿用。也可从 Tampermonkey 扩展菜单里的脚本命令打开面板。
- **设置 → 悬浮按钮**：默认开启，网页右下角显示紫色「笔」按钮，点击打开主界面。按住按钮可拖到屏幕内任意位置，拖动后不会误触打开，位置会自动记住并在刷新或更换网页后恢复。关闭开关后按钮立即隐藏；隐藏期间仍可用快捷键或 Tampermonkey 菜单打开主界面。
- **设置 → 章节标题识别规则**：多行文本框，每行一条规则，支持编号占位、显式 `*` / `{编号}` / `{n}` 与纯文字规则；保存后立即按新规则重新识别当前页面。内置规则覆盖「第1章 / 第一章 / 一章 / 1、 / （1）/ 卷首语 / 尾声」等常见写法。规则有误时提示且不覆盖旧规则。
- **关闭**：按 Esc 或点右上角 ×。

## 已知边界

- 只支持普通 http/https 网页，浏览器内置页、扩展商店等受保护页面无法注入脚本。
- 只保存正文文字和基本排版（段落、标题、粗体 / 斜体、列表、引用等），**不保存图片、表格、音视频**。
- 正文识别依赖页面结构和可读文本打分，不运行网页的滚动加载或登录流程；先让正文显示出来再剪藏。
- 动态加载或特殊站点的分章不准时，在设置里增删章节规则后重新识别；正文抽取本身不对请检查页面结构。
- 同名比较只比较主文档下的直接子文档标题，不比较内容；需要同名章节时关闭跳过同名。
- 上传中断时，已成功的章节会保留；再次上传默认会跳过同名章节继续补齐。

## 权限说明

`@grant` 仅四项：`GM_xmlhttpRequest`（只连接 `127.0.0.1` 的 WonderPen API）、`GM_getValue`、`GM_setValue`（保存本地设置）、`GM_registerMenuCommand`（Tampermonkey 菜单入口）。无远程代码、无统计、无第三方请求。

## 开发与验证

```powershell
npm ci --prefix tests
node --check wonderpen-web-clipper.user.js
node --test tests/userscript.test.js tests/userscript.chrome.test.js
```

- `tests/userscript.test.js`：检查安装 / 更新元数据，并用 jsdom 与假 GM 接口验证快捷键、自定义分章、树形选择、跳过同名、上传、改键 / 重置、规则校验与持久化。
- `tests/userscript.chrome.test.js`：用真实 Google Chrome 加载脚本并注入 GM 兼容层，连本地模拟 MCP 服务验证真实键盘唤起、预览、上传与刷新后持久化；不接触真实 WonderPen 数据。可通过环境变量 `CHROME_PATH` 指定 Chrome 路径。

## 来源

`wonderpen-web-clipper.user.js` 为自研脚本，衍生自同一项目的网页剪藏核心与正文提取实现。
