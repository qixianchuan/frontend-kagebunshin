import path from "node:path";
import { pathToFileURL } from "node:url";
import { serve, type ServeHandle } from "../packages/core/src/capture/serve";
// @ts-expect-error -- 仓库脚本库使用原生 .mjs，无独立类型声明
import { resolveTrialSites } from "./lib/trial-r84.mjs";

interface RunningSite {
  id: string;
  label: string;
  handle: ServeHandle;
}

function parseBasePort(args: string[]): number {
  const index = args.indexOf("--port");
  if (index < 0) return 5184;
  const raw = args[index + 1];
  const port = Number(raw);
  if (!raw || !Number.isInteger(port) || port < 1 || port > 65534) {
    throw new Error("--port 必须是 1 到 65534 的整数；第二个样例会使用相邻端口");
  }
  return port;
}

export async function startTrialServers(repoRoot = process.cwd(), basePort = 5184): Promise<RunningSite[]> {
  const sites = resolveTrialSites(path.resolve(repoRoot)) as Array<{
    id: string;
    label: string;
    rootDir: string;
    entry: string;
  }>;
  const running: RunningSite[] = [];
  try {
    for (const [index, site] of sites.entries()) {
      const port = basePort === 0 ? 0 : basePort + index;
      const handle = await serve(site.rootDir, { port, entry: site.entry });
      running.push({ id: site.id, label: site.label, handle });
    }
    return running;
  } catch (error) {
    await Promise.all(running.map((site) => site.handle.close().catch(() => {})));
    throw error;
  }
}

async function main(): Promise<void> {
  const basePort = parseBasePort(process.argv.slice(2));
  const running = await startTrialServers(process.cwd(), basePort);
  console.log("R84 授权试用样例已启动：");
  for (const site of running) console.log(`  ${site.label.padEnd(8)} ${site.handle.url}`);
  console.log("按 Ctrl+C 停止两个样例服务。");

  let closing = false;
  const close = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await Promise.all(running.map((site) => site.handle.close().catch(() => {})));
  };
  process.once("SIGINT", () => void close().then(() => process.exit(0)));
  process.once("SIGTERM", () => void close().then(() => process.exit(0)));
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href : false;
if (isMain) void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
