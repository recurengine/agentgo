import { describe, expect, it } from 'vitest';
import { externalOpenCommand } from './open-external.js';

describe('[mobile-workspace/open-url-on-computer] 桌面打开本地地址', () => {
  it('按平台选择系统打开命令', () => {
    expect(externalOpenCommand('darwin', 'http://127.0.0.1:5173/')).toEqual({
      command: 'open',
      args: ['http://127.0.0.1:5173/'],
    });
    expect(externalOpenCommand('linux', 'http://localhost:3000')).toEqual({
      command: 'xdg-open',
      args: ['http://localhost:3000'],
    });
    expect(externalOpenCommand('win32', 'http://localhost:3000')).toEqual({
      command: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', 'http://localhost:3000'],
    });
  });
});
