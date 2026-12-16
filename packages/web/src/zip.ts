import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

/**
 * 把一个产物目录打成 zip。
 *
 * ## 为什么用 jszip 而不是自己写 store 模式
 *
 * 自己写 zip 需要手算 CRC32、本地文件头、中央目录——约 150 行且容易在
 * 中文文件名 / UTF-8 标志位 / 大文件上出错。jszip 是纯 JS、零原生依赖、
 * 3MB 不到，装它比自研更省事且更可靠。
 *
 * ## 保留目录结构
 *
 * 产物是 `index.html + css/style.css + assets/*`，**结构必须保留**——
 * 打平会把相对引用全打断。所以按相对路径写入 zip。
 */
export interface ZipDirOptions {
  /** 镜像归档模式：说明文件改为「用本地 HTTP 服务打开」（ES Module 在 file:// 下会被拦截） */
  archive?: boolean;
  /** 入口 HTML 相对该目录的路径（镜像归档用 archive.meta.htmlRel） */
  entryHtml?: string;
}

export async function zipDir(dir: string, options: ZipDirOptions = {}): Promise<Buffer> {
  const zip = new JSZip();

  // 找真正的入口 HTML 文件名 —— 产物按路由命名（quick-start.html / about.html …），
  // 不一定是 index.html。说明文件必须写真实文件名，否则用户照着「双击 index.html」找不到文件。
  // 实测 bug：说明写死 index.html，实际是 quick-start.html，用户会卡在第一步。
  let entryHtml = "index.html";
  if (options.entryHtml) entryHtml = options.entryHtml;
  else {
    try {
      const manifest = JSON.parse(await readFile(path.join(dir, "kage.manifest.json"), "utf8")) as { file?: string };
      if (manifest.file) entryHtml = manifest.file;
    } catch {
      /* 无清单：往下扫第一个 .html */
    }
  }
  if (!options.entryHtml && entryHtml === "index.html") {
    const top = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const html = top.find((e) => e.isFile() && e.name.endsWith(".html"));
    if (html) entryHtml = html.name;
  }

  async function walk(cur: string, prefix: string): Promise<void> {
    const entries = await readdir(cur, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(cur, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) {
        await walk(full, rel);
      } else if (e.isFile()) {
        // 跳过 diff.png / render.png 这类比对中间产物以外的？不跳——
        // 用户可能想看 diff；只跳过体积大的 render.png（与 shots 重复）。
        if (e.name === "render.png") continue;
        zip.file(rel, await readFile(full));
      }
    }
  }
  await walk(dir, "");

  // 附带一份「怎么用」说明，降低用户拿到 zip 后的困惑
  zip.file(
    "如何查看.txt",
    options.archive
      ? [
          "这个压缩包是网页镜像副本（保存脚本执行后的 DOM 快照，默认冻结脚本，避免二次注入）。",
          "",
          `1. 解压后在当前目录启动本地静态服务，例如：python -m http.server 8000`,
          `2. 浏览器访问 http://localhost:8000/${entryHtml}（不要直接双击 HTML：路径与 CORS 在 file:// 下不稳定）。`,
          "3. 这是视觉与内容快照：文字、图片、字体与样式已本地化；原站脚本默认不再执行，登录/支付/搜索等动态交互不保留。",
          "4. 只有公开且你有权使用的页面才适合这样存档。",
        ].join("\n")
      : [
          "这个压缩包是网页分身产物。",
          "",
          `1. 解压后双击 ${entryHtml} 即可在浏览器打开（无需服务器）。`,
          `2. 若图片不显示，请确认 assets/ 与 css/ 目录与 ${entryHtml} 在同一层。`,
          "3. report.json 是还原度报告：总分 / 分区域差异 / 未达标项。",
          "4. diff.png 是与原站的差异热力图（红色为差异处）。",
          "",
          "注意：产物是「静态像素级克隆」，链接可点、文字可改，",
          "但表单提交、登录等动态交互不保留。",
        ].join("\n"),
  );

  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

/** 统计目录大小（供前端展示「将下载 xx MB」） */
export async function dirSize(dir: string): Promise<number> {
  let total = 0;
  async function walk(cur: string): Promise<void> {
    for (const e of await readdir(cur, { withFileTypes: true })) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) total += (await stat(full)).size;
    }
  }
  if (!(await stat(dir).catch(() => null))) return 0;
  await walk(dir);
  return total;
}
