import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelpFeedbackSection } from './HelpFeedbackSection.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[desktop-diagnostics/help-feedback] 桌面帮助与反馈', () => {
  it('展示收件人与日志目录，并触发邮件和打开目录', async () => {
    const getLogInfo = vi.fn(async () => ({
      directory: '/tmp/agentgo-logs',
      file: '/tmp/agentgo-logs/main.log',
    }));
    const openLogDirectory = vi.fn(async () => ({
      directory: '/tmp/agentgo-logs',
      opened: true,
    }));
    const composeMail = vi.fn(async () => true);
    vi.stubGlobal('agentgo', {
      diagnostics: { getLogInfo, openLogDirectory, composeMail },
    });

    render(<HelpFeedbackSection version="0.1.0" />);
    await waitFor(() =>
      expect(screen.getByTestId('help-log-directory').textContent).toBe(
        '/tmp/agentgo-logs',
      ),
    );
    expect(screen.getByText('dev@agentgo.club')).toBeTruthy();

    fireEvent.click(screen.getByTestId('help-send-mail'));
    await waitFor(() =>
      expect(composeMail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: expect.stringContaining('agentgo'),
          body: expect.stringContaining('0.1.0'),
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('help-status').textContent).toContain(
        '已打开邮件客户端',
      ),
    );

    fireEvent.click(screen.getByTestId('help-open-logs'));
    await waitFor(() => expect(openLogDirectory).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('help-status').textContent).toContain(
        '已在文件管理器中打开日志目录',
      ),
    );
  });

  it('诊断桥不可用时显示失败提示', async () => {
    render(<HelpFeedbackSection version="0.1.0" />);
    fireEvent.click(screen.getByTestId('help-send-mail'));
    await waitFor(() =>
      expect(screen.getByTestId('help-status').textContent).toContain(
        '打开邮件客户端失败',
      ),
    );
    fireEvent.click(screen.getByTestId('help-open-logs'));
    await waitFor(() =>
      expect(screen.getByTestId('help-status').textContent).toContain(
        '打开日志目录失败',
      ),
    );
  });
});
