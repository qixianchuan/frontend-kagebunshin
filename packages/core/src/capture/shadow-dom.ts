/**
 * 带 open Shadow DOM 的文档序列化（第 120 轮）。
 *
 * ## 为什么不能直接用 document.documentElement.outerHTML
 *
 * outerHTML 只序列化 light DOM：宿主元素 `<my-card>` 里的 open shadowRoot 完全看不见，
 * 而 Lit / Shoelace 等 Web Components 站点的样式与内容很大一部分在 shadowRoot 里。
 * 归档默认冻结脚本后，本地打开不会重新执行组件脚本，于是卡片直接变成空壳。
 *
 * ## 做法：Declarative Shadow DOM
 *
 * 遍历克隆树，把每个 open shadowRoot 的子树（含嵌套 shadowRoot）与 adoptedStyleSheets
 * 一并写成宿主内的 `<template shadowrootmode="open">`。Chrome 解析本地 HTML 时会原生
 * 还原出相同的 shadow 树，不依赖任何脚本；冻结脚本后依然完整渲染。
 * closed shadowRoot 浏览器不暴露，无法采集（如实留在已知限制里）。
 */

import type { Page } from "playwright-core";

export const SERIALIZE_DOCUMENT_SCRIPT = `(() => {
  const adoptedCss = (sheets) => {
    const out = [];
    let list = [];
    try { list = Array.from(sheets || []); } catch (e) { list = []; }
    for (const sh of list) {
      try {
        const rules = sh && sh.cssRules ? Array.from(sh.cssRules) : [];
        const text = rules.map((r) => r.cssText).join("\\n");
        if (text.trim()) out.push(text);
      } catch (e) {
        // 跨域样式表读不到 cssRules，跳过（不阻塞其它样式）
      }
    }
    return out.join("\\n");
  };
  const cloneDeep = (node) => {
    if (!node) return null;
    // 文本/注释/其它节点直接克隆（保持原样）
    if (node.nodeType !== 1) return node.cloneNode(true);
    const el = node.cloneNode(false);
    let tag = "";
    try { tag = (node.tagName || "").toUpperCase(); } catch (e) { tag = ""; }
    if (tag === "TEMPLATE" && node.content) {
      for (const c of Array.from(node.content.childNodes)) {
        const cc = cloneDeep(c);
        if (cc) el.content.appendChild(cc);
      }
    }
    for (const c of Array.from(node.childNodes)) {
      const cc = cloneDeep(c);
      if (cc) el.appendChild(cc);
    }
    let sr = null;
    try { sr = node.shadowRoot || null; } catch (e) { sr = null; }
    if (sr) {
      const tpl = document.createElement("template");
      tpl.setAttribute("shadowrootmode", "open");
      if (sr.delegatesFocus) tpl.setAttribute("shadowrootdelegatesfocus", "");
      const css = adoptedCss(sr.adoptedStyleSheets);
      if (css.trim()) {
        const st = document.createElement("style");
        st.textContent = css;
        tpl.content.appendChild(st);
      }
      for (const c of Array.from(sr.childNodes)) {
        const cc = cloneDeep(c);
        if (cc) tpl.content.appendChild(cc);
      }
      el.appendChild(tpl);
    }
    return el;
  };
  const clone = cloneDeep(document.documentElement);
  const docCss = adoptedCss(document.adoptedStyleSheets);
  if (docCss.trim() && clone) {
    const head = clone.querySelector ? clone.querySelector("head") : null;
    if (head) {
      const st = document.createElement("style");
      st.textContent = docCss;
      head.appendChild(st);
    }
  }
  const dt = document.doctype;
  let dtStr = "<!DOCTYPE html>\\n";
  if (dt) dtStr = "<!DOCTYPE " + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : "") + (dt.systemId ? ' "' + dt.systemId + '"' : "") + ">\\n";
  return dtStr + (clone ? clone.outerHTML : "");
})()`;

/** 序列化当前页面（含 open Shadow DOM / adoptedStyleSheets 的声明式模板） */
export async function serializeDocumentWithShadowDom(page: Page): Promise<string> {
  return (await page.evaluate(SERIALIZE_DOCUMENT_SCRIPT)) as string;
}