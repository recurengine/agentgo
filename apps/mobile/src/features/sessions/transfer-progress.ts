import { fillTemplate, type Messages } from '@agentgo/i18n';
import { formatFileSize } from '@agentgo/core/files';

export type TransferPhase = 'upload' | 'download';

/** 预览传输进度的展示视图；progress/total 为当前阶段的字节数。 */
export interface TransferProgressView {
  progress?: number | undefined;
  total?: number | undefined;
  transferPhase?: TransferPhase | undefined;
  /** 本次中转是否实际发生上传；决定下载阶段的百分比区间。 */
  uploaded?: boolean | undefined;
}

/**
 * 合并百分比：发生上传时上传阶段占 0–50、下载阶段占 50–100；
 * 未发生上传时下载阶段独占 0–100。
 */
export function transferPercent(state: TransferProgressView): number | undefined {
  const { progress, total } = state;
  if (progress === undefined || total === undefined || total <= 0) return undefined;
  const ratio = Math.min(1, Math.max(0, progress / total));
  if (state.transferPhase === 'upload') return 50 * ratio;
  return state.uploaded === true ? 50 + 50 * ratio : 100 * ratio;
}

export function transferLabel(state: TransferProgressView, m: Messages): string {
  if (state.progress === undefined) return m.mobile.files.transferring;
  if (state.total === undefined || state.total <= 0) {
    return fillTemplate(m.mobile.files.transferred, {
      size: formatFileSize(state.progress),
    });
  }
  const percent = transferPercent(state);
  if (percent === undefined) return m.mobile.files.transferring;
  const rounded = Math.round(percent);
  // 超大文件的第一个进度事件不应显示成 0%。
  const shown = rounded === 0 && percent > 0 ? 1 : rounded;
  return fillTemplate(m.mobile.files.transferPercent, {
    percent: Math.min(100, Math.max(0, shown)),
  });
}

/** 每次 stage 的传输标识；用于把瞬时上传进度绑定到本次预览。 */
export function createTransferId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `transfer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
