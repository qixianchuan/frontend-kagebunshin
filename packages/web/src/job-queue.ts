/**
 * 第 121 轮：Web 任务队列与并发上限。
 *
 * ## 为什么需要
 *
 * 原实现 POST /api/jobs 后立刻 `runPipeline`：每个任务各起一个 Chromium，
 * 连点几次就并发跑多个浏览器，内存/CPU 吃紧；也没有「排队」和「取消」。
 *
 * 这里只做与 HTTP/业务无关的纯调度：
 * - 活跃数 < maxConcurrent 立即启动；
 * - 否则按 FIFO 排队，并把队列位置回调给调用方（用于更新 S0 的 message）；
 * - 任务结束（resolve 或 reject）释放槽位并自动拉起下一个；
 * - cancel(id) 把仍在排队的任务移出队列（返回 true）；已启动的任务由调用方的
 *   AbortController 负责协作取消。
 */
export interface JobQueueOptions<J extends { id: string }> {
  maxConcurrent: number;
  start: (job: J) => Promise<void> | void;
  /** 出队前最后一次判断（如已取消/终态则跳过），默认全部运行 */
  shouldStart?: (job: J) => boolean;
  /** 新任务进入等待队列时回调，position 从 1 开始 */
  onQueued?: (job: J, position: number) => void;
  /** 队列变化（启动/完成/取消）时可选回调，便于刷新等待位置 */
  onChanged?: () => void;
}

export interface EnqueueResult {
  queued: boolean;
  /** queued=true 时在等待队列中的位置（从 1 开始）；直接启动为 0 */
  position: number;
}

export interface QueueStats {
  maxConcurrent: number;
  active: number;
  queued: number;
}

export class JobQueue<J extends { id: string }> {
  private readonly maxConcurrent: number;
  private readonly waiting: J[] = [];
  private readonly active = new Set<string>();
  private readonly startFn: (job: J) => Promise<void> | void;
  private readonly shouldStartFn: (job: J) => boolean;
  private readonly onQueued?: (job: J, position: number) => void;
  private readonly onChanged?: () => void;

  constructor(options: JobQueueOptions<J>) {
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent) || 1);
    this.startFn = options.start;
    this.shouldStartFn = options.shouldStart ?? (() => true);
    this.onQueued = options.onQueued;
    this.onChanged = options.onChanged;
  }

  enqueue(job: J): EnqueueResult {
    if (this.active.size < this.maxConcurrent && this.waiting.length === 0) {
      this.launch(job);
      return { queued: false, position: 0 };
    }
    this.waiting.push(job);
    const position = this.waiting.length;
    this.onQueued?.(job, position);
    this.onChanged?.();
    return { queued: true, position };
  }

  /** 把仍在排队的任务移出队列；已经启动的任务返回 false（由 AbortController 协作取消） */
  cancel(id: string): boolean {
    const idx = this.waiting.findIndex((j) => j.id === id);
    if (idx < 0) return false;
    this.waiting.splice(idx, 1);
    this.refreshPositions(idx);
    this.onChanged?.();
    return true;
  }

  private refreshPositions(from: number): void {
    if (!this.onQueued) return;
    for (let i = from; i < this.waiting.length; i++) {
      this.onQueued(this.waiting[i]!, i + 1);
    }
  }

  stats(): QueueStats {
    return { maxConcurrent: this.maxConcurrent, active: this.active.size, queued: this.waiting.length };
  }

  private launch(job: J): void {
    this.active.add(job.id);
    this.onChanged?.();
    void Promise.resolve()
      .then(() => this.startFn(job))
      .catch(() => {
        // 运行器的错误由状态机/emit 负责；这里只保证槽位一定释放
      })
      .finally(() => {
        this.active.delete(job.id);
        this.pump();
        this.onChanged?.();
      });
  }

  private pump(): void {
    while (this.active.size < this.maxConcurrent && this.waiting.length > 0) {
      const next = this.waiting.shift()!;
      if (!this.shouldStartFn(next)) continue;
      this.launch(next);
    }
    this.refreshPositions(0);
  }
}