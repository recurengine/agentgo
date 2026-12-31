import type { MobileImportSession } from '@agentgo/core/mobile';
import { compactProjectPath } from './compact-path.js';

const UUID_TITLE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPathLike(value: string): boolean {
  return (
    value.startsWith('/') ||
    value.startsWith('~/') ||
    /^[A-Za-z]:[\\/]/.test(value)
  );
}

function basename(value: string): string {
  const parts = value
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .split('/')
    .filter((part) => part.length > 0);
  return parts.at(-1) ?? value;
}

function detailOf(preview: string): { text: string; isPath: boolean } {
  if (preview === '') return { text: '', isPath: false };
  if (isPathLike(preview)) {
    return { text: compactProjectPath(preview), isPath: true };
  }
  return { text: preview, isPath: false };
}

export interface ImportSessionDisplay {
  title: string;
  detail: string;
  detailIsPath: boolean;
}

/**
 * CLI sessions often use a path or the native session id as their title and
 * repeat a path in the preview. Show a readable name on top and a compact
 * source path/preview below.
 */
export function importSessionDisplay(
  session: Pick<MobileImportSession, 'id' | 'title' | 'preview'>,
): ImportSessionDisplay {
  const title = session.title.trim();
  const preview = session.preview.trim();

  if (isPathLike(title)) {
    const name = basename(title);
    const detail =
      preview !== '' && preview !== title
        ? detailOf(preview)
        : { text: compactProjectPath(title), isPath: true };
    return {
      title: name === '' ? compactProjectPath(title) : name,
      detail: detail.text,
      detailIsPath: detail.isPath,
    };
  }

  if (UUID_TITLE.test(title)) {
    const detail = detailOf(preview);
    return {
      title: `#${title.slice(0, 8)}`,
      detail: detail.text,
      detailIsPath: detail.isPath,
    };
  }

  if (title === '') {
    const detail = detailOf(preview);
    return {
      title: detail.text === '' ? `#${session.id.slice(0, 8)}` : detail.text,
      detail: '',
      detailIsPath: false,
    };
  }

  if (preview === title) {
    return { title, detail: '', detailIsPath: false };
  }

  const detail = detailOf(preview);
  return { title, detail: detail.text, detailIsPath: detail.isPath };
}
