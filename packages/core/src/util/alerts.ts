/**
 * 采集/生成过程中的「非致命问题」收集器。
 *
 * 背景：此前非致命问题一律 `.catch(() => {})` 吞掉。问题在于两类错误被混在一起：
 *   - 真可忽略：关浏览器失败、networkidle 等不到（后面还有兜底）
 *   - 必须知道：素材复制失败（产物必然破图）、防动画样式注入失败（截图可能抖）
 *
 * 后者被吞掉时，产物是「看起来正常但实际坏了」，没有信号。这个收集器让
 * 它们走 `alerts` 通道，由 CLI 打出来、由 e2e 计入结果。
 *
 * 设计取舍：
 *   - 不抛异常。这些问题不该中断流水线（素材失败是常态）。
 *   - 不做日志。库层不该决定输出到哪，由调用方决定。
 *   - 上限保护。反爬站可能产生上万条告警，超出后只累加计数，避免内存与输出爆炸。
 */

export type AlertLevel = "warn" | "error";

export interface Alert {
  level: AlertLevel;
  /** 稳定的问题类别，便于聚合统计，不要写成自由文本 */
  code: string;
  message: string;
  /** 关联对象：素材 url、节点 id、文件路径等 */
  detail?: string;
}

const MAX_KEPT = 200;

export class AlertCollector {
  private readonly items: Alert[] = [];
  private overflow = 0;

  add(alert: Alert): void {
    if (this.items.length >= MAX_KEPT) {
      this.overflow++;
      // 上限只针对 warn 洪水。error 是「产物已经坏了」的信号，不能被淹没 ——
      // 挤掉最旧的一条 warn 给它腾位置，保留 error 的可观测性。
      if (alert.level === "error") {
        const idx = this.items.findIndex((a) => a.level === "warn");
        if (idx >= 0) {
          this.items.splice(idx, 1);
          this.items.push(alert);
        }
      }
      return;
    }
    this.items.push(alert);
  }

  warn(code: string, message: string, detail?: string): void {
    this.add({ level: "warn", code, message, ...(detail === undefined ? {} : { detail }) });
  }

  error(code: string, message: string, detail?: string): void {
    this.add({ level: "error", code, message, ...(detail === undefined ? {} : { detail }) });
  }

  /** 返回快照而非内部数组引用，避免调用方持有后看到后续变更 */
  get all(): readonly Alert[] {
    return [...this.items];
  }

  get size(): number {
    return this.items.length + this.overflow;
  }

  /** 被上限丢弃的条数（>0 说明问题量级异常，本身就是一个信号） */
  get droppedCount(): number {
    return this.overflow;
  }

  /** 按 code 聚合，供 CLI 打印「哪类问题几条」而不是逐条刷屏 */
  byCode(): Array<{ code: string; count: number; level: AlertLevel; sample: string }> {
    const map = new Map<string, { count: number; level: AlertLevel; sample: string }>();
    for (const a of this.items) {
      const hit = map.get(a.code);
      if (hit) {
        hit.count++;
        // error 优先作为代表级别
        if (a.level === "error") hit.level = "error";
      } else {
        map.set(a.code, { count: 1, level: a.level, sample: a.message });
      }
    }
    return [...map.entries()]
      .map(([code, v]) => ({ code, ...v }))
      .sort((a, b) => (a.level === b.level ? b.count - a.count : a.level === "error" ? -1 : 1));
  }

  get hasError(): boolean {
    return this.items.some((a) => a.level === "error");
  }
}
