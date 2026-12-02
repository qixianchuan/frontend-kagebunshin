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

  function showScreen(n) {
    for (var i = 1; i <= 5; i++) $("screen-" + i).hidden = i !== n;
    var steps = document.querySelectorAll(".step");
    for (var j = 0; j < steps.length; j++) {
      var s = steps[j];
      var n2 = Number(s.getAttribute("data-step"));
      s.classList.toggle("active", n2 === n);
      s.classList.toggle("done", n2 < n);
      s.classList.toggle("skipped", n2 === 3 && state.skippedScreen3);
    }
  }

  function progressPct(status) {
    var i = STATUS_ORDER.indexOf(status);
    if (status === "FAILED") return 100;
    if (i < 0) return 0;
    return Math.round((i / (STATUS_ORDER.length - 1)) * 100);
  }

  function renderSteps(job) {
    var ul = $("step-log");
    ul.replaceChildren();
    (job.steps || []).forEach(function (s) {
      var li = document.createElement("li");
      var name = s.step === "capture" ? "采集页面" : s.step === "build" ? "生成分身" : "比对还原度";
      var tail = s.ok === undefined ? "进行中…" : s.ok ? "✓ " + (s.ms || 0) + "ms" : "✗ " + (s.detail || "失败");
      li.appendChild(el("span", null, name));
      li.appendChild(el("span", s.ok === false ? "bad" : "ok", tail));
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
    var cards = [
      { k: "状态", v: job.message || "—" },
      { k: "页面类型", v: job.singlePage ? "单屏页" : "多屏页" },
    ];
    cards.forEach(function (c) {
      var d = document.createElement("div");
      d.className = "card";
      d.appendChild(el("div", "k", c.k));
      var v = el("div", "v", c.v);
      v.style.fontSize = "15px";
      d.appendChild(v);
      box.appendChild(d);
    });
  }

  function gradeClass(grade) {
    if (grade === "优秀" || grade === "高") return "hi";
    if (grade === "需修" || grade === "中") return "mid";
    return "lo";
  }

  function renderScore(job) {
    var row = $("score-row");
    row.replaceChildren();
    var s = job.score;
    if (!s) return;
    var items = [
      { n: s.total, l: "综合评分（" + s.grade + "）", cls: gradeClass(s.grade) },
      { n: s.pixel, l: "整页像素分", cls: "" },
      { n: Math.round(s.visual * 1000) / 10, l: "视觉相似度", cls: "" },
      { n: s.structure == null ? "—" : Math.round(s.structure * 1000) / 10, l: "结构相似度", cls: "" },
      { n: s.fidelity == null ? "—" : Math.round(s.fidelity * 1000) / 10, l: "内容保真度", cls: "" },
    ];
    items.forEach(function (it) {
      var d = document.createElement("div");
      d.className = "score-badge " + (it.cls || "");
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

  /** 主渲染：根据后端状态决定显示哪一屏、填什么内容 */
  function render(job) {
    state.current = job;
    $("progress-fill").style.width = progressPct(job.status) + "%";
    $("progress-msg").textContent = job.message || "—";
    $("progress-title").textContent =
      job.status === "S1" ? "正在采集…" : job.status === "S3" ? "正在生成…" : job.status === "S0" ? "排队中…" : job.status === "FAILED" ? "出错了" : "处理中…";

    renderSteps(job);
    renderFailure(job);

    if (job.singlePage) {
      state.skippedScreen3 = true;
    }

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
    showScreen(1);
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

  showScreen(1);
})();
