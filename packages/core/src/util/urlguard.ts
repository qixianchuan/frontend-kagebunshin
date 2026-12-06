/**
 * 出站请求的目标校验（SSRF 防护）。
 *
 * ## 为什么必须有
 *
 * 采集是「用户给一个 URL，我们去请求它」。但真正的请求面远不止入口那一个：
 * 页面里的 `<img src>`、`background-image`、`@font-face` 都会触发我们的 fetch。
 * 恶意页面只要写一张 `<img src="http://169.254.169.254/latest/meta-data/">`，
 * 云环境的实例元数据就会被下载进 `assets/`，随后被打包进产物。
 *
 * 实测确认（修复前）：
 * - `http://192.168.1.1/x` → **HTTP 403，请求真的发到了本地网络**
 * - `http://10.0.0.1/x` → 超时（在尝试连内网）
 * - `file:///C:/Windows/win.ini` → 失败，但那是因为 Node 的 fetch 恰好不支持
 *   file: 协议，**不是我们的策略拦住的**。换个运行环境就失守。
 *
 * `checkCaptureUrl` 只管入口 URL，管不到页面内的资源引用，所以必须单独一层。
 *
 * ## 判定策略
 *
 * 1. 协议只放 http / https（与入口一致）
 * 2. 主机是 IP 字面量时，拒绝私有/保留网段
 * 3. 主机是域名时，拒绝明显指向本机的名字（localhost 等）
 *
 * **不做 DNS 解析后校验**：那需要一次额外解析，且解析结果与实际连接可能不一致
 * （DNS rebinding）。这里的定位是「挡住直白的误用与恶意资源引用」，
 * 不是抵御有 DGA/rebinding 能力的对手——那需要网络层出站策略。
 * 把这个边界写清楚，比假装防住了更安全。
 */

/** 允许的协议 */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

/** 允许在显式试用模式放行的本机域名（不区分大小写） */
const LOOPBACK_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
]);

/** 永远拒绝的云元数据别名；不能随环回试用开关放行 */
const METADATA_HOSTNAMES = new Set([
  "metadata", // GCP / OpenStack 元数据端点的常见别名
  "metadata.google.internal",
]);

/**
 * 私有 / 保留网段。用「解析成数字再比较」而不是字符串前缀匹配——
 * 前缀匹配会把 `10.0.0.1` 与 `100.1.2.3` 混淆（后者是公网）。
 */
function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];

  // 0.0.0.0/8      "本网络"
  if (a === 0) return true;
  // 10.0.0.0/8     私有
  if (a === 10) return true;
  // 100.64.0.0/10  运营商级 NAT（部分云厂商用它做内网）
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8    环回
  if (a === 127) return true;
  // 169.254.0.0/16 链路本地 —— 云元数据端点 169.254.169.254 在这里
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12  私有
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 私有
  if (a === 192 && b === 168) return true;
  // 192.0.0.0/24   保留
  if (a === 192 && b === 0) return true;
  // 198.18.0.0/15  基准测试保留
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4    组播
  if (a >= 224 && a <= 239) return true;
  // 240.0.0.0/4    保留 + 255.255.255.255 广播
  if (a >= 240) return true;
  return false;
}

/** IPv6 私有/保留地址：环回、链路本地、唯一本地、IPv4 映射 */
function isPrivateIPv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();

  if (h === "::" || h === "::1") return true;

  // IPv4 映射地址 —— 攻击者常用它绕过 IPv4 检查。
  //
  // 必须同时处理两种写法：`new URL()` 会把 `::ffff:192.168.1.1`
  // **规范化成十六进制** `::ffff:c0a8:101`（实测），所以只匹配点分十进制
  // 会漏掉。这里把十六进制段还原成点分再判。
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mappedDotted?.[1]) return isPrivateIPv4(mappedDotted[1]);

  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (mappedHex?.[1] && mappedHex[2]) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateIPv4(dotted);
  }
  // fc00::/7 唯一本地
  if (/^f[cd]/.test(h)) return true;
  // fe80::/10 链路本地
  if (/^fe[89ab]/.test(h)) return true;
  return false;
}

export interface UrlGuardResult {
  ok: boolean;
  reason?: string;
}

/**
 * 校验页面内资源引用是否允许请求。
 *
 * 返回结果对象而非抛异常：调用方是并发下载器，逐条记为 `skipped` 比抛错更合适
 * （一个恶意资源不该让整页采集失败）。
 */
export function checkAssetUrl(
  raw: string,
  options: { allowLoopback?: boolean } = {},
): UrlGuardResult {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "URL 不合法" };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return { ok: false, reason: `不支持的协议 ${url.protocol}（只允许 http / https）` };
  }

  const host = url.hostname.toLowerCase();

  if (METADATA_HOSTNAMES.has(host)) {
    return { ok: false, reason: `云元数据地址已拒绝（${host}）` };
  }

  const loopbackHost = LOOPBACK_HOSTNAMES.has(host);
  if (loopbackHost && !options.allowLoopback) {
    return { ok: false, reason: `指向本机的地址已拒绝（${host}）` };
  }

  // 去掉 IPv6 的方括号再判断是否 IP 字面量
  const bare = host.replace(/^\[|\]$/g, "");
  const loopbackIp = bare === "::1" || bare.startsWith("127.");
  if (options.allowLoopback && (loopbackHost || loopbackIp)) return { ok: true };

  if (bare.includes(":")) {
    // 含冒号 → IPv6 字面量
    if (isPrivateIPv6(bare)) {
      return { ok: false, reason: `私有/保留网段已拒绝（${host}）` };
    }
    return { ok: true };
  }

  // 是否 IPv4 字面量
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) {
    if (isPrivateIPv4(bare)) {
      return { ok: false, reason: `私有/保留网段已拒绝（${host}）` };
    }
    return { ok: true };
  }

  return { ok: true };
}
