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

  /** 建节点并设置文本：所有服务端文本一律走 textContent，不拼 innerHTML */
  function el(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text !== undefined && text !== null) d.textContent = String(text);
    return d;
  }

  /** ISO 时间 → HH:MM（最近任务列表用，本地时区） */
  function hhmm(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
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
      s.classList.toggle("done", n2 < n);
      s.classList.toggle("skipped", n2 === 3 && state.skippedScreen3);
    }
  }

  function progressPct(job) {
    // 失败时不能停在 100%：满格进度条在视觉上等于「跑完了」（docs/86 模拟试用 P1）。
    // 仅统计成功步骤，并配红色进度条；异常重复步骤也不能使失败进度达到 100%。
    if (job.status === "FAILED") {
      var done = (job.steps || []).filter(function (s) { return s.ok === true; }).length;
      return Math.min(99, Math.max(8, Math.round((done / 3) * 100)));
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

  function renderSteps(job) {
    var ul = $("step-log");
    ul.replaceChildren();
    var byStep = {};
    (job.steps || []).forEach(function (s) { byStep[s.step] = s; });
    // 三个阶段是流水线的固定结构，不是数据：已完成/进行中来自后端 steps，
    // 尚未开始的两行只是把「接下来还会做什么」摆出来，不编造耗时或进度。
    STAGES.forEach(function (st) {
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
    var items = [
      {
        n: s.total,
        l: "综合评分",
        grade: s.grade,
        cls: gradeClass(s.grade),
        title: "视觉 × 0.4 + 结构 × 0.3（交互/代码质量两项 MVP 未实现，权重自动归一化 → 视觉≈57%、结构≈43%）",
      },
      // s.pixel 已经是 0~100 的百分制；pct() 只用于 0~1 的 visual/structure
      ...(s.pixel == null ? [] : [{ n: s.pixel, l: "整页像素一致度", cls: "", title: "整页截图逐像素比对，未按区域加权" }]),
      { n: pct(s.visual), l: "分区加权分", cls: "", title: "按分区差异率加权后合成，越靠上权重越高" },
      { n: s.structure == null ? "—" : pct(s.structure), l: "结构相似度", cls: "", title: "DOM 结构与布局的还原程度" },
    ];
    // 内容保真度只在真算过时出现（npm run fidelity 那条链才产出）
    if (s.fidelity != null) items.push({ n: pct(s.fidelity), l: "内容保真度", cls: "", title: "文字/图片/SVG 等内容的留存率" });
    items.forEach(function (it) {
      var d = document.createElement("div");
      d.className = "score-badge " + (it.cls || "");
      if (it.title) d.title = it.title;
      // 等级做成一枚角标：比塞进标签括号里更容易扫读。
      if (it.grade) d.appendChild(el("span", "grade", it.grade));
      d.appendChild(el("div", "n", it.n));
      d.appendChild(el("div", "l", it.l));
      row.appendChild(d);
    });
  }

  function renderArtifacts(job) {
    var a = $("artifacts");
    a.replaceChildren();
    if (!job.artifacts) return;
    if (job.artifacts.html) {
      var link = "/files/" + job.id + "/" + job.artifacts.html;
      $("preview-btn").href = link;
      $("img-render").src = "/files/" + job.id + "/out/render.png";
    }
    $("download-btn").href = "/api/jobs/" + job.id + "/download";
    if (job.artifacts.diffPng) $("img-diff").src = "/files/" + job.id + "/" + job.artifacts.diffPng;
    if (job.artifacts.shots && job.artifacts.shots[0]) $("img-orig").src = "/files/" + job.id + "/" + job.artifacts.shots[0];

    var rows = [
      ["HTML", job.artifacts.html],
      ["CSS", job.artifacts.css],
      ["还原度报告", job.artifacts.report],
      ["差异热力图", job.artifacts.diffPng],
    ];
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
    $("progress-fill").style.width = pct + "%";
    $("progress-pct").textContent = String(pct);
    $("progress-track").setAttribute("aria-valuenow", String(pct));
    $("progress-fill").classList.toggle("failed", job.status === "FAILED");
    $("progress-readout").classList.toggle("failed", job.status === "FAILED");
    $("progress-eyebrow").textContent =
      job.status === "FAILED" ? "失败 / Failed" : job.status === "S4" ? "完成 / Done" : "运行 / Running";
    $("progress-msg").textContent = job.message || "—";
    $("job-url").textContent = job.url || "";
    $("scan-url").textContent = job.url || "";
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
      renderScore(job);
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
    $("url-error").hidden = true;
    $("failure-box").hidden = true;
    $("start-btn").disabled = false;
    $("url-input").focus();
  }

  /** 提交任务（表单与「重试」共用） */
  function submitJob(url) {
    var err = $("url-error");
    err.hidden = true;
    $("start-btn").disabled = true;
    var signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
    return fetch("/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: url }),
      signal: signal,
    })
      .then(function (res) {
        return res.json().then(function (body) { return { res: res, body: body }; });
      })
      .then(function (x) {
        if (!x.res.ok) {
          err.hidden = false;
          err.textContent = x.body.error || "启动失败";
          $("start-btn").disabled = false;
          return false;
        }
        state.jobId = x.body.id;
        state.skippedScreen3 = false;
        showScreen(2);
        startSse(x.body.id);
        return true;
      })
      .catch(function (ex) {
        err.hidden = false;
        err.textContent = ex && ex.name === "TimeoutError"
          ? "请求超时：本地服务可能未响应"
          : "网络错误：" + ((ex && ex.message) || ex);
        $("start-btn").disabled = false;
        return false;
      });
  }

  /** 打开一个已完成/已失败的任务（不改服务端状态，只是把快照画回来） */
  function openJob(id) {
    return fetch("/api/jobs/" + encodeURIComponent(id))
      .then(function (r) { return r.json(); })
      .then(function (job) {
        if (!job || !job.id) {
          $("url-error").hidden = false;
          $("url-error").textContent = "这个任务已经不在服务端内存里了（可能重启过），请重新生成";
          return;
        }
        state.jobId = job.id;
        render(job);
        if (job.status !== "S4" && job.status !== "FAILED") startSse(job.id);
      })
      .catch(function () {});
  }

  /** 首屏的最近任务列表：只列终态任务，最多 5 条 */
  function renderRecent() {
    fetch("/api/jobs")
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var done = (d.jobs || []).filter(function (j) {
          return j.status === "S4" || j.status === "FAILED";
        });
        done.sort(function (a, b) { return (b.updatedAt || "").localeCompare(a.updatedAt || ""); });
        var list = done.slice(0, 5);
        var ul = $("recent-list");
        ul.replaceChildren();
        if (!list.length) { $("recent").hidden = true; return; }
        list.forEach(function (j) {
          var li = document.createElement("li");
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "recent-item";
          btn.appendChild(el("span", j.status === "S4" ? "ok" : "bad", j.status === "S4" ? "已完成" : "失败"));
          btn.appendChild(el("span", "recent-url", j.url || j.id));
          if (j.updatedAt) btn.appendChild(el("span", "recent-time", hhmm(j.updatedAt)));
          if (j.score) btn.appendChild(el("span", "recent-score", String(j.score.total)));
          btn.addEventListener("click", function () { openJob(j.id); });
          li.appendChild(btn);
          ul.appendChild(li);
        });
        $("recent").hidden = false;
      })
      .catch(function () {});
  }

  // ---------------- 交互绑定 ----------------

  $("url-form").addEventListener("submit", function (e) {
    e.preventDefault();
    submitJob($("url-input").value.trim());
  });

  $("to-generate").addEventListener("click", function () { showScreen(2); });
  $("to-download").addEventListener("click", function () {
    showScreen(5);
    if (state.current) renderArtifacts(state.current);
  });
  $("new-job").addEventListener("click", function () {
    state = { jobId: null, current: null, es: null, skippedScreen3: false };
    $("step-log").replaceChildren();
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
      submitJob(job.url);
    }
  });
  $("act-fallback").addEventListener("click", function () {
    // 通用兜底：回到输入屏换一个页面（与后端 actionFallback 文案一致）
    $("new-job").click();
  });

  // 灯箱擦除对比：一个透明 range 覆盖整块，拖动只改 CSS 变量，不重排图片
  var wipe = $("wipe");
  var wipeRange = $("wipe-range");
  if (wipe && wipeRange) {
    wipe.style.setProperty("--x", wipeRange.value + "%");
    wipeRange.addEventListener("input", function () {
      wipe.style.setProperty("--x", wipeRange.value + "%");
      wipe.classList.add("is-touched");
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
