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
    ul.innerHTML = "";
    (job.steps || []).forEach(function (s) {
      var li = document.createElement("li");
      var name = s.step === "capture" ? "采集页面" : s.step === "build" ? "生成分身" : "比对还原度";
      var tail = s.ok === undefined ? "进行中…" : s.ok ? "✓ " + (s.ms || 0) + "ms" : "✗ " + (s.detail || "失败");
      li.innerHTML = "<span>" + name + "</span><span class='" + (s.ok === false ? "bad" : "ok") + "'>" + tail + "</span>";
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
    box.innerHTML = "";
    var cards = [
      { k: "状态", v: job.message || "—" },
      { k: "页面类型", v: job.singlePage ? "单屏页" : "多屏页" },
    ];
    cards.forEach(function (c) {
      var d = document.createElement("div");
      d.className = "card";
      d.innerHTML = "<div class='k'>" + c.k + "</div><div class='v' style='font-size:15px'>" + c.v + "</div>";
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
    row.innerHTML = "";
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
      d.innerHTML = "<div class='n'>" + it.n + "</div><div class='l'>" + it.l + "</div>";
      row.appendChild(d);
    });
  }

  function renderArtifacts(job) {
    var a = $("artifacts");
    a.innerHTML = "";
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
      d.innerHTML = r[0] + "：<a target='_blank' rel='noopener' href='/files/" + job.id + "/" + r[1] + "'>" + r[1] + "</a>";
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

    if (job.status === "S4") {
      // 完成后再展示下载屏（用户点「下一步」）
    }
  }

  function startSse(jobId) {
    if (state.es) state.es.close();
    var es = new EventSource("/api/jobs/" + jobId + "/events");
    state.es = es;
    es.addEventListener("job", function (ev) {
      var job = JSON.parse(ev.data);
      render(job);
    });
    es.onerror = function () {
      // EventSource 会自动重连并带 Last-Event-ID；这里只在控制台提示
      console.warn("[sse] 连接中断，正在自动重连…");
    };
  }

  // ---------------- 交互绑定 ----------------

  $("url-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var url = $("url-input").value.trim();
    var err = $("url-error");
    err.hidden = true;
    $("start-btn").disabled = true;
    try {
      var res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: url }),
      });
      var body = await res.json();
      if (!res.ok) {
        err.hidden = false;
        err.textContent = body.error || "启动失败";
        $("start-btn").disabled = false;
        return;
      }
      state.jobId = body.id;
      state.skippedScreen3 = false;
      showScreen(2);
      startSse(body.id);
    } catch (ex) {
      err.hidden = false;
      err.textContent = "网络错误：" + ex.message;
      $("start-btn").disabled = false;
    }
  });

  $("to-generate").addEventListener("click", function () { showScreen(2); });
  $("to-download").addEventListener("click", function () {
    showScreen(5);
    if (state.current) renderArtifacts(state.current);
  });
  $("new-job").addEventListener("click", function () {
    if (state.es) state.es.close();
    state = { jobId: null, current: null, es: null, skippedScreen3: false };
    $("url-input").value = "";
    $("start-btn").disabled = false;
    $("step-log").innerHTML = "";
    showScreen(1);
  });
  $("act-retry").addEventListener("click", function () {
    if (state.jobId) {
      showScreen(2);
      startSse(state.jobId);
    }
  });
  $("act-fallback").addEventListener("click", function () {
    // 出路 2 的通用兜底：回到输入屏，让用户换 URL
    $("new-job").click();
  });

  showScreen(1);
})();
