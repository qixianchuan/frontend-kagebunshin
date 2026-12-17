/**
 * 工作台前端逻辑（原生 JS，无构建步骤）。
 *
 * 设计原则：
 * 1. **状态只从后端来**：前端不自己推算「该到哪一步」，一切以 SSE 推来的
 *    JobState.status 为准。避免前后端各算一套导致撕裂。
 * 2. **断线能续**：SSE 用 Last-Event-ID 增量拉取（浏览器 EventSource 自动带）。
 * 3. **单屏跳过**：后端给 singlePage=true 时，屏 3（采集报告）标记 skipped 并直接进 4。
 */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  var STATUS_ORDER = ["S0", "S1", "S2", "S3", "S4"];
  var state = { jobId: null, current: null, es: null, skippedScreen3: false };
  /** 静态检查的字段清单，与 core/src/verify/page-checks.ts 保持一致 */
  var PAGE_CHECK_KEYS = ["anchors", "missing", "otherLinks", "images", "broken", "forms", "buttons", "sourceForms", "sourceButtons"];

  /** 建节点并设置文本：所有服务端文本一律走 textContent，不拼 innerHTML */
  function el(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text !== undefined && text !== null) d.textContent = String(text);
    return d;
  }

  /** 跨日任务显示日期，避免把上周记录误认为今天。 */
  function recentTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var today = new Date();
    var two = function (v) { return String(v).padStart(2, "0"); };
    if (d.toDateString() === today.toDateString()) return two(d.getHours()) + ":" + two(d.getMinutes());
    return (d.getFullYear() === today.getFullYear() ? "" : d.getFullYear() + "/") + two(d.getMonth() + 1) + "/" + two(d.getDate());
  }

  /** 把 Sx 映射到「第几屏」 */
  function screenOf(status) {
    switch (status) {
      case "S0": return 2;
      case "S1": return 2;
      case "S2": return 3;
      case "S3": return 2; // 生成中仍显示进度屏
      case "S4": return 4;
      case "FAILED": return 2;
      default: return 1;
    }
  }

  var lastScreen = null;

  function showScreen(n) {
    for (var i = 1; i <= 5; i++) $("screen-" + i).hidden = i !== n;
    // 换屏时回到顶部：SSE 每推一次都会调 showScreen，只有真正换屏才滚，
    // 否则用户正在读的评分卡会被反复拽回页首。
    if (lastScreen !== null && lastScreen !== n) {
      var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
    }
    lastScreen = n;
    var steps = document.querySelectorAll(".step");
    for (var j = 0; j < steps.length; j++) {
      var s = steps[j];
      var n2 = Number(s.getAttribute("data-step"));
      s.classList.toggle("active", n2 === n);
      if (n2 === n) s.setAttribute("aria-current", "step");
      else s.removeAttribute("aria-current");
      s.setAttribute("aria-label", s.querySelector("span").textContent);
      s.classList.toggle("done", n2 < n);
      s.classList.toggle("skipped", n2 === 3 && state.skippedScreen3);
    }
  }

  function progressPct(job) {
    // 失败时不能停在 100%：满格进度条在视觉上等于「跑完了」（docs/86 模拟试用 P1）。
    // 仅统计成功步骤，并配红色进度条；异常重复步骤也不能使失败进度达到 100%。
    if (job.status === "FAILED") {
      var done = (job.steps || []).filter(function (s) { return s.ok === true; }).length;
      var totalSteps = job.mode === "archive" ? 2 : 3;
      return Math.min(99, Math.max(8, Math.round((done / totalSteps) * 100)));
    }
    var i = STATUS_ORDER.indexOf(job.status);
    if (i < 0) return 0;
    return Math.round((i / (STATUS_ORDER.length - 1)) * 100);
  }

  var STAGES = [
    { key: "capture", name: "采集页面" },
    { key: "build", name: "生成分身" },
    { key: "verify", name: "比对还原度" },
  ];
  var ARCHIVE_STAGES = [
    { key: "capture", name: "镜像抓取" },
    { key: "verify", name: "完整性检查" },
  ];

  function renderSteps(job) {
    var ul = $("step-log");
    ul.replaceChildren();
    var byStep = {};
    (job.steps || []).forEach(function (s) { byStep[s.step] = s; });
    // 三个阶段是流水线的固定结构，不是数据：已完成/进行中来自后端 steps，
    // 尚未开始的行只是把「接下来还会做什么」摆出来，不编造耗时或进度。
    var stages = job.mode === "archive" ? ARCHIVE_STAGES : STAGES;
    stages.forEach(function (st) {
      var s = byStep[st.key];
      var cls, tail;
      if (!s) {
        cls = "wait";
        tail = job.status === "FAILED" ? "未执行" : "等待中";
      } else if (s.ok === undefined) {
        cls = "running";
        tail = "进行中…";
      } else if (s.ok) {
        cls = "done";
        tail = "✓ " + (s.ms || 0) + "ms";
      } else {
        cls = "fail";
        tail = "✗ " + (s.detail || "失败");
      }
      var li = document.createElement("li");
      li.className = cls;
      li.appendChild(el("span", null, st.name));
      li.appendChild(el("span", cls === "done" ? "ok" : cls === "fail" ? "bad" : "pending", tail));
      ul.appendChild(li);
    });
  }

  function renderFailure(job) {
    var box = $("failure-box");
    var f = job.failure;
    if (!f) { box.hidden = true; return; }
    box.hidden = false;
    $("failure-reason").textContent = f.reason;
    $("act-retry").textContent = "出路 1：" + f.actionRetry;
    $("act-fallback").textContent = "出路 2：" + f.actionFallback;
  }

  function renderCaptureCards(job) {
    var box = $("capture-cards");
    box.replaceChildren();
    $("capture-url").textContent = job.url || "";
    // 采集耗时从 steps 里取真实值；没有就不显示数字，不编一个「约 X 秒」
    var capMs = 0;
    (job.steps || []).forEach(function (s) {
      if (s.step === "capture" && typeof s.ms === "number") capMs += s.ms;
    });
    var cards = [
      { k: "状态", v: job.message || "—" },
      { k: "页面类型", v: job.singlePage ? "单屏页" : "多屏页" },
      { k: "采集耗时", v: capMs ? (capMs / 1000).toFixed(1) + " s" : "—" },
      { k: "任务 ID", v: job.id || "—", small: true },
    ];
    cards.forEach(function (c) {
      var d = document.createElement("div");
      d.className = "card";
      d.appendChild(el("div", "k", c.k));
      var v = el("div", "v" + (c.small ? " small" : ""), c.v);
      d.appendChild(v);
      box.appendChild(d);
    });
  }

  function gradeClass(grade) {
    if (grade === "优秀" || grade === "高") return "hi";
    if (grade === "可用" || grade === "需修" || grade === "中") return "mid";
    return "lo";
  }

  /**
   * 最近任务行的失败摘要。与 scripts/lib/recent-summary.mjs 逻辑一致（那边有单测）：
   * 前端是零构建的普通脚本，不能 import 模块，所以这里保留一份同步实现。
   */
  var REASON_MAX = 60;
  function shortReason(reason) {
    var flat = String(reason == null ? "" : reason).replace(/\s+/g, " ").trim();
    return flat.length > REASON_MAX ? flat.slice(0, REASON_MAX - 1) + "…" : flat;
  }
  function recentSummary(job) {
    var failed = job.status === "FAILED";
    var label = job.status === "S4" ? "已完成" : failed ? "失败" : (job.status || "");
    if (!failed) return { label: label, reason: "", retryable: false };
    var f = job.failure || {};
    var code = f.code || "";
    return { label: label, reason: f.reason ? shortReason(f.reason) : "", retryable: code !== "" && code.indexOf("CAPTURE_FAILED") !== 0 };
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
    [
      ["页面数", a.pages == null ? 1 : a.pages],
      ["资源成功", a.assetsOk],
      ["资源失败", a.assetsFail],
      ["超过上限跳过", a.assetsSkipped],
      ["页面引用总数", a.totalRefs],
      ["引用下载失败", a.failedDownload],
      ["锚点本地化", a.anchorsLocalized + " / " + a.anchors],
      ["画面相似度", m && m.verified ? m.pixelSimilarity + "%" : "—"],
      ["文字内容相似度", m && m.contentSimilarity != null ? m.contentSimilarity + "%" : "—"],
      ["画面校验页", m && m.pagesChecked != null ? m.pagesPassed + " / " + m.pagesChecked : "—"],
      ["视口校验", m && m.viewportsChecked != null ? m.viewportsPassed + " / " + m.viewportsChecked : "—"],
      ["未本地化依赖", m && m.remoteDeps != null ? m.remoteDeps : "—"],
      ["破图 / 图片", m ? m.brokenImages + " / " + m.images : "—"],
      ["字体失败", m ? m.fontErrors : "—"],
      ["本地请求失败", m ? m.localFailedRequests : "—"],
    ].forEach(function (pair) {
      var c = document.createElement("div");
      c.className = "card";
      c.appendChild(el("div", "k", pair[0]));
      c.appendChild(el("div", "v", String(pair[1])));
      cards.appendChild(c);
    });
    box.appendChild(cards);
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

  /** 运行计时：只在非终态走秒，证明「还在跑」而不是卡死 */
  var elapsedTimer = null;

  function stopElapsed() {
    if (elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  function syncElapsed(job) {
    stopElapsed();
    var node = $("elapsed");
    if (!node) return;
    var t0 = job.createdAt ? new Date(job.createdAt).getTime() : NaN;
    if (isNaN(t0) || job.status === "S4" || job.status === "FAILED") {
      node.textContent = "";
      return;
    }
    var tick = function () {
      node.textContent = "已用时 " + Math.max(0, Math.round((Date.now() - t0) / 1000)) + "s";
    };
    tick();
    elapsedTimer = setInterval(tick, 1000);
  }

  /** 主渲染：根据后端状态决定显示哪一屏、填什么内容 */
  function render(job) {
    state.current = job;
    var pct = progressPct(job);
    $("progress-fill").style.transform = "scaleX(" + pct / 100 + ")";
    $("progress-pct").textContent = String(pct);
    $("progress-track").setAttribute("aria-valuenow", String(pct));
    $("progress-fill").classList.toggle("failed", job.status === "FAILED");
    $("progress-readout").classList.toggle("failed", job.status === "FAILED");
    $("progress-eyebrow").textContent =
      job.status === "FAILED" ? "失败 / Failed" : job.status === "S4" ? "完成 / Done" : "运行 / Running";
    $("progress-msg").textContent = job.message || "—";
    $("job-url").textContent = job.url || "";
    $("scan-url").textContent = job.url || "";
    var canCancel = job.status !== "S4" && job.status !== "FAILED";
    if ($("act-cancel")) {
      $("act-cancel").hidden = !canCancel;
      $("act-cancel").disabled = !canCancel || job.message === "正在取消…";
      $("act-cancel").textContent = job.message === "正在取消…" ? "正在取消…" : "取消任务";
    }
    syncElapsed(job);
    // 失败时收起扫描台：都失败了还在扫，会让人以为任务还在跑
    $("scanner").hidden = job.status === "FAILED";
    $("progress-title").textContent =
      job.status === "S1" ? "正在采集…" : job.status === "S3" ? "正在生成…" : job.status === "S0" ? "排队中…" : job.status === "FAILED" ? "出错了" : "处理中…";
    document.title = (job.status === "S4" ? "评分完成" : job.status === "FAILED" ? "出错了" : "处理中") + " · 分身工作台";

    renderSteps(job);
    renderFailure(job);

    // 每份快照独立决定报告屏状态，历史任务切换时不能继承上一任务的标记。
    state.skippedScreen3 = job.singlePage === true;

    var screen = screenOf(job.status);
    // 单屏站跳过屏 3：状态一旦从 S2 越过（或标记 singlePage），直接去 2/4
    if (job.singlePage && (job.status === "S2" || job.status === "S3")) screen = 2;

    showScreen(screen);

    if (job.status === "S2" && !job.singlePage) renderCaptureCards(job);
    if (job.status === "S4") {
      if ($("result-title")) $("result-title").textContent = job.mode === "archive" ? "镜像影分身" : "分身评分";
      if (job.mode !== "archive") renderScore(job);
      renderArtifacts(job);
    }

    // 终态后主动关闭：EventSource 的自动重连在部分浏览器/网络下会形成重连风暴，
    // 任务已经结束，没有必要保持订阅。
    if (job.status === "S4" || job.status === "FAILED") closeSse();
  }

  function closeSse() {
    if (state.es) {
      try { state.es.close(); } catch (e) { /* 已关闭 */ }
      state.es = null;
    }
  }

  function startSse(jobId) {
    closeSse();
    var es = new EventSource("/api/jobs/" + jobId + "/events");
    state.es = es;
    es.addEventListener("job", function (ev) {
      var job;
      try { job = JSON.parse(ev.data); } catch (e) { return; }
      render(job);
    });
    es.onerror = function () {
      // EventSource 会自动重连并带 Last-Event-ID；这里只在控制台提示
      console.warn("[sse] 连接中断，正在自动重连…");
    };
  }

  /** 回到输入屏；url 传值则保留，方便用户改一个字符后重试 */
  function backToInput(url) {
    closeSse();
    stopElapsed();
    showScreen(1);
    document.title = "分身工作台 · 前端影分身之术";
    $("url-input").value = url || "";
    clearUrlError();
    $("failure-box").hidden = true;
    $("start-btn").disabled = false;
    $("url-input").focus();
  }

  $("flip-stage").addEventListener("click", function () {
    var source = $("stage").classList.toggle("show-source");
    $("stage-name").textContent = source ? "原站" : "静态分身";
    this.querySelector("span").textContent = source ? "查看分身" : "查看原站";
  });

  function setSubmitting(pending) {
    $("url-form").setAttribute("aria-busy", String(pending));
    $("start-btn").querySelector("span").textContent = pending ? "正在提交…" : "开始生成";
    $("start-btn").disabled = $("use-example").disabled = pending;
    $("act-retry").disabled = $("act-fallback").disabled = pending;
    $("url-input").readOnly = pending;
    Array.prototype.forEach.call(document.querySelectorAll('input[name="job-mode"]'), function (r) { r.disabled = pending; });
  }

  /** 提交任务（表单与「重试」共用） */
  function submitJob(url, mode) {
    if ($("start-btn").disabled) return;
    var err = $("url-error");
    clearUrlError();
    opening++;
    $("recent-error").hidden = true;
    setSubmitting(true);
    var picked = document.querySelector('input[name="job-mode"]:checked');
    var chosen = mode || (picked && picked.value) || "archive";
    var signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
    return fetch("/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: url, mode: chosen }),
      signal: signal,
    })
      .then(function (res) {
        return res.json().then(function (body) { return { res: res, body: body }; });
      })
      .then(function (x) {
        if (!x.res.ok) {
          if ($("screen-1").hidden) backToInput(url);
          err.hidden = false;
          err.textContent = x.body.error || "启动失败";
          if (x.res.status === 400) $("url-input").setAttribute("aria-invalid", "true");
          return false;
        }
        state.jobId = x.body.id;
        state.skippedScreen3 = false;
        showScreen(2);
        startSse(x.body.id);
        return true;
      })
      .catch(function (ex) {
        if ($("screen-1").hidden) backToInput(url);
        err.hidden = false;
        err.textContent = ex && ex.name === "TimeoutError"
          ? "请求超时：本地服务可能未响应"
          : "网络错误：" + ((ex && ex.message) || ex);
        return false;
      })
      .finally(function () { setSubmitting(false); });
  }

  // 多次点选或转去提交新任务时，旧响应不能把页面切回上一个任务。
  var opening = 0;
  function openJob(id) {
    if ($("start-btn").disabled) return;
    var request = ++opening;
    var error = $("recent-error");
    error.hidden = true;
    return fetch("/api/jobs/" + encodeURIComponent(id))
      .then(function (r) {
        if (r.status === 404) return null;
        if (!r.ok) throw new Error("无法读取任务");
        return r.json();
      })
      .then(function (job) {
        if (request !== opening) return;
        if (!job || job.id !== id) {
          error.textContent = "找不到这条记录，请用原网址重新生成。";
          error.hidden = false;
          return;
        }
        state.jobId = job.id;
        render(job);
        if (job.status !== "S4" && job.status !== "FAILED") startSse(job.id);
      })
      .catch(function () {
        if (request !== opening) return;
        error.textContent = "暂时无法打开任务，请检查本地服务后再次选择。";
        error.hidden = false;
      });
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

  /** 首屏的最近任务列表：只列终态任务，最多 5 条 */
  function renderRecent() {
    fetch("/api/jobs")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        renderCompare(d.jobs || []);
        var done = (d.jobs || []).filter(function (j) {
          return j.status === "S4" || j.status === "FAILED";
        });
        done.sort(function (a, b) { return (b.updatedAt || "").localeCompare(a.updatedAt || ""); });
        var list = done.slice(0, 5);
        var ul = $("recent-list");
        // 列表定时刷新时不替换正在操作的按钮，保留键盘焦点。
        if (ul.contains(document.activeElement)) return;
        ul.replaceChildren();
        if (!list.length) { $("recent").hidden = true; return; }
        list.forEach(function (j) {
          var li = document.createElement("li");
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "recent-item";
          var summary = recentSummary(j);
          btn.appendChild(el("span", j.status === "S4" ? "ok" : "bad", summary.label));
          btn.appendChild(el("span", "recent-url", j.url || j.id));
          // 失败原因直接显示在行内：只有一个「失败」标签时，用户必须点进去才知道为什么失败。
          if (summary.reason) {
            var why = el("span", "recent-reason", summary.reason);
            why.title = summary.reason;
            btn.appendChild(why);
          }
          if (summary.retryable) btn.appendChild(el("span", "recent-retry", "可重试"));
          if (j.updatedAt) {
            var updated = el("time", "recent-time", recentTime(j.updatedAt));
            updated.dateTime = j.updatedAt;
            updated.title = new Date(j.updatedAt).toLocaleString();
            btn.appendChild(updated);
          }
          if (j.gate && j.gate.pass === false) btn.appendChild(el("span", "recent-score", "完整性未通过"));
          else if (j.mode === "archive") btn.appendChild(el("span", "recent-score", "镜像"));
          else if (j.score) btn.appendChild(el("span", "recent-score", String(j.score.total)));
          btn.addEventListener("click", function () { openJob(j.id); });
          li.appendChild(btn);
          ul.appendChild(li);
        });
        $("recent").hidden = false;
      })
      .catch(function () {});
  }

  // ---------------- 交互绑定 ----------------

  function clearUrlError() {
    $("url-error").hidden = true;
    $("url-input").removeAttribute("aria-invalid");
  }
  $("url-input").addEventListener("input", clearUrlError);
  $("use-example").addEventListener("click", function () {
    var input = $("url-input");
    input.value = "https://example.com";
    clearUrlError();
    input.focus();
    input.select();
  });
  $("url-form").addEventListener("submit", function (e) {
    e.preventDefault();
    submitJob($("url-input").value.trim());
  });
  if ($("compare-run")) $("compare-run").addEventListener("click", runCompare);
  if ($("compare-ignore")) {
    try {
      var savedIgnore = localStorage.getItem("kage.compare.ignore");
      if (savedIgnore) $("compare-ignore").value = savedIgnore;
    } catch (e) { /* 隐私模式忽略 */ }
  }

  $("to-generate").addEventListener("click", function () { showScreen(2); });
  $("to-download").addEventListener("click", function () {
    showScreen(5);
    $("download-btn").focus({ preventScroll: true });
  });
  $("back-score").addEventListener("click", function () {
    showScreen(4);
    $("to-download").focus({ preventScroll: true });
  });
  $("new-job").addEventListener("click", function () {
    state = { jobId: null, current: null, es: null, skippedScreen3: false };
    $("step-log").replaceChildren();
    var archiveOpt = document.querySelector('input[name="job-mode"][value="archive"]');
    if (archiveOpt) archiveOpt.checked = true;
    backToInput("");
  });
  $("act-retry").addEventListener("click", function () {
    var job = state.current;
    if (!job) return;
    var code = (job.failure && job.failure.code) || "";
    // 采集失败：URL 本身可能有问题，回输入页保留 URL 让用户改；
    // 其它阶段：采集数据/URL 没问题，直接重跑一次
    if (code.indexOf("CAPTURE_FAILED") === 0 || !job.url) {
      backToInput(job.url || "");
    } else {
      submitJob(job.url, job.mode || "rebuild");
    }
  });
  $("act-fallback").addEventListener("click", function () {
    // 通用兜底：回到输入屏换一个页面（与后端 actionFallback 文案一致）
    $("new-job").click();
  });
  if ($("act-cancel")) {
    $("act-cancel").addEventListener("click", function () {
      var job = state.current;
      if (!job || !job.id) return;
      this.disabled = true;
      this.textContent = "正在取消…";
      fetch("/api/jobs/" + encodeURIComponent(job.id) + "/cancel", { method: "POST" }).catch(function () {
        /* SSE 会推送最终状态；失败时由用户再次点击重试 */
      });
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
      if (state.current !== job) return;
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
      if (state.current === job) box.textContent = "检查报告读取失败，仍可预览或下载。";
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

  showScreen(1);
  // 刷新后不该只剩空白首屏：把服务端还记着的终态任务列出来
  renderRecent();
  // 任务进入终态后刷新列表（回到首屏时能看到刚做完的那一次）
  setInterval(function () {
    if (!$("screen-1").hidden) renderRecent();
  }, 5000);
})();
