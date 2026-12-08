/**
 * 静态产物的页面级健康判定；不要求克隆产物改变源站布局。
 * 横向溢出只作为诊断项，页内锚点失效作为功能缺陷。
 */
export function healthViewportsForKind(kind) {
  const viewports = {
    out: [{ width: 1440, height: 900, label: "桌面 1440×900" }],
    "out-mobile": [
      { width: 375, height: 812, label: "移动 375×812" },
      { width: 320, height: 640, label: "窄屏 320×640" },
    ],
    site: [
      { width: 1440, height: 900, label: "桌面 1440×900" },
      { width: 1024, height: 768, label: "平板 1024×768" },
      { width: 768, height: 1024, label: "平板 768×1024" },
      { width: 390, height: 844, label: "移动 390×844" },
      { width: 320, height: 640, label: "窄屏 320×640" },
    ],
  };
  return viewports[kind] ?? viewports.out;
}

export function analyzePageHealth({ scrollWidth, clientWidth, anchors = [], targets = [] }) {
  const targetSet = new Set(targets.filter((value) => typeof value === "string" && value.length > 0));
  const brokenAnchors = [];

  for (const href of anchors) {
    if (typeof href !== "string" || !href.startsWith("#") || href.length <= 1) continue;
    let id;
    try {
      id = decodeURIComponent(href.slice(1));
    } catch {
      brokenAnchors.push(href);
      continue;
    }
    if (!targetSet.has(id)) brokenAnchors.push(href);
  }

  const horizontalOverflow =
    Number.isFinite(scrollWidth) &&
    Number.isFinite(clientWidth) &&
    scrollWidth > clientWidth + 1;

  return { horizontalOverflow, brokenAnchors };
}
