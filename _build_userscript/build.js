const fs = require("node:fs");
const path = require("node:path");

const here = __dirname;
const root = path.resolve(here, "..");
const src = path.join(root, "wonderpen-web-clipper");
const dist = path.join(root, "dist");

function read(file) { return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""); }
function inject(text, marker, value) {
  if (!text.includes(marker)) throw new Error("占位符缺失：" + marker);
  return text.replace(marker, () => value);
}

// 原样式服务于扩展弹窗页；迁入 Shadow DOM 后把 :root 变量挂到 :host，供面板内部继承。
const popupCss = read(path.join(src, "popup.css")).replace(/:root\b/g, ":host");
const css = popupCss + "\n" + read(path.join(here, "extra.css"));
let out = read(path.join(here, "body.js"));
const version = (/@version\s+(\S+)/.exec(out) || [])[1];
if (!version) throw new Error("缺少 @version");
out = out.replace("__VERSION__", () => version);
out = inject(out, "/*__CORE__*/", read(path.join(src, "core.js")));
out = inject(out, "/*__EXTRACT__*/", read(path.join(src, "extract.js")));
out = inject(out, "__PANEL_CSS_JSON__", JSON.stringify(css));
out = inject(out, "__PANEL_HTML_JSON__", JSON.stringify(read(path.join(here, "panel.html"))));
if (/__PANEL_|__CORE__|__EXTRACT__/.test(out)) throw new Error("仍有未替换占位符");
fs.mkdirSync(dist, { recursive: true });
const target = path.join(dist, "wonderpen-web-clipper.user.js");
fs.writeFileSync(target, out, "utf8");
console.log(target + "  " + Buffer.byteLength(out, "utf8") + " bytes  v" + version);
