/** Electron powerSaveBlocker 的最小端口，便于单测注入。 */
export interface KeepAwakePort {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
}

/** 幂等的保持唤醒控制器：仅在状态变化时启停系统断言。 */
export class KeepAwakeController {
  private blockerId: number | null = null;

  constructor(private readonly port: KeepAwakePort) {}

  get active(): boolean {
    return this.blockerId !== null;
  }

  /** 设置是否保持唤醒，返回最终是否处于激活状态。 */
  setEnabled(enabled: boolean): boolean {
    if (enabled) {
      if (this.blockerId === null) {
        this.blockerId = this.port.start('prevent-app-suspension');
      }
    } else {
      this.stop();
    }
    return this.active;
  }

  /** 释放系统断言；重复调用无副作用。 */
  stop(): void {
    if (this.blockerId === null) return;
    const id = this.blockerId;
    this.blockerId = null;
    this.port.stop(id);
  }
}
