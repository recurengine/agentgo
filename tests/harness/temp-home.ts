import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export interface TempHome {
  home: string;
  cleanup(): Promise<void>;
}

export async function createTempHome(prefix = 'agentgo-test-'): Promise<TempHome> {
  const home = resolve(await mkdtemp(join(tmpdir(), prefix)));
  const root = resolve(tmpdir());
  if (!home.startsWith(root)) {
    throw new Error(`temporary AGENTGO_HOME escaped tmpdir: ${home}`);
  }
  if (home === resolve(join(homedir(), '.agentgo'))) {
    throw new Error('refusing to use the real ~/.agentgo for tests');
  }
  return {
    home,
    async cleanup() {
      await rm(home, { recursive: true, force: true });
    },
  };
}
