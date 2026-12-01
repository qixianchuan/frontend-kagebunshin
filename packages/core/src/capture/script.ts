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
    'marginTop','marginLeft','paddingTop','paddingLeft',
    'backgroundColor','backgroundImage','borderRadius','transform','opacity',
    'fontSize','fontFamily','color','lineHeight','zIndex','display'
  ];
  const SKIP_TAGS = {
    SCRIPT:1, STYLE:1, LINK:1, META:1, TITLE:1, HEAD:1, NOSCRIPT:1,
    TEMPLATE:1, BASE:1, COLGROUP:1, COL:1
  };

  const nodes = [];
  const assets = [];
  const risks = [];
  const assetSeen = {};
  let inlineAssets = 0;
  let hidden = 0;
  let idx = -1;

  // flow（混排文字）相关：
  // - elementIndexMap：Element → 它的 node 下标。行内子元素的 idx 在它被 walk 时才分配，
  //   而父节点构建 runs 时（walk 进行中）拿不到后代的 idx，所以先占位、walk 全部结束后回填。
  // - flowPending：收集「需要回填 runs 的容器」，每项 {node, el, slots}
  const elementIndexMap = new Map();
  const flowPending = [];

  const abs = (u) => {
    if (!u) return '';
    try { return new URL(u, location.href).href; } catch (e) { return ''; }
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
  const isFlowContainer = (el, cs, w, directText) => {
    if (w <= 0) return false;
    if (!directText) return false;
    var d = cs.display;
    if (d !== 'block' && d !== 'list-item') return false;
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') return false;
    if (cs.transform && cs.transform !== 'none') return false;
    if (cs.float && cs.float !== 'none') return false;
    if (cs.columnCount && cs.columnCount !== 'auto') return false;
    // 子孙必须是 inline 或文本，不能有 absolute/fixed/float/transform
    var kids = el.querySelectorAll('*');
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      var kcs = getComputedStyle(k);
      if (kcs.display === 'none') continue; // 不可见的后代不影响排版
      if (kcs.position === 'absolute' || kcs.position === 'fixed') return false;
      if (kcs.float && kcs.float !== 'none') return false;
      if (kcs.transform && kcs.transform !== 'none') return false;
      if (kcs.columns && kcs.columnCount && kcs.columnCount !== 'auto') return false;
      // inline 系列之外的一律排除（block 子元素会打断流）
      var kd = kcs.display;
      if (kd.indexOf('inline') !== 0) {
        // 例外：none 已在上方 continue；其余 block/flex/grid/table 都算打断流
        return false;
      }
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

  const walk = (el, parent, depth) => {
    const tag = el.tagName;
    if (SKIP_TAGS[tag]) return;

    const cs = getComputedStyle(el);
    if (cs.display === 'none') { hidden++; return; }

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
    if ((w <= 0 || h <= 0) && el.children.length === 0 && !directText) { hidden++; return; }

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

    const cls = el.getAttribute('class');
    if (cls) node.cls = cls.trim().slice(0, 120);
    const role = el.getAttribute('role');
    if (role) node.role = role;
    const idAttr = el.getAttribute('id');
    if (idAttr) node.domId = idAttr.slice(0, 60);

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
      // 记录 fill/stroke：SVG path 的可见性完全取决于这两个属性。
      // 实心图标靠 fill，描边图标靠 stroke + fill:none，两者渲染结果天差地别。
      // 用 computedStyle 取（会把继承/样式表的最终值算准，比 getAttribute 可靠）。
      var pcs = getComputedStyle(el);
      if (pcs.fill) node.svgFill = pcs.fill;
      if (pcs.stroke && pcs.stroke !== 'none') node.svgStroke = pcs.stroke;
      if (pcs.strokeWidth && pcs.stroke !== 'none') node.svgStrokeWidth = pcs.strokeWidth;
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
    if (!visuallyHidden && isFlowContainer(el, cs, w, directText)) {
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
          if (tv.replace(/\s+/g, '') === '' && tv.length === 0) continue;
          slots.push({ k: 't', s: tv.slice(0, 600), lines: collectLineBoxes(cn2) });
        } else if (cn2.nodeType === 1) {
          slots.push({ k: 'n', el: cn2 });
        }
      }
      if (slots.length > 1) { // 单段纯文本不算混排，走原 text 路径即可
        flowPending.push({ node: node, slots: slots });
      }
    }

    nodes.push(node);

    for (let i = 0; i < el.children.length; i++) {
      walk(el.children[i], myIdx, depth + 1);
    }
  };

  walk(document.body, null, 0);

  // 回填 flow.runs：此时所有节点的 idx 都已分配，行内子元素的 element→idx 可查
  for (var fi = 0; fi < flowPending.length; fi++) {
    var fp = flowPending[fi];
    var runs = [];
    var runLines = [];
    var ok = true;
    for (var si = 0; si < fp.slots.length; si++) {
      var slot = fp.slots[si];
      if (slot.k === 't') {
        runs.push({ k: 't', s: slot.s });
        runLines.push(slot.lines || []);
      } else {
        var cid = elementIndexMap.get(slot.el);
        if (cid === undefined) { ok = false; break; } // 子元素被剪（display:none 等），放弃该容器
        runs.push({ k: 'n', id: 'n' + cid });
      }
    }
    // 只保留「至少有一个文本段拿到了行盒」的容器——完全没行盒的容器，
    // 说明 Range 在这个容器上失效，采了也校验不了，不如不采（不制造虚假覆盖率）
    var anyLines = false;
    for (var li = 0; li < runLines.length; li++) { if (runLines[li].length > 0) { anyLines = true; break; } }
    if (ok && runs.length > 1 && anyLines) {
      fp.node.flow = { runs: runs, lines: runLines };
    }
  }

  // @font-face 里的字体地址（跨域样式表会抛错，忽略即可）
  try {
    const walkSheets = (sheets) => {
      for (let i = 0; i < sheets.length; i++) {
        const sh = sheets[i];
        let rules;
        try { rules = sh.cssRules; } catch (e) { continue; }
        if (!rules) continue;
        for (let j = 0; j < rules.length; j++) {
          const r = rules[j];
          if (r.type === 5 && r.style) {
            const src = r.style.getPropertyValue('src');
            const re2 = /url\\((['"]?)(.*?)\\1\\)/g;
            let m2;
            while ((m2 = re2.exec(src)) !== null) addAsset(abs(m2[2]), 'font');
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
    meta: {
      url: location.href,
      title: document.title,
      charset: document.characterSet || '',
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
  meta: {
    url: string;
    title: string;
    charset: string;
    scrollHeight: number;
    scrollWidth: number;
    dpr: number;
    viewport: { width: number; height: number };
    ua: string;
  };
}
