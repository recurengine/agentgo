import { fireEvent, waitFor } from '@testing-library/react-native';
import { MailComposerStatus, type MailComposerOptions } from 'expo-mail-composer';
import * as Clipboard from 'expo-clipboard';
import { renderWithRelay } from '../../../testing/render.js';
import { HelpFeedbackSection } from '../HelpFeedbackSection.js';

const bundle = {
  uri: 'file:///logs/agentgo-feedback.log',
  name: 'agentgo-feedback.log',
  length: 10,
};

function section(overrides: Partial<React.ComponentProps<typeof HelpFeedbackSection>> = {}) {
  return (
    <HelpFeedbackSection
      version="0.1.0"
      isMailAvailable={async () => true}
      composeMail={jest.fn(async (_options: MailComposerOptions) => ({ status: MailComposerStatus.SENT }))}
      exportLog={async () => bundle}
      deleteLog={jest.fn()}
      isShareAvailable={async () => true}
      shareFile={jest.fn(async () => undefined)}
      {...overrides}
    />
  );
}

describe('[mobile-diagnostics/help-feedback-email] 帮助与反馈邮件', () => {
  it('打开邮件客户端并附带最近日志', async () => {
    const composeMail = jest.fn(async (_options: MailComposerOptions) => ({
      status: MailComposerStatus.SENT,
    }));
    const deleteLog = jest.fn();
    const view = await renderWithRelay(
      section({ composeMail, deleteLog } as never),
    );

    expect(view.getByText('dev@agentgo.club')).toBeTruthy();
    await fireEvent.press(view.getByTestId('help-send-mail'));

    await waitFor(() => expect(composeMail).toHaveBeenCalledTimes(1));
    const options = composeMail.mock.calls[0]?.[0];
    expect(options).toBeDefined();
    if (options === undefined) return;
    expect(options.recipients).toEqual(['dev@agentgo.club']);
    expect(options.subject).toContain('agentgo');
    expect(options.body).toContain('0.1.0');
    expect(options.attachments).toEqual([bundle.uri]);
    expect(deleteLog).toHaveBeenCalledWith(bundle.uri);
    await waitFor(() => expect(view.getByText(/已打开邮件客户端/)).toBeTruthy());
  });

  it('邮件客户端不可用时显示回退并允许复制地址', async () => {
    const composeMail = jest.fn(async (_options: MailComposerOptions) => ({
      status: MailComposerStatus.SENT,
    }));
    const view = await renderWithRelay(
      section({
        isMailAvailable: async () => false,
        composeMail,
      } as never),
    );

    await fireEvent.press(view.getByTestId('help-send-mail'));
    await waitFor(() =>
      expect(view.getByText(/没有可用的邮件客户端/)).toBeTruthy(),
    );
    expect(view.getAllByText(/dev@agentgo\.club/).length).toBeGreaterThan(0);
    expect(composeMail).not.toHaveBeenCalled();

    await fireEvent.press(view.getByTestId('help-copy-email'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('dev@agentgo.club');
  });
  it('[mobile-diagnostics/help-feedback-share] 通过系统分享导出日志', async () => {
    const shareFile = jest.fn(async () => undefined);
    const deleteLog = jest.fn();
    const view = await renderWithRelay(
      section({ shareFile, deleteLog } as never),
    );

    await fireEvent.press(view.getByTestId('help-share-logs'));
    await waitFor(() => expect(shareFile).toHaveBeenCalledTimes(1));
    expect(shareFile).toHaveBeenCalledWith(
      bundle.uri,
      expect.objectContaining({ mimeType: 'text/plain' }),
    );
    expect(deleteLog).toHaveBeenCalledWith(bundle.uri);
    await waitFor(() =>
      expect(view.getByText(/已打开系统分享面板/)).toBeTruthy(),
    );
  });

});
