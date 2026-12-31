import {
  applyForcedCheckResult,
  initialUpdateState,
  type UpdateTarget,
} from '@agentgo/client/updates';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DesktopUpdateSnapshot } from '../../../shared/updates.js';

const mocks = vi.hoisted(() => ({
  snapshot: null as unknown as DesktopUpdateSnapshot,
}));

vi.mock('./update-context.js', () => ({
  useDesktopUpdate: () => ({
    snapshot: mocks.snapshot,
    checkNow: async () => {},
    startUpdate: async () => {},
    quit: () => {},
  }),
}));

import { DesktopUpdateGate } from './DesktopUpdateGate.js';

const target: UpdateTarget = {
  version: '0.2.0',
  tag: 'v0.2.0',
  arch: 'arm64',
  format: 'zip',
  fileName: 'agentgo.zip',
  sizeBytes: 100,
  sha256: 'a'.repeat(64),
  downloadUrl: 'https://downloads.example.com/agentgo.zip',
  installUrl: '',
};

describe('桌面端升级门禁', () => {
  it('后台检查进行中不显示启动遮罩或强制升级弹窗', () => {
    mocks.snapshot = {
      supported: true,
      canQuit: true,
      state: { ...initialUpdateState('0.1.0'), status: 'checking' },
    };
    const view = render(<DesktopUpdateGate />);
    expect(view.container.querySelector('.update-gate-overlay')).toBeNull();
    expect(view.queryByTestId('update-required-modal')).toBeNull();
  });

  it('检查返回必须升级后展示强制升级弹窗', () => {
    mocks.snapshot = {
      supported: true,
      canQuit: true,
      state: applyForcedCheckResult(initialUpdateState('0.1.0'), {
        required: true,
        latest: target,
      }),
    };
    const view = render(<DesktopUpdateGate />);
    expect(view.getByTestId('update-required-modal')).not.toBeNull();
  });
});
