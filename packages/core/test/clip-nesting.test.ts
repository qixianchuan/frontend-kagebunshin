import { describe, expect, it } from "vitest";
import { clipsOverflow, exceedsParentRect, mustNestForClip } from "../src/codegen/clip-nesting";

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