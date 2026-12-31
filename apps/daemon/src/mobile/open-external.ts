import { execFile } from 'node:child_process';

export interface ExternalOpenCommand {
  command: string;
  args: string[];
}

/** Platform command used to hand an HTTP(S) URL to the default browser. */
export function externalOpenCommand(
  platform: NodeJS.Platform,
  url: string,
): ExternalOpenCommand {
  if (platform === 'darwin') return { command: 'open', args: [url] };
  if (platform === 'win32') {
    return {
      command: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', url],
    };
  }
  return { command: 'xdg-open', args: [url] };
}

export function openExternalUrl(url: string): Promise<void> {
  const { command, args } = externalOpenCommand(process.platform, url);
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 10_000 }, (error) => {
      if (error !== null) reject(error);
      else resolve();
    });
  });
}
