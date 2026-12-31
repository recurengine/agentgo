import * as FileSystem from 'expo-file-system/legacy';
import { createMobileSessionDraftStore } from '../session-drafts';

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  makeDirectoryAsync: jest.fn(async () => undefined),
  copyAsync: jest.fn(async () => undefined),
}));

it('草稿仅原生复制文件，不跨 JS 桥读取原件', async () => {
  const store = createMobileSessionDraftStore();
  const from = 'file:///documents/AgentGoIntake/478d0368-6d09-4a58-b3af-3b43ceae6583';
  const to = await store.saveImage('scope', 'session1', 'id', from);
  expect(to).toBe('file:///documents/agentgo-session-drafts/scope/session1/id.img');
  expect(FileSystem.copyAsync).toHaveBeenCalledWith({ from, to });
  expect(FileSystem.copyAsync).toHaveBeenCalledTimes(1);
});
