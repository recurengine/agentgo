import { messages as zh } from '@agentgo/i18n';
import { transferLabel, transferPercent } from '../transfer-progress';

describe('[mobile-workspace/preview-upload-progress] 合并传输百分比', () => {
  it('上传阶段占 0–50%', () => {
    expect(
      transferPercent({ progress: 50, total: 100, transferPhase: 'upload' }),
    ).toBe(25);
    expect(
      transferPercent({ progress: 100, total: 100, transferPhase: 'upload' }),
    ).toBe(50);
  });

  it('发生上传后下载阶段占 50–100%', () => {
    expect(
      transferPercent({
        progress: 50,
        total: 100,
        transferPhase: 'download',
        uploaded: true,
      }),
    ).toBe(75);
    expect(
      transferPercent({
        progress: 100,
        total: 100,
        transferPhase: 'download',
        uploaded: true,
      }),
    ).toBe(100);
  });

  it('未发生上传时下载占 0–100%', () => {
    expect(
      transferPercent({
        progress: 50,
        total: 100,
        transferPhase: 'download',
        uploaded: false,
      }),
    ).toBe(50);
  });

  it('没有真实进度时显示不确定状态', () => {
    expect(transferLabel({}, zh)).toBe('传输中…');
    expect(transferLabel({ total: 100 }, zh)).toBe('传输中…');
  });

  it('超大文件的第一个进度事件不显示 0%', () => {
    expect(
      transferLabel({ progress: 1, total: 100_000_000, transferPhase: 'upload' }, zh),
    ).toBe('传输中 1%');
  });

  it('没有总量时回退为已传输字节', () => {
    expect(transferLabel({ progress: 1024, total: 0 }, zh)).toBe('已传输 1 KB');
  });
});
