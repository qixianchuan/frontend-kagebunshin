/**
 * 折叠区域的切换逻辑。
 *
 * 只有显式标记才算触发器：元素同时带 `id`、`aria-controls`，且 `aria-expanded`
 * 是合法布尔值。不推断 CSS :hover / :focus，无为标记元素生成任何脚本。
 *
 * 限制：产物是绝对定位的静态复刻，面板插入/移除可能影响兄弟元素位置；
 * 这里只切换面板自身的可见性，不重排布局。
 */
export interface ToggleSpec {
  /** 触发元素 id（仅用于判定是否有显式标记；脚本走事件委托，不依赖它） */
  id: string;
  /** 被控制面板的 id（aria-controls 的值） */
  controls: string;
}

/** `aria-expanded` 是合法布尔值且有 id 与 `aria-controls` 时才认。 */
export function toggleOf(node: { domId?: string; ariaControls?: string; ariaExpanded?: string }): ToggleSpec | null {
  const id = node.domId;
  const controls = node.ariaControls;
  if (!id || !controls || /\s/.test(controls)) return null;
  if (node.ariaExpanded !== "true" && node.ariaExpanded !== "false") return null;
  return { id, controls };
}

/**
 * 产物端脚本：对点击做事件委托，命中带 `aria-controls` 的元素就切换对应面板。
 *
 * 为什么用 display 而不是 hidden 属性：产物是绝对定位复刻，很多容器带 `display`
 * 声明，`hidden`（UA 样式 display:none）会被作者样式覆盖，收起根本不生效。
 * 状态判据也只取面板自身可见性——源站的 aria-expanded 只是初值。
 */
export function renderToggleScript(specs: ToggleSpec[]): string {
  if (specs.length === 0) return "";
  return `<script>document.addEventListener("click",function(ev){var t=ev.target;if(!t||!t.closest)return;var btn=t.closest("[aria-controls]");if(!btn)return;var box=document.getElementById(btn.getAttribute("aria-controls"));if(!box)return;
var on=box.style.display!=="none";box.style.display=on?"none":"block";btn.setAttribute("aria-expanded",on?"false":"true")});</script>`;
}
