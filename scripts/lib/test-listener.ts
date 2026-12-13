/** 仅用于测试。系统自动分配的端口偶尔受 Fetch 限制，关闭后重新分配。 */
export async function startTestListener<T>(start: () => Promise<T>, urls: (value: T) => string[], close: (value: T) => Promise<unknown>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const value = await start();
    let url = "";
    try {
      for (url of urls(value)) {
        const response = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) });
        await response.body?.cancel();
      }
      return value;
    } catch (error) {
      await close(value);
      if (!(error instanceof TypeError && error.cause instanceof Error && error.cause.message === "bad port") || attempt >= 4) throw error;
      console.warn(`测试服务端口 ${new URL(url).port} 受 Fetch 限制，重新分配`);
    }
  }
}
