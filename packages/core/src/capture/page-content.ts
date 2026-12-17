/**
 * 原站/镜像共享的页面内容快照提取（第 120 轮）。
 *
 * 在浏览器里读取「可见文字 + DOM 统计」，包含 open Shadow DOM（document.body.innerText
 * 不含 shadow 内容）。之所以做成自包含字符串：tsx 编译 page.evaluate(fn) 会注入
 * 浏览器不存在的 __name 辅助函数（archive.ts 里已踩过同类坑）。
 */

import type { Page } from "playwright-core";
import { normalizeContentText, parseContentSnapshot, type ContentSnapshot } from "../util/content";

export const CONTENT_SNAPSHOT_SCRIPT = `(() => {
  try {
    const roots = [document];
    const shadowTexts = [];
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      let all = [];
      try { all = Array.from(root.querySelectorAll("*")); } catch (e) { all = []; }
      for (const el of all) {
        if (!el || !el.shadowRoot) continue;
        const sr = el.shadowRoot;
        const parts = [];
        for (const c of Array.from(sr.children || [])) {
          if (!c) continue;
          const tag = (c.tagName || "").toUpperCase();
          if (tag === "STYLE" || tag === "SCRIPT" || tag === "TEMPLATE") continue;
          let t = "";
          try { t = c.innerText || ""; } catch (e) {}
          if (t && t.trim()) parts.push(t);
        }
        if (parts.length) shadowTexts.push(parts.join("\\n"));
        roots.push(sr);
      }
    }
    let bodyText = "";
    try { bodyText = document.body ? document.body.innerText || "" : ""; } catch (e) {}
    const text = [bodyText].concat(shadowTexts).filter(Boolean).join("\\n");
    let elements = 0;
    let images = 0;
    let links = 0;
    for (const root of roots) {
      try { elements += root.querySelectorAll("*").length; } catch (e) {}
      try { images += root.querySelectorAll("img").length; } catch (e) {}
      try { links += root.querySelectorAll("a[href]").length; } catch (e) {}
    }
    return {
      text: text,
      stats: { elements: elements, images: images, links: links, shadowRoots: roots.length - 1 }
    };
  } catch (e) {
    return { text: "", stats: { elements: 0, images: 0, links: 0, shadowRoots: 0 } };
  }
})()`;

/** 从已渲染页面提取内容快照；失败时返回 null（调用方按「无内容快照」降级） */
export async function extractPageContent(page: Page): Promise<ContentSnapshot | null> {
  try {
    const raw = (await page.evaluate(CONTENT_SNAPSHOT_SCRIPT)) as unknown;
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as { text?: unknown; stats?: unknown };
    return parseContentSnapshot({
      version: 1,
      text: typeof rec.text === "string" ? normalizeContentText(rec.text) : "",
      stats: rec.stats,
    });
  } catch {
    return null;
  }
}