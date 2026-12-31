/**
 * 串行执行异步任务：任意时刻最多一个任务运行，其余任务按调用顺序排队。
 *
 * 任务失败只拒绝它自己的返回 Promise，不影响后续排队任务。用于把 npm 全局
 * 安装/升级串行化，避免多个进程同时写同一个全局 prefix。
 */
export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
