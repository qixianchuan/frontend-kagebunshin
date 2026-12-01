import path from "node:path";
import { defineConfig } from "vitest/config";

/**
 * 测试缓存与编译产物一律落在仓库内，不依赖系统 temp 目录。
 *
 * 背景（实测踩到）：某些受管环境会把 TEMP/TMP/TMPDIR 重定向到一个无写权限的目录。
 * vite-node 在 os.tmpdir() 下建 SSR 编译缓存，写权限不足时抛 EPERM，
 * vitest 把该错误记为「未处理错误」并**静默丢弃对应的测试文件**，
 * 表现为测试数在 54/60/62/77 之间随机跳动，且每次缺的是不同文件。
 *
 * 这种抖动的危害不是「少跑几条」，而是**让绿色的测试结果失去可信度**：
 * 分不清「77 条全过」和「只跑了 60 条所以看起来全过」。
 * 因此这里显式把 cacheDir 与 temp 都钉到仓库内。
 */

/** 仓库内临时目录，已被 .gitignore 的 node_modules 覆盖 */
const LOCAL_TMP = path.join(process.cwd(), "node_modules", ".tmp");

process.env.TMPDIR = LOCAL_TMP;
process.env.TMP = LOCAL_TMP;
process.env.TEMP = LOCAL_TMP;

export default defineConfig({
  cacheDir: path.join(process.cwd(), "node_modules", ".vite"),
  test: {
    include: ["packages/core/test/**/*.test.ts", "packages/web/test/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    // 单进程串行。
    //
    // 根因不是「路径没权限」，而是**多 fork 并发写同一个 SSR 缓存文件**：
    // 出错时的文件名哈希每次都是同一个（40b9f1f3…），Windows 上并发 open 同一文件
    // 返回 EPERM，vitest 记为「未处理错误」并静默丢弃该文件的全部用例。
    // 串行后不再有竞争——77 条稳定可复现，代价只是几十毫秒。
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});
