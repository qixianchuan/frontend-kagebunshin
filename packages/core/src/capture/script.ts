/**
 * 注入到页面里执行的采集脚本。
 *
 * 三条硬规则（踩过的坑）：
 * 1. 必须一次性返回整棵树 —— 绝不能在 Node 侧 for 循环 evaluate，3000 次跨进程往返会让单页跑到 5 分钟。
 * 2. rect 用文档坐标（加 scrollX/scrollY），否则整页截图对不上。
 * 3. display:none 的子树整棵剪掉，但要计数，用于判断「漏采」。
 *
 * 因为要传进 page.evaluate，这里必须是自包含的字符串，不能引用外部常量。
 */
export const EXTRACT_SCRIPT = `(() => {
  const PROPS = [
    'display','position','top','right','bottom','left','float','clear','boxSizing',
    'marginTop','marginRight','marginBottom','marginLeft',
    'paddingTop','paddingRight','paddingBottom','paddingLeft',
    'flexDirection','flexWrap','justifyContent','alignItems','alignSelf','flexGrow','flexShrink','flexBasis',
    'gap','rowGap','columnGap','gridTemplateColumns','gridTemplateRows','gridAutoFlow','gridColumn','gridRow',
    'overflowX','overflowY','zIndex',
    'borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth',
    'borderTopStyle','borderRightStyle','borderBottomStyle','borderLeftStyle',
    'borderTopColor','borderRightColor','borderBottomColor','borderLeftColor','borderRadius',
    'backgroundColor','backgroundImage','backgroundSize','backgroundPosition','backgroundRepeat',
    'color','fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing',
    'textAlign','textDecorationLine','textTransform','whiteSpace','wordBreak','textOverflow','verticalAlign',
    'opacity','boxShadow','transform','filter','backdropFilter','mixBlendMode','objectFit','aspectRatio',
    'cursor','pointerEvents','listStyleType','visibility','textShadow','outlineWidth','outlineStyle'
  ];
  const PSEUDO_PROPS = [
    'content','position','top','right','bottom','left','width','height',
    // marginRight / letterSpacing 是 docs/87 补的：python.org 的 “>>>” 是
    // .readmore:before{content:">>>";margin-right:.25em} + .prompt{letter-spacing:-.0625em}。
    // 少了这两条，“>>>” 既挤着正文又在 86.6px 的定宽盒里被 overflow:hidden 裁掉半截字。
    'marginTop','marginRight','marginLeft','paddingTop','paddingLeft','letterSpacing',
    'backgroundColor','backgroundImage','borderRadius','transform','opacity',
    'fontSize','fontFamily','color','lineHeight','zIndex','display'
  ];
  const SKIP_TAGS = {
    SCRIPT:1, STYLE:1, LINK:1, META:1, TITLE:1, HEAD:1, NOSCRIPT:1,
    TEMPLATE:1, BASE:1, COLGROUP:1, COL:1
  };
  // 第 106 轮：SVG 图形与定义元素的属性白名单。
  // computed style 拿不到几何/引用属性（rect 的 width/height、circle 的 r、
  // polygon 的 points、use/gradient 的 href），只能从 DOM attribute 采。
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SVG_ATTRS_BASE = ['id','transform','opacity','fill-rule','clip-rule','stroke-linecap','stroke-linejoin','stroke-dasharray','stroke-opacity','fill-opacity','clip-path','mask','filter','color'];
  const SVG_ATTRS_BY_TAG = {
    rect: ['x','y','width','height','rx','ry','pathLength'],
    circle: ['cx','cy','r','pathLength'],
    ellipse: ['cx','cy','rx','ry','pathLength'],
    line: ['x1','y1','x2','y2','pathLength'],
    polyline: ['points','pathLength'],
    polygon: ['points','pathLength'],
    use: ['href','x','y','width','height'],
    clippath: ['clipPathUnits'],
    mask: ['maskUnits','maskContentUnits','x','y','width','height'],
    symbol: ['viewBox','preserveAspectRatio'],
    pattern: ['x','y','width','height','viewBox','preserveAspectRatio','patternUnits','patternContentUnits'],
    filter: ['filterUnits','x','y','width','height'],
    lineargradient: ['gradientUnits','gradientTransform','x1','y1','x2','y2','spreadMethod','href'],
    radialgradient: ['gradientUnits','gradientTransform','cx','cy','r','fx','fy','fr','spreadMethod','href'],
    stop: ['offset','stop-color','stop-opacity'],
    // viewBox 单独存 node.viewBox（避免与 svgAttrs 重复输出）
    svg: ['preserveAspectRatio']
  };
  const SVG_GRAPHIC_TAGS = { path:1, rect:1, circle:1, ellipse:1, line:1, polyline:1, polygon:1, use:1 };

  const nodes = [];
  const assets = [];
  const risks = [];
  const assetSeen = {};
  let inlineAssets = 0;
  let hidden = 0;
  let idx = -1;

  // 显式折叠按钮的受控面板：即使当前 display:none，也补采其中的内容节点。
  // 规则与生成端 toggleOf 保持一致（按钮有 id、aria-controls 单值、aria-expanded 合法布尔）。
  const toggleTargets = [];
  var toggleButtons = document.querySelectorAll('[aria-controls][aria-expanded]');
  for (var ti = 0; ti < toggleButtons.length; ti++) {
    var tbtn = toggleButtons[ti];
    var tid = tbtn.getAttribute('id');
    var tcontrols = tbtn.getAttribute('aria-controls');
    var texpanded = tbtn.getAttribute('aria-expanded');
    if (!tid || !tcontrols || tcontrols.indexOf(' ') >= 0 || tcontrols.indexOf('\\t') >= 0 || tcontrols.indexOf('\\n') >= 0) continue;
    if (texpanded !== 'true' && texpanded !== 'false') continue;
    if (toggleTargets.indexOf(tcontrols) < 0) toggleTargets.push(tcontrols);
  }

  // flow（混排文字）相关：
  // - elementIndexMap：Element → 它的 node 下标。行内子元素的 idx 在它被 walk 时才分配，
  //   而父节点构建 runs 时（walk 进行中）拿不到后代的 idx，所以先占位、walk 全部结束后回填。
  // - flowPending：收集「需要回填 runs 的容器」，每项 {node, el, slots}
  const elementIndexMap = new Map();
  const flowPending = [];

  // base 可传：CSS 里的 url() 必须相对**样式表**解析，不是页面地址（docs/87）。
  const abs = (u, base) => {
    if (!u) return '';
    try { return new URL(u, base || location.href).href; } catch (e) { return ''; }
  };

  const addAsset = (url, kind) => {
    if (!url) return;
    if (url.indexOf('data:') === 0) { inlineAssets++; return; }
    if (assetSeen[url]) return;
    assetSeen[url] = 1;
    assets.push({ url: url, kind: kind });
  };

  const toKebab = (p) => p.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  const PROPS_K = PROPS.map(toKebab);
  const PSEUDO_K = PSEUDO_PROPS.map(toKebab);

  // top/right/bottom/left 的 0px 是有意义的值（绝对定位），其余 0px 属默认值可丢
  const ZERO_OK = { top: 1, right: 1, bottom: 1, left: 1 };

  // computed style 里这些值等于「没写」，留着只会让 IR 变胖、让生成阶段的模板判断变脏
  const DEFAULT_VAL = {
    'position': 'static',
    'box-sizing': 'content-box',
    'flex-direction': 'row',
    'flex-wrap': 'nowrap',
    'flex-grow': '0',
    'flex-shrink': '1',
    'grid-auto-flow': 'row',
    'grid-template-columns': 'none',
    'grid-template-rows': 'none',
    'justify-content': 'normal',
    'align-items': 'normal',
    'gap': 'normal',
    'row-gap': 'normal',
    'column-gap': 'normal',
    'overflow-x': 'visible',
    'overflow-y': 'visible',
    'background-repeat': 'repeat',
    'background-position': '0% 0%',
    'background-size': 'auto',
    'background-image': 'none',
    'transform': 'none',
    'outline-style': 'none',
    'border-top-style': 'none',
    'border-right-style': 'none',
    'border-bottom-style': 'none',
    'border-left-style': 'none',
    'text-align': 'start',
    'vertical-align': 'baseline',
    'white-space': 'normal',
    'word-break': 'normal',
    'text-transform': 'none',
    'text-decoration-line': 'none',
    'text-overflow': 'clip',
    'pointer-events': 'auto',
    'mix-blend-mode': 'normal',
    'object-fit': 'fill',
    'list-style-type': 'disc',
    'cursor': 'auto',
    'opacity': '1',
    'filter': 'none',
    'backdrop-filter': 'none',
    'text-shadow': 'none',
    'font-style': 'normal',
    'font-weight': '400',
    'clear': 'none',
    'float': 'none'
  };

  const pick = (cs, ks) => {
    const s = {};
    for (let i = 0; i < ks.length; i++) {
      const k = ks[i];
      const v = cs.getPropertyValue(k);
      if (!v) continue;
      if (v === 'auto' || v === 'rgba(0, 0, 0, 0)') continue;
      if (DEFAULT_VAL[k] === v) continue;
      if (v === '0px' && !ZERO_OK[k]) continue;
      s[k] = v;
    }
    // 边框宽度为 0 时，边框颜色/样式只是噪音（四条边都要清，否则左右残留 style 会让
    // 下游误以为「有 style 但 width 缺失」；与 DEFAULT_VAL 的对称性也必须保持）
    if (!s['border-top-width']) { delete s['border-top-color']; delete s['border-top-style']; }
    if (!s['border-right-width']) { delete s['border-right-color']; delete s['border-right-style']; }
    if (!s['border-bottom-width']) { delete s['border-bottom-color']; delete s['border-bottom-style']; }
    if (!s['border-left-width']) { delete s['border-left-color']; delete s['border-left-style']; }
    return s;
  };

  const readPseudo = (el, which) => {
    const cs = getComputedStyle(el, which);
    const content = cs.content;
    // content 为空时伪元素不存在，但它的 background-image 仍可能有效 —— 所以不能在这里 return null 后就丢样式
    const style = pick(cs, PSEUDO_K);
    const hasContent = content && content !== 'none' && content !== 'normal';
    const hasVisual = style['background-image'] || style['background-color'] || style['width'] || style['border-top-width'];
    if (!hasContent && !hasVisual) return null;
    return { content: hasContent ? content.slice(0, 120) : '', style: style };
  };

  /**
   * 判断一个元素是否为「流式容器」（混排文字的处理对象）。
   *
   * 判据（docs/23 §3.5 T1，全部来自实测踩坑）：
   * 1. 自身 display 为 block / list-item（不能是 flex/grid/inline——那些有自己的排版模型）
   * 2. 自身 overflow-x / overflow-y 均为 visible（hidden 会裁掉重排后的溢出）
   * 3. 子孙全是文本节点，或 computed display 以 inline 开头（不用标签白名单）
   * 4. 子孙无 position:absolute/fixed、无 transform、无 float、无 columns
   * 5. 自身 rect 宽 > 0 且有直接文本
   *
   * 返回 true 表示「这个容器的内部可以交还给浏览器文档流排版」。
   *
   * ⚠️ 这段判定与 codegen/layout.ts 的 planFlow 是同一套规则的两份实现：
   * 这里是注入脚本的字符串版（不能 import），那边是 TS 版。用同一组表驱动用例钉住，
   * 防两份漂移（docs/23 §3.5 T2）。
   */
  const isFlowContainer = (el, cs, w, h, directText) => {
    if (w <= 0) return false;
    // 高度必须 > 0（允许 1px 容差）。
    //
    // 为什么必须加：flow 渲染只发 width、不发 height（让内容自然撑开，否则换行被裁）。
    // 但「高度为 0 的折叠菜单」（靠 :hover 展开、初始 h=0）一旦成为 flow 容器，
    // 内容会把 0 高度撑开 → 隐藏的二级菜单全展开 → 布局崩、像素降。
    // 实测 people.com.cn 因此降 0.3 分：11 个 h=0 的导航子菜单被当 flow 容器。
    if (h <= 1) return false;
    if (!directText && !el.textContent) return false;
    var d = cs.display;

    // 代码（inline code / 无 CSS 的 pre>code）：display 可能是 inline/inline-block。
    // 它们同样是「行内多段文字」，值得走 flow（否则行内代码文字会丢）。
    // 注意：普通段落仍只认 block/list-item —— inline 的 <a>/<span> 不该被当容器。
    var wsEarly = cs.whiteSpace || '';
    var isPreWs = wsEarly.indexOf('pre') === 0 || wsEarly === 'break-spaces';
    if (isPreWs) {
      if (d !== 'block' && d !== 'list-item' && d !== 'inline' && d !== 'inline-block') return false;
    } else {
      if (d !== 'block' && d !== 'list-item') return false;
    }
    // ⚠️ inline 的 pre-white-space 元素里，只认 <code>，不认任意 <span>。
    // 实测踩过：放宽到 inline 后，VuePress 里 70 个 white-space:pre 的 span（高亮 token）
    // 全被当流式容器，容器数从 37 暴涨到 110，全是碎片。span 的高亮 token 由父 code
    // 的 flow 内联输出即可，不该自己再当容器。
    if ((d === 'inline' || d === 'inline-block') && el.tagName.toLowerCase() !== 'code') {
      return false;
    }
    if (cs.transform && cs.transform !== 'none') return false;
    if (cs.float && cs.float !== 'none') return false;
    if (cs.columnCount && cs.columnCount !== 'auto') return false;

    // 代码块模式（pre 系 white-space）：<pre>/<code> 的 white-space 是 pre，
    // 且 overflow 通常是 auto（代码块本身可横向滚动）。
    //
    // 为什么单独开一条通道：原判据要求 overflow:visible + 子孙全 inline，
    // 把代码块全排除了 —— 实测 vuejs 内页因此丢了 **470 字**（终端输出/命令片段），
    // 是全页文字缺失的最大单一来源。
    //
    // 代码块的安全性论证：它的内部就是 pre>code>span(高亮 token)，全是文本流，
    // 不存在「绝对定位跑出流」的风险；overflow:auto 也不会裁掉内容（内容在 DOM 里，
    // 只是需要滚动）。所以对 pre 系容器：允许 overflow 非 visible、允许 block 子孙，
    // 但仍禁止 absolute/fixed/transform/float（那些才是真的会跑出流）。
    var isPre = cs.whiteSpace.indexOf('pre') === 0 || cs.whiteSpace === 'break-spaces';

    if (!isPre) {
      // 普通段落：保持原判据（overflow 必须 visible）
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') return false;
    }

    var kids = el.querySelectorAll('*');
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      var kcs = getComputedStyle(k);
      if (kcs.display === 'none') continue;
      if (kcs.position === 'absolute' || kcs.position === 'fixed') return false;
      if (kcs.float && kcs.float !== 'none') return false;
      if (kcs.transform && kcs.transform !== 'none') return false;
      if (kcs.columns && kcs.columnCount && kcs.columnCount !== 'auto') return false;
      // 渐变文字（background-clip:text + 渐变背景）是视觉特效，flow 内联渲染会丢渐变/错位。
      // 这类容器宁可走原绝对定位（保留特效），不冒 flow 的风险。
      if ((kcs.webkitBackgroundClip === 'text' || kcs.backgroundClip === 'text') && kcs.backgroundImage && kcs.backgroundImage !== 'none') return false;
      if (!isPre) {
        // 普通段落：子孙必须是 inline（block 会打断流）
        if (kcs.display.indexOf('inline') !== 0) return false;
      }
      // pre 模式：允许 block 子孙（pre>code 是 block），其余限制已在上面挡住
    }
    return true;
  };

  /** 取一个 Range 的行盒（文档坐标，1 位小数，过滤零面积，截 50 行） */
  const collectLineBoxes = (textNode) => {
    var out = [];
    try {
      var rg = document.createRange();
      rg.selectNodeContents(textNode);
      var rects = rg.getClientRects();
      for (var i = 0; i < rects.length && out.length < 50; i++) {
        var rc = rects[i];
        if (rc.width < 1 || rc.height < 1) continue;
        out.push([
          Math.round((rc.left + window.scrollX) * 10) / 10,
          Math.round((rc.top + window.scrollY) * 10) / 10,
          Math.round(rc.width * 10) / 10,
          Math.round(rc.height * 10) / 10
        ]);
      }
    } catch (e) { /* Range 在脱离文档的节点上会抛错，忽略 */ }
    return out;
  };

  const walk = (el, parent, depth, inheritedToggleHidden) => {
    const tag = el.tagName;
    if (SKIP_TAGS[tag]) return;

    let cs = getComputedStyle(el);
    let restoredDisplay = null;
    let toggleHidden = inheritedToggleHidden === true;
    if (cs.display === 'none') {
      const panelId = el.getAttribute('id');
      if (panelId && toggleTargets.indexOf(panelId) >= 0) {
        // 折叠按钮明确控制该面板：临时展开，采到内容后再恢复原状，截图不受影响。
        restoredDisplay = el.style.display;
        el.style.setProperty('display', 'block', 'important');
        cs = getComputedStyle(el);
        toggleHidden = true;
      } else {
        hidden++;
        return;
      }
    }

    // 自身或祖先 visibility:hidden 的节点：**不采它的文字**。
    //
    // 实测缺陷（本轮修）：折叠菜单/下拉菜单里的项是 visibility:hidden，
    // 采集用 textContent 直接读到了它们 —— vuejs 两站各多出 308 字、56 个节点。
    // 后果：① IR 虚胖；② 产物里渲染出原站根本看不到的文字（保真度审计
    // 报「产物文字 1024/原站 697」正是这个原因）。
    //
    // ⚠️ 只信本节点的 computed visibility，**不要自己再查祖先**。
    //
    // visibility 可继承，但 computed style 已经把继承结果算进去了：
    // - 父 hidden、子未声明 → 子的 computed 就是 'hidden'
    // - 父 hidden、子显式 visible → 子的 computed 是 'visible'（子元素合法覆盖父级）
    // 我第一版额外加了「一路查祖先」的双保险，结果把第二种情况误杀了
    // （实测：父 hidden 内显式 visible 的子元素，本该采集，却被整个跳过）。
    const visuallyHidden = cs.visibility === 'hidden';

    const box = el.getBoundingClientRect();
    const w = Math.round(box.width * 10) / 10;
    const h = Math.round(box.height * 10) / 10;
    // 只取**直接文本子节点**，不能用 textContent。
    // 实测：用 textContent 会让文字量膨胀 4.3 倍（109523 vs 25603 字），
    // 因为 div 容器会把它整棵子树的文字重复算一遍（实测某 div 7285 字，直接文字 0）。
    // 而渲染时父节点与子节点都会输出 node.text，一旦重复就是产物里大段文字叠加。
    let ownText = '';
    for (let ci = 0; ci < el.childNodes.length; ci++) {
      const cn = el.childNodes[ci];
      if (cn && cn.nodeType === 3) ownText += cn.nodeValue || '';
    }
    const directText = ownText.trim();
    const tagLower = tag.toLowerCase();
    const isSvgEl = el.namespaceURI === SVG_NS;
    // 第 106 轮：SVG 元素（defs/clipPath/gradient/stop、引用未定义 symbol 的 use 等）
    // 包围盒常为 0×0，但它们携带几何/引用属性，不在渲染树里也可能被别的节点引用。
    // 不能按「无尺寸无文字」剪掉，否则 use/clipPath/gradient 引用全断。
    if ((w <= 0 || h <= 0) && el.children.length === 0 && !directText && !isSvgEl) { hidden++; return; }

    idx++;
    const myIdx = idx;
    const node = {
      id: 'n' + myIdx,
      parent: parent,
      depth: depth,
      tag: tag.toLowerCase(),
      rect: [
        Math.round((box.left + window.scrollX) * 10) / 10,
        Math.round((box.top + window.scrollY) * 10) / 10,
        w, h
      ],
      style: pick(cs, PROPS_K)
    };

    // 视觉隐藏标记：自身 visibility:hidden（下拉菜单/折叠面板等的初始态）。
    //
    // 为什么必须记：这类节点在 DOM 里、有尺寸，但靠 CSS :hover/:focus 才显示。
    // 采集侧原本只剪 display:none，对 visibility:hidden **既采集又渲染**，
    // 而渲染端 SKIP_STYLE 丢掉了 visibility → 隐藏的菜单内容全被显示出来。
    // 实测 vuejs 内页因此多渲染出 46 个隐藏图标（11×11），像素分只掉一点点，
    // 但那是「原站看不到的东西出现在产物里」—— 是真实缺陷，必须修。
    if (visuallyHidden) node.visHidden = true;

    const cls = el.getAttribute('class');
    if (cls) node.cls = cls.trim().slice(0, 120);
    const role = el.getAttribute('role');
    if (role) node.role = role;
    const idAttr = el.getAttribute('id');
    if (idAttr) node.domId = idAttr.slice(0, 60);
    // 折叠组件的显式标记：只照抄，不推断。产物端据此生成最小切换脚本。
    const controls = el.getAttribute('aria-controls');
    if (controls) node.ariaControls = controls.slice(0, 120);
    const expanded = el.getAttribute('aria-expanded');
    if (expanded === 'true' || expanded === 'false') node.ariaExpanded = expanded;

    // 文字记录策略（保守版，经三轮验证）：
    //
    // 记录条件：自己没有子元素，或子元素**都不含文字**（纯装饰图标场景，
    // 如 span 内含 <i class=icon>、a 内含 <svg>）。这类节点的直接文字
    // 记进 text 是安全的——它们不与任何子文字争位置。
    //
    // **不处理**「文字与内联元素混排」（如 h1 含锚点 a、p 含 code）。
    // 实测两种方案都不可行：
    //   - 记父节点 textContent：父输出整句 + 子元素又定位在原位 → 文字重复叠加
    //   - 用 Range 逐段记 runs 再绝对定位：多行段落被裁（末字丢失）、
    //     行内元素交错处错位，实测差异像素从 239763 涨到 277882（+16%）
    // 这类混排要正确还原需要「按原站的行盒重新排版」，超出当前绝对定位模型的能力。
    // 因此如实留作已知缺口（文字保真度因此停在 ~67%），不引入更差的渲染。
    var childHasText = false;
    for (var ce = 0; ce < el.children.length; ce++) {
      if ((el.children[ce].textContent || '').trim()) { childHasText = true; break; }
    }
    if (directText && !childHasText && !visuallyHidden) node.text = directText.slice(0, 300);

    if (tag === 'IMG') {
      node.src = el.currentSrc || abs(el.getAttribute('src'));
      if (el.getAttribute('srcset')) node.srcset = el.getAttribute('srcset').slice(0, 400);
      if (el.getAttribute('alt')) node.alt = el.getAttribute('alt').slice(0, 200);
      if (node.src) addAsset(node.src, 'image');
      else if (el.getAttribute('src') && el.getAttribute('src').indexOf('data:') === 0) inlineAssets++;
    } else if (tag === 'A' && el.getAttribute('href')) {
      node.href = abs(el.getAttribute('href')).slice(0, 500);
    } else if (tag === 'PATH' || tag === 'path') {
      // d 属性是矢量形状的唯一来源，不记就永远无法还原。
      // 实测 vuejs 内页 103 个 path 因缺 d 全部丢失，logo 与图标归零。
      //
      // ⚠️ 必须同时匹配 'PATH' 与 'path'：element.tagName 对 HTML 元素返回大写，
      // 但对 **SVG 元素返回小写**（实测 path/svg/g 都是小写）。
      // 只写 'PATH' 会导致这条分支永远不执行——这个 bug 我第一次就踩了。
      var d = el.getAttribute('d');
      // 上限从 2000 提到 8000。
      //
      // 实测：element-plus 有一个 path 的 d 长 2974 字符（复杂图标合并路径），
      // 2000 截断后产出的 d 语法不完整（末尾停在 C90.921），浏览器报
      // 报 Unexpected end of attribute，图标画不出来。截断 d 等于得到一个坏路径，
      // 比不放这个 path 更糟（坏路径会渲染成意外的形状或报错）。
      //
      // 8000 的依据：实测全站最长 2974，留 2.7 倍余量；再长的是极罕见的手绘
      // 地图级路径，那种即便截断也只是少一个装饰图形。
      if (d) node.d = d.length <= 8000 ? d : d.slice(0, 8000);
    } else if (tag === 'SVG' || tag === 'svg') {
      var vb = el.getAttribute('viewBox');
      if (vb) node.viewBox = vb.slice(0, 100);
    } else if (tag === 'IFRAME') {
      // iframe 必须记录 src —— 否则产物里只能放个空盒子。
      // 实测 vuejs 页头有一条跨域广告横幅（media.bitterbrains.com），
      // 采集时 iframe 的 rect 是 1440×48，但此前完全没记 src，
      // 产物里是一个空白 div，导致页头横幅整块丢失（该区域差异 97.69%）。
      //
      // 这里只记 src，不去抓它的内部文档：跨域 iframe 访问 contentDocument 会抛
      // SecurityError，同源 iframe 的内部结构则由它自己的子树采集覆盖（walk 会进去）。
      var ifrSrc = el.getAttribute('src');
      if (ifrSrc) node.src = abs(ifrSrc).slice(0, 500);
      // srcdoc 是内联 HTML，体积可能很大；截断会得到坏内容，所以只在较短时保留
      var ifrDoc = el.getAttribute('srcdoc');
      if (ifrDoc && ifrDoc.length <= 4000) node.srcdoc = ifrDoc;
      // allowtransparency / scrolling 影响外观，值得留
      var ifrScroll = el.getAttribute('scrolling');
      if (ifrScroll) node.style['-kage-iframe-scrolling'] = ifrScroll;
    }

    // 第 106 轮：采集 SVG 图形/定义元素属性 + 所有图形元素的 computed fill/stroke。
    // path 的 d 仍单独采集；这里补 rect/circle/polygon/use/defs/gradient/stop。
    if (isSvgEl) {
      var svgA = {};
      var svgKeys = SVG_ATTRS_BASE.concat(SVG_ATTRS_BY_TAG[tagLower] || []);
      for (var ak = 0; ak < svgKeys.length; ak++) {
        var sk = svgKeys[ak];
        var sv = el.getAttribute(sk);
        if (sv === null) continue;
        if (sk === 'href') {
          // 只接受同文档片段引用，挡掉外链与脚本协议
          if (sv.charAt(0) !== '#') continue;
        }
        if (sk === 'id') sv = sv.slice(0, 100);
        else if (sk === 'points') sv = sv.slice(0, 8000);
        else sv = sv.slice(0, 500);
        if (sv !== '') svgA[sk] = sv;
      }
      if ((tagLower === 'use' || tagLower === 'lineargradient' || tagLower === 'radialgradient') && !svgA.href) {
        var xh = el.getAttribute('xlink:href');
        if (xh && xh.charAt(0) === '#' && xh.length <= 500) svgA.href = xh;
      }
      var scs = getComputedStyle(el);
      if (tagLower === 'stop') {
        if (!svgA['stop-color'] && scs.stopColor) svgA['stop-color'] = scs.stopColor;
        if (!svgA['stop-opacity'] && scs.stopOpacity && scs.stopOpacity !== '1') svgA['stop-opacity'] = scs.stopOpacity;
      }
      if (SVG_GRAPHIC_TAGS[tagLower] === 1) {
        if (scs.fill) node.svgFill = scs.fill;
        if (scs.stroke && scs.stroke !== 'none') node.svgStroke = scs.stroke;
        if (scs.strokeWidth && scs.stroke !== 'none') node.svgStrokeWidth = scs.strokeWidth;
        if (!svgA['fill-rule'] && scs.fillRule && scs.fillRule !== 'nonzero') svgA['fill-rule'] = scs.fillRule;
        if (!svgA['clip-rule'] && scs.clipRule && scs.clipRule !== 'nonzero') svgA['clip-rule'] = scs.clipRule;
        if (!svgA['stroke-linecap'] && scs.strokeLinecap && scs.strokeLinecap !== 'butt') svgA['stroke-linecap'] = scs.strokeLinecap;
        if (!svgA['stroke-linejoin'] && scs.strokeLinejoin && scs.strokeLinejoin !== 'miter') svgA['stroke-linejoin'] = scs.strokeLinejoin;
        if (!svgA['stroke-dasharray'] && scs.strokeDasharray && scs.strokeDasharray !== 'none') svgA['stroke-dasharray'] = scs.strokeDasharray;
        if (!svgA['fill-opacity'] && scs.fillOpacity && scs.fillOpacity !== '1') svgA['fill-opacity'] = scs.fillOpacity;
        if (!svgA['stroke-opacity'] && scs.strokeOpacity && scs.strokeOpacity !== '1') svgA['stroke-opacity'] = scs.strokeOpacity;
      }
      if (Object.keys(svgA).length > 0) node.svgAttrs = svgA;
    }

    const bg = cs.backgroundImage;
    if (bg && bg !== 'none') {
      const urls = [];
      const re = /url\\((['"]?)(.*?)\\1\\)/g;
      let m;
      while ((m = re.exec(bg)) !== null) {
        const u = abs(m[2]);
        if (u) { urls.push(u); addAsset(u, 'background'); }
      }
      if (urls.length) node.bg = urls;
    }

    const before = readPseudo(el, '::before');
    const after = readPseudo(el, '::after');
    if (before || after) {
      node.pse = {};
      if (before) node.pse.before = before;
      if (after) node.pse.after = after;
      // 伪元素里的背景图也是素材，必须进清单 —— 否则直译产物会出现静默破图
      for (const p of [before, after]) {
        if (!p) continue;
        const bgImg = p.style['background-image'];
        if (bgImg && bgImg !== 'none') {
          const parts = bgImg.split('url(').slice(1);
          for (const part of parts) {
            const end = part.lastIndexOf(')');
            const inner = end >= 0 ? part.slice(0, end) : part;
            const url = inner.replace(/^['"]/, '').replace(/['"]$/, '');
            const u = abs(url);
            if (u) addAsset(u, 'background');
          }
        }
      }
    }

    if (tag === 'CANVAS') { node.risk = 'canvas'; risks.push({ kind: 'canvas', nodeId: node.id, message: 'Canvas 无法还原内部结构' }); }
    else if (tag === 'IFRAME') { node.risk = 'iframe'; risks.push({ kind: 'iframe', nodeId: node.id, message: 'iframe 内容不跨域采集' }); }
    else if (tag === 'VIDEO') { node.risk = 'video'; risks.push({ kind: 'video', nodeId: node.id, message: '视频以封面图占位' }); }
    else if (tag === 'SVG' && el.children.length > 8) { node.risk = 'svg-inline'; }

    // 记录 Element → node 下标，供父节点的 flow.runs 回填行内子元素 id
    elementIndexMap.set(el, myIdx);

    // 流式容器：构建 runs 占位（行内子元素的 idx 要等它们被 walk 才有，故先占位）
    if (!visuallyHidden && isFlowContainer(el, cs, w, h, directText)) {
      // 每项自带 lines，避免「k:n 不占 lines 位」导致的索引错位（实测踩过）
      var slots = [];      // {k:'t', s, lines} 或 {k:'n', el}
      for (var ci2 = 0; ci2 < el.childNodes.length; ci2++) {
        var cn2 = el.childNodes[ci2];
        if (!cn2) continue;
        if (cn2.nodeType === 3) {
          var tv = cn2.nodeValue || '';
          // 纯空白段：若两侧都是行内元素则无排版意义；但若它位于容器首尾之间的
          // 词间，它其实是有意义的间隔。为保守起见：只跳过「整个容器只有它」的情况，
          // 这里全部保留（保留原始空白，docs/23 §3.4 取舍 3）。
          if (tv.replace(/\\s+/g, '') === '' && tv.length === 0) continue;
          slots.push({ k: 't', s: tv.slice(0, 600), lines: collectLineBoxes(cn2) });
        } else if (cn2.nodeType === 1) {
          slots.push({ k: 'n', el: cn2 });
        }
      }
      // 必须**真的含行内元素引用**（k:'n'）才算混排。
      //
      // 为什么：flow 的全部价值是「文字与行内元素（a/code/span）交错时，用绝对定位矩形
      // 拼不回来」。如果容器里只有纯文本段（哪怕是多段），原 text 路径就能完整还原，
      // 走 flow 只会引入风险（宽度/行高微差）。
      // 实测 people.com.cn 的导航 span（党政/要闻/互动，h=55 w=67，纯 2 字）被当 flow
      // 容器后像素降 0.3 分 —— 它们本来就没丢字，不该进 flow。
      var hasInlineRef = false;
      var textLen = 0;
      for (var si0 = 0; si0 < slots.length; si0++) {
        if (slots[si0].k === 'n') hasInlineRef = true;
        else if (slots[si0].s) textLen += slots[si0].s.replace(/\\s+/g, '').length;
      }
      // 下列条件同时满足才进 flow（4 与 5 是并列通道，满足其一即可）：
      // 1) 多段（slots>1）
      // 2) 含行内元素引用（纯文本多段原 text 路径就能还原）
      // 3) **文字够多**（≥8 字）。短容器（如导航「党政」「要闻」+下拉箭头，2 字）flow 无收益，
      //    原绝对定位已能精确还原，走 flow 只引入宽度/行高微差风险（实测 people 降 0.3 分）。
      //    8 字是经验值：正文段落普遍远超，导航项普遍在 2~6 字。
      // 4) 必须含**纯文本段**（k:'t' 非空）。全是行内元素引用（如按钮组
      //    <p class=actions>[快速上手][安装][Vue2安全更新]</p>）的容器不走 flow：
      //    它的语义是「横向排一组按钮」，靠 flex/间距；flow 会把它变成行内串联，
      //    按钮间距与箭头图标全丢（实测 vuejs 首页 actions 因此降 0.5 分）。
      var hasPureText = false;
      for (var si1 = 0; si1 < slots.length; si1++) {
        if (slots[si1].k === 't' && slots[si1].s && slots[si1].s.replace(/\\s+/g, '') !== '') { hasPureText = true; break; }
      }
      // 5) 没有直接文本、只有行内子元素的通道（docs/87）。
      //
      // 典型结构：<p><a>标题</a><em>署名</em></p>（引用块/署名行/图注）。
      // 以前这类容器被规则 4 挡住 → 采集端没标 flow → 渲染端把每个行内子元素各自
      // 绝对定位到 left:0;top:0，两段文字直接叠在一起（python.org 首页引用实测，
      // “Using Python to build …” 与斜体署名完全重合，看不见原文两行）。
      //
      // 放宽的边界刻意做窄：**全部** k:'n' 子元素的 computed display 必须是 'inline'。
      // inline-block 的按钮组/徽章/横向一排入口仍然排除 —— 它们靠间距/固定尺寸排，
      // 不是行内流，flow 会把它们串成一行（实测 vuejs 首页 actions 降 0.5 分）。
      //
      // 字数口径也要把行内子元素的文字算进去：这类容器自身没有直接文本，
      // 只算 k:'t' 段的 textLen 恒为 0，规则 3 会把它挡掉。
      var inlineStrict = hasInlineRef;
      var inlineTextLen = 0;
      for (var si2 = 0; si2 < slots.length; si2++) {
        if (slots[si2].k !== 'n') continue;
        if (getComputedStyle(slots[si2].el).display !== 'inline') { inlineStrict = false; break; }
        inlineTextLen += (slots[si2].el.textContent || '').replace(/\\s+/g, '').length;
      }
      var flowTextLen = textLen + inlineTextLen;
      if (slots.length > 1 && hasInlineRef && flowTextLen >= 8 && (hasPureText || inlineStrict)) {
        flowPending.push({ node: node, slots: slots });
      }
    }

    if (toggleHidden) node.toggleHidden = true;

    nodes.push(node);

    for (let i = 0; i < el.children.length; i++) {
      walk(el.children[i], myIdx, depth + 1, toggleHidden);
    }
    if (restoredDisplay !== null) {
      if (restoredDisplay) el.style.display = restoredDisplay;
      else el.style.removeProperty('display');
    }
  };

  walk(document.body, null, 0);

  // 回填 flow.runs：此时所有节点的 idx 都已分配，行内子元素的 element→idx 可查
  for (var fi = 0; fi < flowPending.length; fi++) {
    var fp = flowPending[fi];
    var runs = [];
    var runLines = [];
    for (var si = 0; si < fp.slots.length; si++) {
      var slot = fp.slots[si];
      if (slot.k === 't') {
        runs.push({ k: 't', s: slot.s });
        runLines.push(slot.lines || []);
      } else {
        var cid = elementIndexMap.get(slot.el);
        if (cid !== undefined) {
          // 带上该子元素的完整文字（含嵌套 span 的文字）：渲染端内联输出时要用。
          // 否则 <code><span><span>tok</span></span></code> 这种，内联到最外层 span 时
          // 只有直接 text（空），嵌套层的文字就丢了 —— 代码块高亮正是这种结构。
          var subText = (slot.el.textContent || '').slice(0, 800);
          runs.push({ k: 'n', id: 'n' + cid, t: subText });
        } else {
          // 子元素没被 walk 到（如 display:contents 的包裹层、或被剪的空壳）：
          // **不丢整个容器**，把它降级成一个文本段（用它的 textContent），
          // 否则整块代码文字会跟着一起消失（实测 vuejs 代码块 470 字全丢就是这个原因）。
          var txt = (slot.el.textContent || '').slice(0, 600);
          if (txt.replace(/\\s+/g, '') !== '') {
            runs.push({ k: 't', s: txt });
            runLines.push([]);
          }
        }
      }
    }
    // lines 只是「对账参考数据」，**不是渲染的前提**。
    // 早期版本要求 anyLines 才建 flow，导致代码块（文本段是空白/换行，Range 无行盒）
    // 全被丢掉 —— 但它们的文字恰恰最需要保留。改成：只要有 2 段以上就建 flow，
    // lines 为空照建（校验端遇到空 lines 自然跳过行数对账即可）。
    if (runs.length > 1) {
      fp.node.flow = { runs: runs, lines: runLines };
    }
  }

  // @font-face：字体地址 + 字族描述符（跨域样式表会抛安全错误，跳过即可）
  //
  // ⚠️ 两个曾经踩实的坑（docs/87）：
  // 1. base 必须是**样式表自身的 URL**。python.org 的 style.css 在 /static/stylesheets/，
  //    字体写 ../fonts/x.woff → 正确地址 /static/fonts/x.woff；按页面 URL 解析成
  //    /fonts/x.woff → 7 个字体全 404。字体缺失 → 回退 Arial → 字宽变宽 → 定宽盒溢出。
  // 2. 只采地址不够，还得采 family/weight/style，否则生成端无法重建 @font-face
  //    （产物此前从不输出 @font-face，下载到的字体等于白下）。
  const fontFaces = [];
  const fontFaceSeen = {};
  try {
    const walkSheets = (sheets) => {
      for (let i = 0; i < sheets.length; i++) {
        const sh = sheets[i];
        let rules;
        try { rules = sh.cssRules; } catch (e) { continue; }
        if (!rules) continue;
        // 内联 <style> 没有 href，此时才退回文档地址
        const sheetBase = sh.href || document.baseURI;
        for (let j = 0; j < rules.length; j++) {
          const r = rules[j];
          if (r.type === 5 && r.style) {
            const src = r.style.getPropertyValue('src') || '';
            const re2 = /url\\((['"]?)(.*?)\\1\\)/g;
            const urls = [];
            let m2;
            while ((m2 = re2.exec(src)) !== null) {
              const u = abs(m2[2], sheetBase);
              if (!u) continue;
              if (u.indexOf('data:') === 0) {
                // data: 字体不走下载，但要留在 srcs 里 —— Pythonicon 这类图标字体只有 .eot
                // 的远程地址，Chrome 不认 eot，真正能用的 woff/ttf 就藏在 data: 里。
                // 同时设上限：大体积 base64 通常是大字体的重复副本，全留会把
                // capture.json 从 268KB 撑到 472KB（python.org 实测）。
                if (u.length <= 65536) urls.push(u);
                continue;
              }
              urls.push(u); addAsset(u, 'font');
            }
            if (urls.length === 0) continue;
            // Chrome 的描述符从 style 取；少数实现把 family 挂在规则上
            const family = ((r.style.getPropertyValue('font-family') || r.family || '') + '').trim();
            if (!family) continue;
            const weight = (r.style.getPropertyValue('font-weight') || '').trim();
            const fstyle = (r.style.getPropertyValue('font-style') || '').trim();
            const disp = (r.style.getPropertyValue('font-display') || '').trim();
            const key = family + '|' + weight + '|' + fstyle + '|' + urls.join(',');
            if (fontFaceSeen[key]) continue;
            fontFaceSeen[key] = 1;
            const face = { family: family.slice(0, 120), urls: urls };
            if (weight) face.weight = weight.slice(0, 40);
            if (fstyle) face.style = fstyle.slice(0, 40);
            if (disp) face.display = disp.slice(0, 40);
            fontFaces.push(face);
          } else if (r.cssRules) {
            walkSheets([r]);
          }
        }
      }
    };
    walkSheets(document.styleSheets);
  } catch (e) {}

  return {
    nodes: nodes,
    assets: assets,
    risks: risks,
    stats: { nodeCount: nodes.length, hiddenCount: hidden, inlineAssetCount: inlineAssets },
    fonts: fontFaces,
    meta: {
      url: location.href,
      title: document.title,
      charset: document.characterSet || '',
      lang: (document.documentElement && document.documentElement.lang) || '',
      scrollHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0),
      dpr: window.devicePixelRatio,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      ua: navigator.userAgent
    }
  };
})()`;

export interface RawExtract {
  nodes: Array<Record<string, unknown>>;
  assets: Array<{ url: string; kind: string }>;
  risks: Array<{ kind: string; nodeId?: string; message: string }>;
  stats: { nodeCount: number; hiddenCount: number; inlineAssetCount: number };
  /** @font-face 字族元数据（0.3 新增，docs/87）。跨域样式表读不到时为缺省 */
  fonts?: Array<{
    family: string;
    weight?: string;
    style?: string;
    display?: string;
    urls: string[];
  }>;
  meta: {
    url: string;
    title: string;
    charset: string;
    lang?: string;
    scrollHeight: number;
    scrollWidth: number;
    dpr: number;
    viewport: { width: number; height: number };
    ua: string;
  };
}
