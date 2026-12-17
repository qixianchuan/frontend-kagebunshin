/**
 * 工作台「对比两次镜像」面板（第 128 轮从 app.js 拆出，原生 JS 无构建）。
 *
 * 仅依赖 DOM id：compare / compare-a / compare-b / compare-run / compare-ignore /
 * compare-error / compare-result，以及后端 GET /api/compare 与 /api/jobs。
 * 通过 window.KageCompare = { render(jobs), init() } 暴露给 app.js 调用：
 *  - app.js 拉取 /api/jobs 后调用 render(jobs) 更新候选与默认选择；
 *  - init() 在脚本加载时绑定按钮、恢复 localStorage 中上次的忽略规则。
 * 所有服务端文本一律走 textContent（不拼 innerHTML）。
 */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  /** 建节点并设置文本：所有服务端文本一律走 textContent，不拼 innerHTML */
  function el(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text !== undefined && text !== null) d.textContent = String(text);
    return d;
  }

  /** 跨日任务显示日期（与 app.js recentTime 口径一致，独立副本避免跨文件全局耦合） */
  function recentTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var today = new Date();
    var two = function (v) { return String(v).padStart(2, "0"); };
    if (d.toDateString() === today.toDateString()) return two(d.getHours()) + ":" + two(d.getMinutes());
    return (d.getFullYear() === today.getFullYear() ? "" : d.getFullYear() + "/") + two(d.getMonth() + 1) + "/" + two(d.getDate());
  }
  /** 第 126 轮：首屏任务对比面板——仅列出已完成（S4）的镜像任务，至少两个时显示 */
  var compareBusy = false;
  function renderCompare(jobs) {
    var panel = $("compare");
    var selA = $("compare-a");
    var selB = $("compare-b");
    if (!panel || !selA || !selB) return;
    var done = (jobs || []).filter(function (j) {
      return j.status === "S4" && (j.mode || "archive") === "archive";
    });
    done.sort(function (a, b) { return (b.updatedAt || "").localeCompare(a.updatedAt || ""); });
    if (done.length < 2) { panel.hidden = true; return; }
    panel.hidden = false;
    // 用户正在挑选时不重建 option，避免焦点/展开状态丢失
    if (selA.contains(document.activeElement) || selB.contains(document.activeElement)) return;
    var keepA = selA.value;
    var keepB = selB.value;
    function fill(sel) {
      sel.replaceChildren();
      done.forEach(function (j) {
        var o = document.createElement("option");
        o.value = j.id;
        o.textContent = (j.url || j.id) + " · " + recentTime(j.updatedAt);
        sel.appendChild(o);
      });
    }
    function has(id) { return done.some(function (j) { return j.id === id; }); }
    fill(selA);
    selA.value = has(keepA) ? keepA : done[1].id;
    fill(selB);
    selB.value = has(keepB) ? keepB : done[0].id;
  }

  function comparePct(v) {
    return typeof v === "number" ? (v >= 99.95 && v <= 100 ? "100%" : v.toFixed(1) + "%") : "不可比";
  }

  function renderCompareResult(r) {
    var box = $("compare-result");
    box.replaceChildren();
    box.hidden = false;
    var s = r.summary || {};
    var head = el("div", "compare-summary " + (s.changed ? "changed" : "same"));
    head.appendChild(el("strong", "", s.changed ? "检测到变化" : "未检测到变化"));
    head.appendChild(el("span", "", "页面新增 " + (s.pagesAdded || []).length + " · 删除 " + (s.pagesRemoved || []).length +
      " · 变化 " + (s.pagesChanged || []).length + "（视觉变化 " + (s.pagesVisualChanged || []).length + "）"));
    box.appendChild(head);
    var metrics = el("div", "compare-metrics");
    metrics.appendChild(el("span", "", "入口文字相似度：" + comparePct(s.entryTextSimilarity)));
    metrics.appendChild(el("span", "", "入口画面相似度：" + (s.entryVisual ? comparePct(s.entryVisual.similarity) : "无")));
    metrics.appendChild(el("span", "", "资源：新增 " + (s.assetsAdded || []).length + " / 删除 " + (s.assetsRemoved || []).length +
      " / 改动 " + (s.assetsChanged || []).length + " / 状态变化 " + (s.assetStatusChanged || []).length +
      (s.assetsIgnored ? "（已忽略 " + s.assetsIgnored + "）" : "")));
    box.appendChild(metrics);

    var pages = r.pages || [];
    if (pages.length) {
      var ul = el("ul", "compare-pages");
      pages.forEach(function (p) {
        var li = el("li", "compare-page");
        var label = p.status === "added" ? "新增" : p.status === "removed" ? "删除" : p.status === "changed" ? "变化" : "无变化";
        li.appendChild(el("span", "compare-tag " + p.status, label));
        li.appendChild(el("span", "compare-url", p.url || p.key || p.htmlRel || ""));
        var bits = [];
        if (p.titleChanged) bits.push("标题变化");
        if (typeof p.textSimilarity === "number") bits.push("文字 " + comparePct(p.textSimilarity));
        else if (p.status !== "added" && p.status !== "removed") bits.push("文字不可比");
        if (p.visual) bits.push("主画面 " + comparePct(p.visual.similarity));
        if (p.extraVisuals && p.extraVisuals.length) {
          bits.push("额外视口 " + p.extraVisuals.map(function (v) {
            return v.width + "px " + comparePct(v.visual.similarity) + (v.visualChanged ? "（变化）" : "");
          }).join("、"));
        }
        if (p.htmlChanged) bits.push("HTML 变化");
        if (bits.length) li.appendChild(el("span", "compare-bits", bits.join(" · ")));
        if (p.htmlChange) {
          var det = el("details", "compare-html");
          det.appendChild(el("summary", "", "查看 HTML 首个差异片段（偏移 " + p.htmlChange.offset + "，替换 " +
            p.htmlChange.removedLength + " → " + p.htmlChange.addedLength + " 字符）"));
          det.appendChild(el("div", "compare-diff-before", "改前：" + p.htmlChange.before));
          det.appendChild(el("div", "compare-diff-after", "改后：" + p.htmlChange.after));
          li.appendChild(det);
        }
        ul.appendChild(li);
      });
      box.appendChild(ul);
    } else {
      box.appendChild(el("p", "compare-missing", "两侧都没有页面记录。"));
    }
    if (s.entryMissingSamples && s.entryMissingSamples.length) {
      box.appendChild(el("p", "compare-missing", "新版缺失示例：" + s.entryMissingSamples.slice(0, 3).join(" / ")));
    }
    var changedAssets = []
      .concat((s.assetsAdded || []).map(function (u) { return "新增 " + u; }))
      .concat((s.assetsRemoved || []).map(function (u) { return "删除 " + u; }))
      .concat((s.assetsChanged || []).map(function (u) { return "改动 " + u; }))
      .concat((s.assetStatusChanged || []).map(function (u) { return "状态变化 " + u; }));
    if (changedAssets.length) {
      var ad = el("details", "compare-assets");
      ad.appendChild(el("summary", "", "查看资源变化（" + changedAssets.length + " 项）"));
      var aul = el("ul", "");
      changedAssets.slice(0, 30).forEach(function (text) { aul.appendChild(el("li", "", text)); });
      if (changedAssets.length > 30) aul.appendChild(el("li", "", "…其余 " + (changedAssets.length - 30) + " 项见 CLI/JSON 输出"));
      ad.appendChild(aul);
      box.appendChild(ad);
    }
  }

  function runCompare() {
    var a = $("compare-a").value;
    var b = $("compare-b").value;
    var err = $("compare-error");
    var box = $("compare-result");
    var btn = $("compare-run");
    if (!a || !b) return;
    if (a === b) {
      err.textContent = "请选择两个不同的任务（旧任务 A 与新任务 B）。";
      err.hidden = false;
      return;
    }
    if (compareBusy) return;
    compareBusy = true;
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = "对比中…";
    var ignoreEl = $("compare-ignore");
    var ignore = ignoreEl ? ignoreEl.value.trim() : "";
    try { localStorage.setItem("kage.compare.ignore", ignore); } catch (e) { /* 隐私模式忽略 */ }
    fetch("/api/compare?a=" + encodeURIComponent(a) + "&b=" + encodeURIComponent(b) +
      (ignore ? "&ignore=" + encodeURIComponent(ignore) : ""))
      .then(function (r) {
        return r.json().then(function (d) { return { ok: r.ok, data: d }; });
      })
      .then(function (x) {
        if (!x.ok) throw new Error((x.data && x.data.error) || "对比失败");
        renderCompareResult(x.data);
      })
      .catch(function (e) {
        err.textContent = e && e.message ? e.message : "对比失败，请稍后重试。";
        err.hidden = false;
        box.hidden = true;
      })
      .then(function () {
        compareBusy = false;
        btn.disabled = false;
        btn.textContent = "开始对比";
      });
  }
  var initialized = false;
  function init() {
    if (initialized) return;
    initialized = true;
    var runBtn = $("compare-run");
    if (runBtn) runBtn.addEventListener("click", runCompare);
    var ignoreEl = $("compare-ignore");
    if (ignoreEl) {
      try {
        var savedIgnore = localStorage.getItem("kage.compare.ignore");
        if (savedIgnore) ignoreEl.value = savedIgnore;
      } catch (e) { /* 隐私模式忽略 */ }
    }
  }

  window.KageCompare = { render: renderCompare, init: init };
  init();
})();
