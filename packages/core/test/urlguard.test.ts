import { describe, expect, it } from "vitest";
import { checkAssetUrl } from "../src/util/urlguard";

/**
 * SSRF 防护测试。
 *
 * 这批用例的价值不在「覆盖率高」，而在**钉住每一个已实测的绕过路径**。
 * 修复前后各跑一次，能证明防护真的生效而不是碰巧。
 */
describe("checkAssetUrl · 协议", () => {
  it("放行 http / https", () => {
    expect(checkAssetUrl("http://example.com/a.png").ok).toBe(true);
    expect(checkAssetUrl("https://cdn.example.com/a.png").ok).toBe(true);
  });

  it("拒绝 file:// （能读本机文件）", () => {
    const r = checkAssetUrl("file:///C:/Windows/win.ini");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("协议");
  });

  it("拒绝 ftp / data / javascript", () => {
    for (const u of ["ftp://x/a", "data:text/html,<b>x", "javascript:alert(1)"]) {
      expect(checkAssetUrl(u).ok, u).toBe(false);
    }
  });

  it("非法 URL 不抛异常", () => {
    expect(checkAssetUrl("not a url").ok).toBe(false);
    expect(() => checkAssetUrl("")).not.toThrow();
  });
});

describe("checkAssetUrl · IPv4 私有网段", () => {
  it("拒绝云元数据端点 169.254.169.254（这是最主要的攻击目标）", () => {
    const r = checkAssetUrl("http://169.254.169.254/latest/meta-data/");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("私有");
  });

  it("默认拒绝 127.0.0.0/8；显式试用模式只放行环回", () => {
    expect(checkAssetUrl("http://127.0.0.1/x").ok).toBe(false);
    expect(checkAssetUrl("http://127.1.2.3/x").ok).toBe(false);
    expect(checkAssetUrl("http://127.0.0.1/x", { allowLoopback: true }).ok).toBe(true);
    expect(checkAssetUrl("http://127.1.2.3/x", { allowLoopback: true }).ok).toBe(true);
  });

  it("试用模式仍拒绝 10/8、172.16/12、192.168/16", () => {
    expect(checkAssetUrl("http://10.0.0.1/x", { allowLoopback: true }).ok).toBe(false);
    expect(checkAssetUrl("http://172.16.0.1/x", { allowLoopback: true }).ok).toBe(false);
    expect(checkAssetUrl("http://172.31.255.255/x", { allowLoopback: true }).ok).toBe(false);
    expect(checkAssetUrl("http://192.168.1.1/x", { allowLoopback: true }).ok).toBe(false);
  });

  it("拒绝 100.64/10（运营商 NAT，部分云用它做内网）", () => {
    expect(checkAssetUrl("http://100.64.0.1/x").ok).toBe(false);
    expect(checkAssetUrl("http://100.127.255.255/x").ok).toBe(false);
  });

  it("拒绝组播与保留段", () => {
    expect(checkAssetUrl("http://224.0.0.1/x").ok).toBe(false);
    expect(checkAssetUrl("http://240.0.0.1/x").ok).toBe(false);
    expect(checkAssetUrl("http://255.255.255.255/x").ok).toBe(false);
  });

  it("放行看起来像但是公网的地址", () => {
    // 100.1.2.3 不在 100.64/10 内；172.15 与 172.32 不在 172.16/12 内
    expect(checkAssetUrl("http://100.1.2.3/x").ok).toBe(true);
    expect(checkAssetUrl("http://172.15.0.1/x").ok).toBe(true);
    expect(checkAssetUrl("http://172.32.0.1/x").ok).toBe(true);
    expect(checkAssetUrl("http://8.8.8.8/x").ok).toBe(true);
  });
});

describe("checkAssetUrl · IPv6 与绕过路径", () => {
  it("默认拒绝 ::1；显式试用模式放行 ::1 但不放行未指定地址 ::", () => {
    expect(checkAssetUrl("http://[::1]/x").ok).toBe(false);
    expect(checkAssetUrl("http://[::]/x").ok).toBe(false);
    expect(checkAssetUrl("http://[::1]/x", { allowLoopback: true }).ok).toBe(true);
    expect(checkAssetUrl("http://[::]/x", { allowLoopback: true }).ok).toBe(false);
  });

  it("拒绝 IPv4 映射地址（点分写法）", () => {
    expect(checkAssetUrl("http://[::ffff:192.168.1.1]/x").ok).toBe(false);
    expect(checkAssetUrl("http://[::ffff:169.254.169.254]/x").ok).toBe(false);
  });

  it("拒绝 IPv4 映射地址（十六进制写法）—— new URL() 会把点分规范化成这个", () => {
    // 实测：new URL('http://[::ffff:192.168.1.1]/x').hostname
    //       === '[::ffff:c0a8:101]'
    // 只处理点分写法会漏掉这条绕过路径。
    expect(checkAssetUrl("http://[::ffff:c0a8:101]/x").ok).toBe(false);
  });

  it("放行 IPv4 映射的公网地址", () => {
    expect(checkAssetUrl("http://[::ffff:8.8.8.8]/x").ok).toBe(true);
  });

  it("拒绝 fc00::/7 唯一本地与 fe80::/10 链路本地", () => {
    expect(checkAssetUrl("http://[fd00::1]/x").ok).toBe(false);
    expect(checkAssetUrl("http://[fc00::1]/x").ok).toBe(false);
    expect(checkAssetUrl("http://[fe80::1]/x").ok).toBe(false);
  });
});

describe("checkAssetUrl · 主机名", () => {
  it("默认拒绝 localhost；显式试用模式放行 localhost", () => {
    expect(checkAssetUrl("http://localhost/x").ok).toBe(false);
    expect(checkAssetUrl("http://LOCALHOST/x").ok).toBe(false);
    expect(checkAssetUrl("http://localhost.localdomain/x").ok).toBe(false);
    expect(checkAssetUrl("http://localhost/x", { allowLoopback: true }).ok).toBe(true);
  });

  it("默认与试用模式都拒绝云元数据别名", () => {
    expect(checkAssetUrl("http://metadata/latest").ok).toBe(false);
    expect(checkAssetUrl("http://metadata.google.internal/x").ok).toBe(false);
    expect(checkAssetUrl("http://metadata/latest", { allowLoopback: true }).ok).toBe(false);
    expect(checkAssetUrl("http://metadata.google.internal/x", { allowLoopback: true }).ok).toBe(false);
  });

  it("放行普通域名", () => {
    expect(checkAssetUrl("https://cn.vuejs.org/assets/logo.png").ok).toBe(true);
  });

  it("放行带端口与查询串的公网地址", () => {
    expect(checkAssetUrl("https://example.com:8443/a.png?v=1").ok).toBe(true);
  });
});
