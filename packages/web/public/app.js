/**
 * 工作台前端逻辑（原生 JS，无构建步骤）。
 *
 * 设计原则：
 * 1. **状态只从后端来**：前端不自己推算「该到哪一步」，一切以 SSE 推来的
 *    JobState.status 为准。避免前后端各算一套导致撕裂。
 * 2. **断线能续**：SSE 用 Last-Event-ID 增量拉取（浏览器 EventSource 自动带）。
 * 3. **单屏跳过**：后端给 singlePage=true 时，屏 3（采集报告）标记 skipped 并直接进 4。
 * 4. **按屏拆分**：S4 结果屏/交付屏渲染在 result.js（window.KageResult），本文件只管状态机、SSE、提交与首屏。
 */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };

  var STATUS_ORDER = ["S0", "S1", "S2", "S3", "S4"];
  /** 第 142 轮：按类型配额输入框的 6 个类型（与 core 的 RESOURCE_TYPES 一致，对应 #quota-<type>） */
  var TYPE_QUOTA_FIELDS = ["image", "font", "style", "script", "media", "other"];
  var state = { jobId: null, current: null, es: null, skippedScreen3: false };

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
    if (job.status === "S4" && window.KageResult) window.KageResult.render(job);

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
    var budgetTotal = $("budget-total");
    var budgetAssets = $("budget-assets");
    if (budgetTotal) budgetTotal.disabled = pending;
    if (budgetAssets) budgetAssets.disabled = pending;
    var limitPages = $("limit-pages");
    var limitAssets = $("limit-assets");
    if (limitPages) limitPages.disabled = pending;
    if (limitAssets) limitAssets.disabled = pending;
    // 第 142 轮：按类型配额的 6 个输入同样在提交期间禁用
    TYPE_QUOTA_FIELDS.forEach(function (t) {
      var q = $("quota-" + t);
      if (q) q.disabled = pending;
    });
    Array.prototype.forEach.call(document.querySelectorAll('input[name="job-mode"]'), function (r) { r.disabled = pending; });
  }

  /** 第 137 轮：把「MB」输入框读成字节；空/0/非法都返回 undefined（= 用服务端配置） */
  function budgetBytes(id) {
    var el = $(id);
    if (!el) return undefined;
    var raw = String(el.value || "").trim();
    if (!raw) return undefined;
    var mb = Number(raw);
    if (!isFinite(mb) || mb <= 0) return undefined;
    var bytes = Math.round(mb * 1024 * 1024);
    return bytes > 0 ? bytes : undefined;
  }

  /** 第 139 轮：把「最多页数 / 资源上限」读成正整数；空/0/非法/越界都返回 undefined（= 用服务端配置） */
  function limitInt(id, max) {
    var el = $(id);
    if (!el) return undefined;
    var raw = String(el.value || "").trim();
    if (!raw) return undefined;
    var n = Number(raw);
    if (!isFinite(n) || n <= 0 || n > max || Math.floor(n) !== n) return undefined;
    return n;
  }

  /**
   * 第 142 轮：读「按类型配额」6 个输入框（#quota-image … #quota-other）。
   * 复用 limitInt（空 / 0 / 非法 / 越界一律忽略，等价于不限该类）；一个有效值都没有时返回
   * undefined——调用方据此不发送 maxAssetsByType 字段（而不是发空对象）。
   */
  function typeQuotas() {
    var out = null;
    for (var i = 0; i < TYPE_QUOTA_FIELDS.length; i++) {
      var t = TYPE_QUOTA_FIELDS[i];
      var n = limitInt("quota-" + t, 5000);
      if (n !== undefined) {
        if (!out) out = {};
        out[t] = n;
      }
    }
    return out === null ? undefined : out;
  }

  function restoreInputs(job) {
    var mode = job.mode === "archive" ? "archive" : "rebuild";
    var radio = document.querySelector('input[name="job-mode"][value="' + mode + '"]');
    if (radio) radio.checked = true;
    $("budget-total").value = job.maxArchiveBytes ? job.maxArchiveBytes / 1048576 : "";
    $("budget-assets").value = job.maxTotalBytes ? job.maxTotalBytes / 1048576 : "";
    $("limit-pages").value = job.maxPages || "";
    $("limit-assets").value = job.assetLimit || "";
    TYPE_QUOTA_FIELDS.forEach(function (type) {
      $("quota-" + type).value = (job.maxAssetsByType || {})[type] || "";
    });
  }

  /** 提交任务（表单与「重试」共用） */
  function submitJob(url, mode, retryJob) {
    if ($("start-btn").disabled) return;
    var err = $("url-error");
    clearUrlError();
    var picked = document.querySelector('input[name="job-mode"]:checked');
    var chosen = mode || (picked && picked.value) || "archive";
    var payload = { url: url, mode: chosen };
    if (retryJob) {
      // 只复制原任务显式覆盖项，字节值不经过 MB 往返换算。
      ["maxArchiveBytes", "maxTotalBytes", "maxPages", "assetLimit", "maxAssetsByType"].forEach(function (key) {
        if (retryJob[key] !== undefined) payload[key] = retryJob[key];
      });
    } else if (chosen === "archive") {
      // 高级选项在表单外，浏览器不会随 URL 提交自动校验。
      ["budget-total", "budget-assets"].forEach(function (id) {
        var field = $(id);
        var bytes = Math.round(field.valueAsNumber * 1024 * 1024);
        field.setCustomValidity(field.valueAsNumber > 0 && (!Number.isSafeInteger(bytes) || bytes < 1)
          ? "预算换算后必须在 1 字节与安全整数上限之间" : "");
      });
      var invalid = document.querySelector("#adv-box input:invalid");
      if (invalid) {
        $("adv-box").open = true;
        invalid.focus();
        invalid.reportValidity();
        return;
      }
      applyArchiveOptions(payload);
    }
    opening++;
    $("recent-error").hidden = true;
    setSubmitting(true);
    var signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
    return postJob(url, payload, signal, err);
  }

  function applyArchiveOptions(payload) {
    var budgetArchive = budgetBytes("budget-total");
    var budgetAssets = budgetBytes("budget-assets");
    var maxPages = limitInt("limit-pages", 50);
    var assetLimit = limitInt("limit-assets", 5000);
    var typeQuota = typeQuotas();
    if (budgetArchive !== undefined) payload.maxArchiveBytes = budgetArchive;
    if (budgetAssets !== undefined) payload.maxTotalBytes = budgetAssets;
    if (maxPages !== undefined) payload.maxPages = maxPages;
    if (assetLimit !== undefined) payload.assetLimit = assetLimit;
    if (typeQuota !== undefined) payload.maxAssetsByType = typeQuota;
  }

  function postJob(url, payload, signal, err) {
    return fetch("/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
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

  /** 首屏的最近任务列表：只列终态任务，最多 5 条 */
  function renderRecent() {
    fetch("/api/jobs")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (window.KageCompare) window.KageCompare.render(d.jobs || []);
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
      restoreInputs(job);
      backToInput(job.url || "");
    } else {
      restoreInputs(job);
      submitJob(job.url, job.mode || "rebuild", job);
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
      var button = this;
      var signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
      fetch("/api/jobs/" + encodeURIComponent(job.id) + "/cancel", { method: "POST", signal: signal })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
        })
        .catch(function () {
          // 终态或已收到取消确认时，不让迟到的网络错误重新打开按钮。
          var current = state.current;
          if (state.jobId !== job.id || !current || current.id !== job.id || current.status === "S4" ||
              current.status === "FAILED" || current.message === "正在取消…") return;
          button.disabled = false;
          button.textContent = "取消任务";
          $("progress-msg").textContent = "取消请求失败，请重试或核对任务状态";
        });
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
