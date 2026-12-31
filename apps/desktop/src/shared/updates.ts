import type { UpdateState } from '@agentgo/client/updates';

export const UPDATE_STATE_CHANNEL = 'update:state';

export interface DesktopUpdateSnapshot {
  supported: boolean;
  canQuit: boolean;
  state: UpdateState;
}

export interface DesktopUpdateApi {
  getState(): Promise<DesktopUpdateSnapshot>;
  check(): Promise<void>;
  start(): Promise<void>;
  quit(): void;
  onStateChange(callback: (snapshot: DesktopUpdateSnapshot) => void): () => void;
  /** 渲染进程完成服务器地址对账后通知主进程异步发起启动强制升级检查。 */
  serverReady(): void;
}
