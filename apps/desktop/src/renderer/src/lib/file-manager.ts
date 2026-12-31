import type { Messages } from '@agentgo/i18n';

/**
 * Platform-specific label for revealing a workspace file in the system file
 * manager: Finder on macOS, Explorer on Windows, generic file manager elsewhere.
 */
export function revealInFileManagerLabel(
  copy: Messages['desktop']['sessions'],
  platform: NodeJS.Platform | undefined = detectPlatform(),
): string {
  if (platform === 'darwin') return copy.revealInFinder;
  if (platform === 'win32') return copy.revealInExplorer;
  return copy.revealInFileManager;
}

function detectPlatform(): NodeJS.Platform {
  const exposed = typeof window === 'undefined' ? undefined : window.agentgo?.platform;
  if (exposed !== undefined) return exposed;
  const name = typeof navigator === 'undefined' ? '' : navigator.platform;
  if (/mac/i.test(name)) return 'darwin';
  if (/win/i.test(name)) return 'win32';
  return 'linux';
}
