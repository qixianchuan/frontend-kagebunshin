/**
 * 工作台结果屏与交付屏渲染（第 140 轮从 app.js 按屏拆出，原生 JS 无构建步骤）。
 *
 * 只负责 S4 结果页 / 交付页的 DOM 填充：评分徽章、内容完整性门禁、镜像副本摘要
 * （含第 135 轮 byteBudget 预算卡片）、产物清单、截图对照（review）与页内静态检查。
 * 对外只暴露 window.KageResult = { render }，由 app.js 在 S4 时调用；
 * 约束与 app.js 一致：所有服务端文本一律走 textContent，不拼 innerHTML。
 */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  /** 当前渲染的任务：showPageChecks 的异步回包据此判断是否已切走任务（原 app.js 的 state.current） */
  var currentJob = null;

  /** 静态检查的字段清单，与 core/src/verify/page-checks.ts 保持一致 */
  var PAGE_CHECK_KEYS = ["anchors", "missing", "otherLinks", "images", "broken", "forms", "buttons", "sourceForms", "sourceButtons"];

  /** 建节点并设置文本：所有服务端文本一律走 textContent，不拼 innerHTML */
  function el(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text !== undefined && text !== null) d.textContent = String(text);
    return d;
  }

  /** 第 135 轮：字节数人类可读格式（B/KB/MB/GB，保留 1 位小数） */
  function fmtBytes(n) {
    if (typeof n !== "number" || !isFinite(n) || n < 0) return "—";
    if (n < 1024) return Math.round(n) + " B";
    var units = ["KB", "MB", "GB"];
    var v = n;
    var i = -1;
    do {
      v = v / 1024;
      i++;
    } while (v >= 1024 && i < units.length - 1);
    return v.toFixed(1) + " " + units[i];
  }

  function gradeClass(grade) {
    if (grade === "优秀" || grade === "高") return "hi";
    if (grade === "可用" || grade === "需修" || grade === "中") return "mid";
    return "lo";
  }

  function renderScore(job) {
    var row = $("score-row");
    row.replaceChildren();
    var s = job.score;
    if (!s) return;
    // 口径必须自解释：模拟试用里 5 个数字并列、没有 tooltip
    // （`docs/86` P1），用户分不清「整页像素分」和「视觉相似度」，
    // 也不知道「综合」怎么来的。这里改名 + 补 title，并把算不出来的分项**隐藏**
    // 而不是显示成「—」（恒为横杠的数字只会让人以为在加载）。
    var pct = function (v) { return (Math.round(v * 1000) / 10).toFixed(1); };
    var gateFailed = job.gate && job.gate.pass === false;
    var items = [
      {
        n: s.total,
        l: "综合评分",
        grade: gateFailed ? "未通过" : s.grade,
        cls: gateFailed ? "lo" : gradeClass(s.grade),
        title: gateFailed
          ? "内容完整性门禁未通过（缺字/缺图）：分数不能作为可交付依据"
          : "视觉 × 0.4 + 结构 × 0.3（交互/代码质量两项 MVP 未实现，权重自动归一化 → 视觉≈57%、结构≈43%）",
      },
      // s.pixel 已经是 0~100 的百分制；pct() 只用于 0~1 的 visual/structure
      ...(s.pixel == null ? [] : [{ n: s.pixel, l: "整页像素一致度", cls: "", title: "整页截图逐像素比对，未按区域加权" }]),
      { n: pct(s.visual), raw: s.visual, weighted: true, l: "分区加权分", cls: "", title: "按分区差异率加权后合成，越靠上权重越高" },
      { n: s.structure == null ? "—" : pct(s.structure), raw: s.structure, weighted: true, l: "结构相似度", cls: "", title: "DOM 结构与布局的还原程度" },
    ];
    // 内容保真度只在真算过时出现（npm run fidelity 那条链才产出）
    if (s.fidelity != null) items.push({ n: pct(s.fidelity), l: "内容保真度", cls: "", title: "文字/图片/SVG 等内容的留存率" });
    // 比较界面上实际显示的分数。相同分值不做标记，分项高低也不等于扣分权重。
    var weighted = items.filter(function (it) { return it.weighted && typeof it.raw === "number"; });
    if (weighted.length === 2 && weighted[0].n !== weighted[1].n) {
      weighted[Number(weighted[0].n) < Number(weighted[1].n) ? 0 : 1].short = true;
    }
    items.forEach(function (it) {
      var d = document.createElement("div");
      d.className = "score-badge " + (it.cls || "");
      if (it.title) d.title = it.title;
      // 等级做成一枚角标：比塞进标签括号里更容易扫读。
      if (it.grade) d.appendChild(el("span", "grade", it.grade));
      if (it.short) d.appendChild(el("span", "short-mark", "分项较低"));
      d.appendChild(el("div", "n", it.n));
      d.appendChild(el("div", "l", it.l));
      row.appendChild(d);
    });
  }

  function renderGate(job) {
    var box = $("gate-box");
    var g = job.gate;
    if (!g) { box.hidden = true; return; }
    box.hidden = false;
    box.className = "gate-box " + (g.pass ? "pass" : "fail");
    box.replaceChildren();
    box.appendChild(el("strong", null, g.pass ? "内容完整性门禁：通过" : "内容完整性门禁：未通过"));
    if (g.pass) {
      box.appendChild(el("span", null, job.mode === "archive" ? "资源、字体、图片与画面一致性均通过检查" : "文字、图片、SVG 与资源引用均通过检查"));
      return;
    }
    var list = document.createElement("ul");
    (g.failures || []).slice(0, 6).forEach(function (f) { list.appendChild(el("li", null, f)); });
    box.appendChild(list);
  }

  function renderArchiveSummary(job) {
    var box = $("archive-summary");
    var a = job.archive;
    box.replaceChildren();
    if (!a) return;
    box.appendChild(el("h2", null, "镜像副本信息"));
    var cards = document.createElement("div");
    cards.className = "cards";
    var m = a.mirror;
    var rows = [
      ["页面数", a.pages == null ? 1 : a.pages],
      ["资源成功", a.assetsOk],
      ["资源失败", a.assetsFail],
      ["超过上限跳过", a.assetsSkipped],
      ["页面引用总数", a.totalRefs],
      ["引用下载失败", a.failedDownload],
      ["锚点本地化", a.anchorsLocalized + " / " + a.anchors],
      ["入口主视口画面相似度", m && m.verified && Number.isFinite(m.pixelSimilarity) ? m.pixelSimilarity + "%" : "—"],
      ["文字内容相似度", m && m.contentSimilarity != null ? m.contentSimilarity + "%" : "—"],
      ["画面校验页", m && m.pagesChecked != null ? m.pagesPassed + " / " + m.pagesChecked : "—"],
      ["视口校验（通过 / 总数）", m && Number.isInteger(m.viewportsPassed) && Number.isInteger(m.viewportsChecked) ? m.viewportsPassed + " / " + m.viewportsChecked : "—"],
      ["未本地化依赖", m && m.remoteDeps != null ? m.remoteDeps : "—"],
      ["破图 / 图片", m ? m.brokenImages + " / " + m.images : "—"],
      ["字体失败", m ? m.fontErrors : "—"],
      ["本地请求失败", m ? m.localFailedRequests : "—"],
    ];
    if (a.byteBudget) {
      var bb = a.byteBudget;
      rows.push(["归档预算", fmtBytes(bb.usedBytes) + " / " + fmtBytes(bb.limit) + (bb.usedBytes > bb.limit ? "（已超出）" : "")]);
      rows.push(["预算跳过", "截图 " + bb.skippedShots + " · 子页 " + bb.skippedPages + " · 资源 " + bb.skippedResources]);
    }
    // 第 142 轮：任务设置了按类型资源配额时，把生效的配置回显在摘要里（中文类型名与高级选项一致）
    if (job.maxAssetsByType) {
      var typeLabels = { image: "图片", font: "字体", style: "样式", script: "脚本", media: "媒体", other: "其他" };
      var quotaParts = [];
      ["image", "font", "style", "script", "media", "other"].forEach(function (t) {
        var n = job.maxAssetsByType[t];
        if (typeof n === "number") quotaParts.push(typeLabels[t] + " " + n);
      });
      if (quotaParts.length) rows.push(["类型配额", quotaParts.join(" · ")]);
    }
    rows.forEach(function (pair) {
      var c = document.createElement("div");
      c.className = "card";
      c.appendChild(el("div", "k", pair[0]));
      c.appendChild(el("div", "v", String(pair[1])));
      cards.appendChild(c);
    });
    box.appendChild(cards);
    if (Array.isArray(a.unverifiedPages) && a.unverifiedPages.length) {
      var missing = document.createElement("ul");
      missing.className = "warn";
      a.unverifiedPages.forEach(function (page) {
        missing.appendChild(el("li", null, "未完成校验：" + page));
      });
      box.appendChild(missing);
    }
    if (a.warnings && a.warnings.length) {
      var ul = document.createElement("ul");
      ul.className = "warn";
      a.warnings.slice(0, 6).forEach(function (w) { ul.appendChild(el("li", null, w)); });
      box.appendChild(ul);
    }
  }

  function renderArtifacts(job) {
    var a = $("artifacts");
    a.replaceChildren();
    var files = job.artifacts || {};
    var base = "/files/" + encodeURIComponent(job.id) + "/";
    var entry = files.html || "";
    var isArchive = job.mode === "archive";
    renderGate(job);
    $("score-row").hidden = isArchive;
    $("score-scope").hidden = isArchive;
    $("page-checks-sec").hidden = isArchive;
    $("review-sec").hidden = isArchive;
    $("archive-summary").hidden = !isArchive;
    if (isArchive) {
      renderArchiveSummary(job);
      $("entry-guide-text").textContent = "下载 ZIP 解压后，用本地 HTTP 服务打开";
      $("entry-tip").textContent = "（镜像副本已冻结脚本，请通过本地 HTTP 服务预览，避免 file:// 路径问题）。";
    } else {
      $("entry-guide-text").textContent = "完整解压 ZIP 后，打开";
      $("entry-tip").textContent = "请保留样式和素材目录。";
    }
    [$("preview-btn"), $("score-preview")].forEach(function (btn) {
      btn.hidden = !entry;
      if (entry) btn.href = base + entry;
      else btn.removeAttribute("href");
    });
    $("entry-file").textContent = entry.replace(/^out\//, "");
    $("entry-guide").hidden = !entry;
    $("download-btn").href = "/api/jobs/" + encodeURIComponent(job.id) + "/download";
    $("handoff-shot").closest("figure").hidden = !entry || isArchive;
    if (entry && !isArchive) $("handoff-shot").src = base + "out/render.png";
    else $("handoff-shot").removeAttribute("src");
    $("handoff-score").textContent = isArchive
      ? (job.gate ? (job.gate.pass ? "镜像副本 · 完整性通过" : "镜像副本 · 完整性未通过") : "镜像副本")
      : (job.score ? job.score.total + " · " + (job.gate && job.gate.pass === false ? "未通过完整性" : job.score.grade) : "");
    $("handoff-url").textContent = job.url || "";
    if (!isArchive) {
      setupReview(base, files);
      showPageChecks(job, files.report && base + files.report);
    }
    if (!job.artifacts) return;

    var rows = isArchive
      ? [["HTML", files.html], ["镜像元信息", files.meta], ["镜像差异图", files.diffPng]]
      : [["HTML", job.artifacts.html], ["CSS", job.artifacts.css], ["还原度报告", job.artifacts.report], ["差异热力图", job.artifacts.diffPng]];
    rows.forEach(function (r) {
      if (!r[1]) return;
      var d = document.createElement("div");
      d.appendChild(document.createTextNode(r[0] + "："));
      var link = el("a", null, r[1]);
      link.target = "_blank";
      link.rel = "noopener";
      link.href = "/files/" + job.id + "/" + r[1];
      d.appendChild(link);
      a.appendChild(d);
    });
  }

  var wipe = $("wipe");
  var wipeRange = $("wipe-range");
  var viewButtons = document.querySelectorAll(".view-modes button");
  var shots = { original: $("img-orig"), render: $("img-render"), diff: $("img-diff") };
  var viewHints = {
    split: "左侧原站，右侧分身。左右拖动分隔线，上下滚动查看长页。",
    original: "原站截图",
    render: "分身截图",
    diff: "差异图已反色显示，亮色标出像素差异。"
  };
  var chosenView = null;

  function updateReview() {
    var ready = {};
    var pending = false;
    Object.keys(shots).forEach(function (key) {
      var img = shots[key];
      if (img.hasAttribute("src") && !img.complete) pending = true;
      ready[key] = img.hasAttribute("src") && img.complete && img.naturalWidth > 0;
      img.hidden = !ready[key];
    });
    ready.split = ready.original && ready.render;
    // 加载顺序不能抢走用户主动选中的视图。缺图时仍允许查看其余截图。
    var view = [chosenView, "split", "render", "original", "diff"].find(function (key) { return ready[key]; });
    viewButtons.forEach(function (btn) {
      btn.disabled = !ready[btn.dataset.view];
      btn.setAttribute("aria-pressed", String(btn.dataset.view === view));
    });
    wipe.hidden = !view;
    wipe.dataset.view = view || "none";
    $("reset-view").disabled = !view;
    var text = view ? viewHints[view] : "截图不可用，可继续查看交付文件。";
    if (pending) text = "正在加载截图…";
    else if (view && (!ready.split || !ready.diff)) text += " 部分截图不可用。";
    $("review-msg").textContent = text;
  }

  /** 与 core 侧 page-checks 同口径：先严格校验再展示，旧报告一律显示暂无记录。 */
  function checkNumbers(c) {
    return c && typeof c === "object" && PAGE_CHECK_KEYS.every(function (k) {
      return Number.isSafeInteger(c[k]) && c[k] >= 0;
    }) && c.missing <= c.anchors && c.broken <= c.images;
  }

  async function showPageChecks(job, path) {
    var box = $("page-checks");
    var unknown = "暂无检查记录，可重新生成或打开预览核对。";
    box.textContent = path ? "正在读取评分时的检查记录…" : unknown;
    if (!path) return;
    try {
      var response = await fetch(path, { signal: AbortSignal.timeout(8000), cache: "no-store" });
      if (!response.ok) throw new Error("report");
      var report = await response.json();
      var c = report.pageChecks;
      if (currentJob !== job) return;
      if (!checkNumbers(c)) {
        box.textContent = unknown;
        return;
      }
      box.replaceChildren();
      function item(text, warn) { box.appendChild(el("span", warn ? "attention" : null, text)); }
      // 关键文字存在性：源站标题文字丢失时单独提醒（旧报告没有该字段时不显示）
      if (report.keyText && Number.isSafeInteger(report.keyText.total) && Number.isSafeInteger(report.keyText.missing)) {
        if (report.keyText.missing > 0) {
          var names = (report.keyText.missingItems || []).map(function (m) { return "「" + m.text + "」"; }).join("、");
          item("关键标题 " + report.keyText.total + " 处，产物缺少 " + report.keyText.missing + " 处" + (names ? "：" + names : ""), true);
        } else item("关键标题 " + report.keyText.total + " 处均在产物中", false);
      }
      if (c.missing) item("页内链接 " + c.anchors + " 个，缺少目标 " + c.missing + " 个", true);
      else item("页内链接 " + c.anchors + " 个，目标齐全", false);
      if (c.broken) item("图片 " + c.images + " 张，未加载 " + c.broken + " 张", true);
      else item("图片 " + c.images + " 张，全部加载", false);
      if (c.otherLinks) item("其他链接 " + c.otherLinks + " 个，未访问", false);
      item("表单（采集 → 产物）" + c.sourceForms + " → " + c.forms, c.sourceForms > c.forms);
      item("按钮（采集 → 产物）" + c.sourceButtons + " → " + c.buttons, c.sourceButtons > c.buttons);
    } catch (error) {
      if (currentJob === job) box.textContent = "检查报告读取失败，仍可预览或下载。";
    }
  }

  function setupReview(base, files) {
    chosenView = null;
    wipe.scrollTop = 0;
    wipeRange.value = "50";
    wipe.style.setProperty("--x", "50%");
    wipe.classList.remove("is-touched");
    var paths = { original: files.shots && files.shots[0], render: files.html && "out/render.png", diff: files.diffPng };
    Object.keys(shots).forEach(function (key) {
      var img = shots[key];
      img.onload = img.onerror = updateReview;
      if (paths[key]) img.src = base + paths[key];
      else img.removeAttribute("src");
    });
    updateReview();
  }
  viewButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      chosenView = btn.dataset.view;
      updateReview();
    });
  });
  wipeRange.addEventListener("input", function () {
    wipe.style.setProperty("--x", wipeRange.value + "%");
    wipe.classList.add("is-touched");
  });
  $("reset-view").addEventListener("click", function () { wipe.scrollTop = 0; });

  // 交付页预览：产物缺失时收起整块，不留一个破图
  var handoffShot = $("handoff-shot");
  if (handoffShot) {
    handoffShot.addEventListener("error", function () {
      var fig = handoffShot.closest(".handoff-preview");
      if (fig) fig.hidden = true;
    });
  }


  /** S4 入口：app.js 在终态 S4 调用（原 render() 里的 4 行内联逻辑） */
  function renderResult(job) {
    currentJob = job;
    if ($("result-title")) $("result-title").textContent = job.mode === "archive" ? "镜像影分身" : "分身评分";
    if (job.mode !== "archive") renderScore(job);
    renderArtifacts(job);
  }

  window.KageResult = { render: renderResult };
})();
