import { startDaemon, DaemonAlreadyRunningError } from './process/index.js';

// Daemon 可能以 ELECTRON_RUN_AS_NODE 运行；禁用 Electron 的 asar 虚拟文件系统，
// 让工作区中名为 *.asar 的真实文件按普通文件处理，而不是被识别成归档目录。
(process as { noAsar?: boolean }).noAsar = true;

async function main(): Promise<void> {
  try {
    const handle = await startDaemon();
    console.log(
      `agentgo daemon ${handle.endpoint.version} listening on 127.0.0.1:${handle.endpoint.port}`,
    );
  } catch (error) {
    if (error instanceof DaemonAlreadyRunningError) {
      console.log(`agentgo daemon already running (pid ${error.pid})`);
      return;
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

void main();
