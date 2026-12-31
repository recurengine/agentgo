import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { File, Paths } from 'expo-file-system';
import { FileInbox } from '../FileInbox';
import { loadTasks } from '../file-tasks';
import { takeIncomingFiles, discardIncomingFiles } from '../../../platform/file-intake';
import type { MobileSession } from '@agentgo/core/mobile';

const mockAuthorize = jest.fn();
const mockRequest = jest.fn();
let mockReady = true;
jest.mock('../../../platform/relay-provider', () => ({
  useSharedRelay: () => ({
    request: mockRequest,
    ready: mockReady,
    desktopStatus: mockReady ? 'online' : 'offline',
  }),
}));
jest.mock('../../privacy/AiSharing', () => ({
  useAiSharing: () => ({ authorize: mockAuthorize }),
}));
jest.mock('../../../platform/file-intake', () => ({
  restoredIntakeUri: (uri: string) => uri,
  subscribeIncomingFiles: () => () => {},
  takeIncomingFiles: jest.fn(),
  discardIncomingFiles: jest.fn(async () => {}),
  pickFiles: jest.fn(async () => []),
}));

const computer = { id: 'pc', name: 'My Mac', pairingKey: 'key' };
const file = { name: 'Report.pdf', uri: new File(Paths.cache, 'report').uri, mimeType: 'application/pdf', size: 4 };
const existing = {
  title: 'Office',
  id: 'existing',
  status: 'completed',
  agentId: 'codex',
  projectId: '7',
};
const mockSent = jest.fn(async (_session: MobileSession) => {});
function Host({ scope }: { scope: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <FileInbox
      scope={scope}
      visible={visible}
      setVisible={setVisible}
      onCount={() => {}}
      computers={[computer]}
      computer={computer}
      selectComputer={async () => {}}
      onSent={mockSent}
    />
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  new File(file.uri).writeSync('%PDF');
  mockReady = true;
  jest.mocked(takeIncomingFiles).mockResolvedValueOnce([file]).mockResolvedValue([]);
  mockAuthorize.mockResolvedValue({ aiRecipientId: 'authorized' });
  mockRequest.mockImplementation(async (method) => {
    switch (method) {
      case 'list_agents':
        return { agents: [{ id: 'codex', name: 'Codex', installed: true }] };
      case 'list_sessions':
        return { sessions: [existing] };
      case 'create_file_session':
        return { session: { id: 'new', projectId: '42' } };
      case 'stage_attachment_begin':
        return { uploadId: 'upload' };
      case 'stage_attachment_chunk':
        return { accepted: 4 };
      case 'stage_attachment_commit':
        return { attachment: { id: 'file', sha256: 'sha' } };
      case 'start_turn':
        return {};
      default:
        throw new Error(method);
    }
  });
});

it('[file-inbox/intake] 开始处理前不会上传，首次授权被拒可原样重试', async () => {
  const view = await render(<Host scope="intake" />);
  await view.findByText('Codex');
  expect(view.getByText('Report.pdf')).toBeTruthy();
  expect(mockRequest.mock.calls.map((args) => args[0])).toEqual(['list_agents']);
  await fireEvent.changeText(view.getByTestId('inbox-input'), '提取数据');
  mockAuthorize.mockRejectedValueOnce(new Error('已取消共享'));
  await fireEvent.press(view.getByTestId('inbox-send'));
  await view.findByText('已取消共享');
  expect(mockRequest.mock.calls.map((args) => args[0])).toEqual([
    'list_agents',
    'create_file_session',
  ]);
  expect(discardIncomingFiles).not.toHaveBeenCalled();
  await fireEvent.press(view.getByTestId('inbox-send'));
  await waitFor(() => expect(mockSent).toHaveBeenCalledWith({ id: 'new', projectId: '42' }));
  const requests = mockRequest.mock.calls.filter(([method]) => method === 'create_file_session');
  expect(requests[1]).toEqual(requests[0]);
  expect(mockRequest).toHaveBeenCalledWith(
    'start_turn',
    expect.objectContaining({
      sessionId: 'new',
      attachmentIds: ['file'],
      input: '提取数据',
      aiRecipientId: 'authorized',
    }),
  );
  expect(discardIncomingFiles).toHaveBeenCalledWith([file]);
  expect(loadTasks('intake')).toEqual([]);
});

it('[file-inbox/offline] 离线暂存，重启及账号切换后不丢失、不跨账号发送', async () => {
  mockReady = false;
  const view = await render(<Host scope="offline" />);
  await view.findByText('Report.pdf');
  await fireEvent.changeText(view.getByTestId('inbox-input'), '保留这个任务');
  expect(view.getByTestId('inbox-send')).toBeDisabled();
  await view.unmount();
  expect(loadTasks('other')).toEqual([]);
  const restored = await render(<Host scope="offline" />);
  expect(await restored.findByDisplayValue('保留这个任务')).toBeTruthy();
  await fireEvent.press(restored.getByTestId('inbox-discard'));
  expect(loadTasks('offline')).toEqual([]);
  expect(discardIncomingFiles).toHaveBeenCalledWith([file]);
  expect(mockRequest).not.toHaveBeenCalled();
});

it('[file-inbox/intake] 多次分享各自保留独立说明，不因同名文件覆盖', async () => {
  jest.mocked(takeIncomingFiles).mockResolvedValueOnce([{ ...file, uri: 'file:///second' }]);
  const view = await render(<Host scope="multiple" />);
  await view.findByTestId('inbox-next');
  expect(loadTasks('multiple')).toHaveLength(2);
  await fireEvent.changeText(view.getByTestId('inbox-input'), '第一份');
  await fireEvent.press(view.getByTestId('inbox-next'));
  expect(view.queryByDisplayValue('第一份')).toBeNull();
  await fireEvent.changeText(view.getByTestId('inbox-input'), '第二份');
  await fireEvent.press(view.getByTestId('inbox-next'));
  expect(view.getByDisplayValue('第一份')).toBeTruthy();
  expect(mockSent).not.toHaveBeenCalled();
  expect(mockAuthorize).not.toHaveBeenCalled();
});

it('[file-inbox/submit] 选择已有会话，传输失败保留任务并终止上传', async () => {
  const view = await render(<Host scope="existing" />);
  await view.findByText('Codex');
  await fireEvent.press(view.getByTestId('inbox-session'));
  await fireEvent.press(await view.findByText('Office'));
  await fireEvent.press(view.getByText('总结要点'));
  mockRequest.mockResolvedValueOnce({ uploadId: 'first' }).mockRejectedValueOnce(new Error('断线'));
  await fireEvent.press(view.getByTestId('inbox-send'));
  await view.findByText('断线');
  expect(mockRequest).toHaveBeenCalledWith('stage_attachment_abort', {
    sessionId: 'existing',
    uploadId: 'first',
  });
  expect(mockSent).not.toHaveBeenCalled();
  expect(loadTasks('existing')).toHaveLength(1);
  await fireEvent.press(view.getByTestId('inbox-send'));
  await waitFor(() => expect(mockSent).toHaveBeenCalledWith(existing));
  expect(mockRequest.mock.calls.some(([method]) => method === 'create_file_session')).toBe(false);
  expect(mockRequest).toHaveBeenCalledWith(
    'start_turn',
    expect.objectContaining({
      sessionId: 'existing',
      input: '总结要点',
      attachmentIds: ['file'],
    }),
  );
});
