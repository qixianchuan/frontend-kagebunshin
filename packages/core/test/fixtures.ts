import type { KageNode, StyleMap } from "../src/ir/schema";
import type { Rect } from "../src/codegen/layout";

/**
 * 测试用节点构造器。
 *
 * 存在的理由：prune / layout / transpile 三处测试都要造 KageNode，
 * 各自抄一份默认值会导致「改一个默认值要改三处」，且容易造出 schema 不允许的对象。
 */
export function mkNode(patch: Partial<KageNode> & Pick<KageNode, "id">): KageNode {
  return {
    parent: null,
    depth: 0,
    tag: "div",
    rect: [0, 0, 100, 100],
    style: {},
    ...patch,
  } as KageNode;
}

export interface ChildSpec {
  rect: Rect;
  style?: StyleMap;
  text?: string;
  /** 只影响 kept 集合：false 表示「这个子项会被剪掉」 */
  kept?: boolean;
}

export interface TreeSpec {
  parentRect: Rect;
  parentStyle?: StyleMap;
  children: ChildSpec[];
}

export interface Tree {
  /** nodes[0] = 父节点，nodes[1..] = 子节点（文档顺序） */
  nodes: KageNode[];
  /** 默认全部保留；ChildSpec.kept === false 的下标不在集合里 */
  kept: Set<number>;
}

/** 造「一个父 + n 个直子」的最小树，下标 0 是父节点 */
export function mkTree(spec: TreeSpec): Tree {
  const nodes: KageNode[] = [
    mkNode({ id: "p0", parent: null, depth: 0, rect: spec.parentRect, style: spec.parentStyle ?? {} }),
  ];
  const kept = new Set<number>([0]);
  spec.children.forEach((c, i) => {
    nodes.push(
      mkNode({
        id: `c${i}`,
        parent: 0,
        depth: 1,
        rect: c.rect,
        style: c.style ?? {},
        ...(c.text === undefined ? {} : { text: c.text }),
      }),
    );
    if (c.kept !== false) kept.add(i + 1);
  });
  return { nodes, kept };
}

/** 全部下标都保留（最常见情形） */
export function allKept(nodes: KageNode[]): Set<number> {
  return new Set(nodes.map((_n, i) => i));
}
