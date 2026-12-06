import { describe, expect, it } from "vitest";
import {
  clipsOverflow,
  exceedsParentRect,
  mustNestForClip,
  mustNestForStacking,
  overlapArea,
  parseLineHeightPx,
  lineHeightBoxFix,
  inlineTextWidthFix,
} from "../src/codegen/clip-nesting";

/**
 * R80：`clip-nesting` 的判据。
 *
 * 这个模块负责回答一个问题：「这个子节点能不能被拍平成根节点的兄弟？」
 * 拍平是 D3 基线的默认形态（绝对定位、像素等价），**唯一**不能拍平的情况是
 * 父节点靠 overflow 把越界的子内容裁掉了 —— 拍平后裁剪关系消失，越界部分会画出来。
 *
 * 判据错了两个方向都有代价：
 *   - 太松（漏判）→ 该裁的没裁，people 首屏 234,345px 差异
 *   - 太紧（多判）→ 大量本可拍平的节点被强行嵌套，产物结构与基线偏离，
 *     嵌套内的绝对定位坐标容易累积误差
 * 所以下面两个方向都要测。
 */

describe("clipsOverflow · 父节点是否裁剪溢出", () => {
  it("overflow-x 为 hidden 即裁", () => {
    expect(clipsOverflow({ "overflow-x": "hidden" })).toBe(true);
  });

  it("overflow-y 为 auto 也算裁（auto 会建立滚动容器，超出部分不显示）", () => {
    expect(clipsOverflow({ "overflow-y": "auto" })).toBe(true);
  });

  it("scroll / clip 都算裁", () => {
    expect(clipsOverflow({ "overflow-x": "scroll" })).toBe(true);
    expect(clipsOverflow({ "overflow-y": "clip" })).toBe(true);
  });

  it("两轴都 visible 时不裁", () => {
    expect(clipsOverflow({ "overflow-x": "visible", "overflow-y": "visible" })).toBe(false);
  });

  it("键缺失视为 visible（采集端省略默认值）", () => {
    expect(clipsOverflow({})).toBe(false);
    expect(clipsOverflow(undefined)).toBe(false);
  });

  it("一轴 hidden 一轴缺失，仍算裁", () => {
    expect(clipsOverflow({ "overflow-y": "hidden" })).toBe(true);
  });
});

describe("exceedsParentRect · 子节点是否越出父盒", () => {
  const parent = [100, 100, 200, 100] as const; // x100~300, y100~200

  it("完全在内部时不越界", () => {
    expect(exceedsParentRect([120, 120, 50, 50], parent)).toBe(false);
  });

  it("与父盒边界精确贴合不算越界（这是 people slide 的实际情况）", () => {
    expect(exceedsParentRect([100, 100, 200, 100], parent)).toBe(false);
  });

  it("右侧越出即越界", () => {
    expect(exceedsParentRect([250, 120, 100, 50], parent)).toBe(true);
  });

  it("左侧越出即越界（负坐标，轮播前一帧的典型形态）", () => {
    expect(exceedsParentRect([-50, 120, 100, 50], parent)).toBe(true);
  });

  it("上下越出也算", () => {
    expect(exceedsParentRect([120, 50, 50, 100], parent)).toBe(true);
    expect(exceedsParentRect([120, 180, 50, 100], parent)).toBe(true);
  });

  it("0.5px 的舍入差不算越界（默认 1px 容差）", () => {
    expect(exceedsParentRect([100.5, 100, 200, 100], parent)).toBe(false);
  });

  it("超过容差就判越界（容差不是无限放行）", () => {
    expect(exceedsParentRect([102, 100, 200, 100], parent, 1)).toBe(true);
  });

  it("容差可调：0 容差下 0.5px 也算越界", () => {
    expect(exceedsParentRect([100.5, 100, 200, 100], parent, 0)).toBe(true);
  });
});

describe("mustNestForClip · 组合判据", () => {
  const clipParent = { rect: [433, 430, 867, 567] as const, style: { "overflow-x": "hidden", "overflow-y": "hidden" } };
  const openParent = { rect: [433, 430, 867, 567] as const, style: {} };

  it("父裁剪 ∧ 子越界 → 必须嵌套（people 轮播的真实形态）", () => {
    // .swiper-wrapper 6069px 宽、left:-434，远超越 867px 的容器
    const wrapper = { rect: [-434, 430, 6069, 567] as const, style: {} };
    expect(mustNestForClip(wrapper, clipParent)).toBe(true);
  });

  it("父裁剪但子完全在内 → 可以拍平（裁剪本来也裁不到它）", () => {
    const inner = { rect: [500, 500, 100, 100] as const, style: {} };
    expect(mustNestForClip(inner, clipParent)).toBe(false);
  });

  it("子越界但父不裁 → 可以拍平（原站本来就让溢出生效）", () => {
    const wrapper = { rect: [-434, 430, 6069, 567] as const, style: {} };
    expect(mustNestForClip(wrapper, openParent)).toBe(false);
  });

  it("两者都不满足 → 可以拍平", () => {
    const inner = { rect: [500, 500, 100, 100] as const, style: {} };
    expect(mustNestForClip(inner, openParent)).toBe(false);
  });

  it("左侧越界的相邻轮播帧必须嵌套（不只右侧）", () => {
    const prevFrame = { rect: [-434, 430, 867, 567] as const, style: {} };
    expect(mustNestForClip(prevFrame, clipParent)).toBe(true);
  });

  it("右侧越界的相邻轮播帧必须嵌套", () => {
    const nextFrame = { rect: [1300, 430, 867, 567] as const, style: {} };
    expect(mustNestForClip(nextFrame, clipParent)).toBe(true);
  });

  it("容差可透传：边界差 0.5px 在默认容差下不嵌套，0 容差下嵌套", () => {
    const slightly = { rect: [433.5, 430, 867, 567] as const, style: {} };
    expect(mustNestForClip(slightly, clipParent)).toBe(false);
    expect(mustNestForClip(slightly, clipParent, 0)).toBe(true);
  });

  it("父节点两轴 mixed（hidden/visible）时仍按裁剪处理", () => {
    const mixed = { rect: [0, 0, 100, 100] as const, style: { "overflow-x": "hidden", "overflow-y": "visible" } };
    const wide = { rect: [0, 0, 500, 100] as const, style: {} };
    expect(mustNestForClip(wide, mixed)).toBe(true);
  });
});
describe("overlapArea · 矩形重叠面积", () => {
  it("完全重合时等于面积", () => {
    expect(overlapArea([0, 0, 100, 50], [0, 0, 100, 50])).toBe(5000);
  });

  it("部分重叠只算交集", () => {
    expect(overlapArea([0, 0, 100, 100], [50, 50, 100, 100])).toBe(2500);
  });

  it("不相交时为 0", () => {
    expect(overlapArea([0, 0, 10, 10], [20, 20, 10, 10])).toBe(0);
  });

  it("仅边界相切时为 0（不算重叠）", () => {
    expect(overlapArea([0, 0, 10, 10], [10, 0, 10, 10])).toBe(0);
  });
});

describe("mustNestForStacking · 父节点 z-index 遮挡", () => {
  // people 跑马灯的真实形态：父子矩形完全重合，父 z-index:9
  const child = { rect: [113.4, 961, 280, 36] as const, style: {} };
  const zParent = { rect: [113.4, 961, 280, 36] as const, style: { "z-index": "9" } };

  it("父 z-index 为正数且完全重合 → 必须嵌套", () => {
    expect(mustNestForStacking(child, zParent)).toBe(true);
  });

  it("父 z-index 为 auto → 可以拍平（同属 z-index:0 层，DOM 顺序仍让子在父之上）", () => {
    expect(mustNestForStacking(child, { rect: zParent.rect, style: {} })).toBe(false);
  });

  it("父 z-index 为 0 → 可以拍平（不构成遮挡）", () => {
    expect(mustNestForStacking(child, { rect: zParent.rect, style: { "z-index": "0" } })).toBe(false);
  });

  it("父 z-index 为负数 → 可以拍平（负值只会沉到更下层）", () => {
    expect(mustNestForStacking(child, { rect: zParent.rect, style: { "z-index": "-1" } })).toBe(false);
  });

  it("父 z-index 为正但与子完全不重叠 → 可以拍平（盖不到）", () => {
    const far = { rect: [0, 0, 50, 50] as const, style: {} };
    expect(mustNestForStacking(far, zParent)).toBe(false);
  });

  it("z-index 非数字（如 inherit）按可拍平处理，不误判", () => {
    expect(mustNestForStacking(child, { rect: zParent.rect, style: { "z-index": "inherit" } })).toBe(false);
  });
});

describe("parseLineHeightPx · 行高解析", () => {
  it("px 值直接取数", () => {
    expect(parseLineHeightPx("36px", "18px")).toBe(36);
  });

  it("无单位倍数按 font-size 折算", () => {
    expect(parseLineHeightPx("2", "18px")).toBe(36);
  });

  it("normal 按 1.2 × font-size 估", () => {
    expect(parseLineHeightPx("normal", "20px")).toBeCloseTo(24, 5);
  });

  it("缺 line-height 时也按 normal 估", () => {
    expect(parseLineHeightPx(undefined, "20px")).toBeCloseTo(24, 5);
  });

  it("既无行高也无字号时返回 null（调用方按不判断处理）", () => {
    expect(parseLineHeightPx(undefined, undefined)).toBeNull();
  });

  it("无法解析的写法返回 null", () => {
    expect(parseLineHeightPx("calc(1em + 2px)", undefined)).toBeNull();
  });
});

describe("inlineTextWidthFix · 单行文字的舍入预算", () => {
  const title = { rect: [212.5, 301, 894.9, 59] as const, style: { display: "inline", "line-height": "56px" }, text: "政策问答·回应关切｜全民普法怎样实现精准滴灌" };

  it("补足真实宽 894.9375px 被舍入成 894.9px 的损失", () => {
    const width = title.rect[2] + inlineTextWidthFix(title);
    expect(width).toBeGreaterThanOrEqual(894.9375);
    expect(width - title.rect[2]).toBeLessThanOrEqual(0.051);
  });

  it("块级和 inline-block 有独立盒宽，不扩张", () => {
    for (const display of ["block", "inline-block"]) {
      expect(inlineTextWidthFix({ ...title, style: { ...title.style, display } })).toBe(0);
    }
  });

  it("多行包围盒不能当作单行宽度", () => {
    expect(inlineTextWidthFix({ ...title, rect: [0, 0, 100, 115] })).toBe(0);
  });

  it("无文字、零宽、未知行高不补偿", () => {
    expect(inlineTextWidthFix({ ...title, text: " " })).toBe(0);
    expect(inlineTextWidthFix({ ...title, rect: [0, 0, 0, 59] })).toBe(0);
    expect(inlineTextWidthFix({ ...title, style: { display: "inline" } })).toBe(0);
  });
});

describe("lineHeightBoxFix · inline 文字盒高修正", () => {
  it("people 跑马灯的真实形态：18px 盒 / 36px 行高 → 撑高 18、上移 9", () => {
    const fix = lineHeightBoxFix({
      rect: [-73.1, 970, 405, 18],
      style: { display: "inline", "line-height": "36px", "font-size": "18px" },
      text: "第十六届中国航展开放的055型驱逐舰舰名为珠海舰",
    });
    expect(fix.extraHeight).toBe(18);
    expect(fix.topDelta).toBe(-9);
  });

  it("单行标题盒高 59 / 行高 56：缩高 3、下移 1.5，恢复基线", () => {
    expect(lineHeightBoxFix({ rect: [0, 301, 894.9, 59], style: { display: "inline", "line-height": "56px" }, text: "标题" }))
      .toEqual({ extraHeight: -3, topDelta: 1.5 });
  });

  it("进流链接保留捕获盒高，不应用绝对定位叶子的行高修正", () => {
    const link = {
      rect: [83, 379, 252, 14] as const,
      style: { display: "inline", "line-height": "22px", "font-size": "14px" },
      text: "从张居正“法之必行”看总书记用典考量",
    };
    expect(lineHeightBoxFix(link, { inFlow: true })).toEqual({ extraHeight: 0, topDelta: 0 });
    expect(lineHeightBoxFix(link)).toEqual({ extraHeight: 8, topDelta: -4 });
  });

  it("多行 inline 和独立 inline-block 不缩盒", () => {
    for (const [display, height] of [["inline", 115], ["inline-block", 59]] as const) {
      expect(lineHeightBoxFix({ rect: [0, 0, 100, height], style: { display, "line-height": "56px" }, text: "标题" }))
        .toEqual({ extraHeight: 0, topDelta: 0 });
    }
  });

  it("行高等于盒高时不修正（产物与原来逐字节相同）", () => {
    const fix = lineHeightBoxFix({
      rect: [0, 0, 100, 36],
      style: { display: "inline", "line-height": "36px" },
      text: "x",
    });
    expect(fix).toEqual({ extraHeight: 0, topDelta: 0 });
  });

  it("差 0.5px 以内不修正（避免舍入抖动）", () => {
    const fix = lineHeightBoxFix({
      rect: [0, 0, 100, 36],
      style: { display: "inline", "line-height": "36.5px" },
      text: "x",
    });
    expect(fix).toEqual({ extraHeight: 0, topDelta: 0 });
  });

  it("块级元素不修正（rect 高度就是内容高度，不受行内盒影响）", () => {
    const fix = lineHeightBoxFix({
      rect: [0, 0, 100, 18],
      style: { display: "block", "line-height": "36px" },
      text: "x",
    });
    expect(fix).toEqual({ extraHeight: 0, topDelta: 0 });
  });

  it("无文字的节点不修正", () => {
    const fix = lineHeightBoxFix({
      rect: [0, 0, 100, 18],
      style: { display: "inline", "line-height": "36px" },
      text: "   ",
    });
    expect(fix).toEqual({ extraHeight: 0, topDelta: 0 });
  });

  it("高度为 0 或负数不修正（避免除零与反向扩张）", () => {
    const fix = lineHeightBoxFix({
      rect: [0, 0, 100, 0],
      style: { display: "inline", "line-height": "36px" },
      text: "x",
    });
    expect(fix).toEqual({ extraHeight: 0, topDelta: 0 });
  });

  it("inline-block 同样适用（rect 也是行内盒高度）", () => {
    const fix = lineHeightBoxFix({
      rect: [0, 0, 100, 20],
      style: { display: "inline-block", "line-height": "30px" },
      text: "x",
    });
    expect(fix.extraHeight).toBe(10);
    expect(fix.topDelta).toBe(-5);
  });
});
