import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Workspace, WorkspaceAllocator } from '@agentgo/core/projects';

export class LocalWorkspaceAllocator implements WorkspaceAllocator {
  constructor(private readonly home: string) {}

  async allocate(input: { sessionId: string; projectPath: string }): Promise<Workspace> {
    const path = join(this.home, 'workspaces', input.sessionId);
    await mkdir(path, { recursive: true, mode: 0o700 });
    return { id: input.sessionId, projectId: input.projectPath, path };
  }

  async release(workspaceId: string): Promise<void> {
    await rm(join(this.home, 'workspaces', workspaceId), { recursive: true, force: true });
  }
}
