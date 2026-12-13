import { describe, expect, it } from "vitest";
import { toggleOf, renderToggleScript } from "../src/codegen/toggle";

describe("折叠切换 · 只认显式标记", () => {
  it("aria-expanded 合法且有 id + aria-controls 才认定", () => {
    expect(toggleOf({ domId: "m", ariaControls: "menu", ariaExpanded: "true" })).toEqual({ id: "m", controls: "menu" });
    expect(toggleOf({ domId: "m", ariaControls: "menu", ariaExpanded: "false" })).toEqual({ id: "m", controls: "menu" });
  });

  it("缺 id、缺 controls、非法 expanded、controls 带空格都不认定", () => {
    expect(toggleOf({ ariaControls: "menu", ariaExpanded: "true" })).toBeNull();
    expect(toggleOf({ domId: "m", ariaExpanded: "true" })).toBeNull();
    expect(toggleOf({ domId: "m", ariaControls: "menu", ariaExpanded: "mixed" })).toBeNull();
    expect(toggleOf({ domId: "m", ariaControls: "a b", ariaExpanded: "true" })).toBeNull();
  });

  it("无标记时不生成脚本", () => {
    expect(renderToggleScript([])).toBe("");
  });

  it("脚本语法合法，事件委托到 [aria-controls]，只切换面板可见性与 aria-expanded", () => {
    const html = renderToggleScript([{ id: "btn", controls: "panel" }]);
    expect(() => new Function(html.replace(/<\/?script>/g, ""))).not.toThrow();
    expect(html).toContain('document.addEventListener("click"');
    expect(html).toContain('closest("[aria-controls]")');
    expect(html).toContain("getElementById(");
    expect(html).toContain("aria-expanded");
    expect(html).toContain("box.style.display");
    expect(html).not.toContain("http");
    expect(html.endsWith("</script>")).toBe(true);
  });
});
