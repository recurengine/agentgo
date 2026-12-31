import { extname, resolve, sep } from 'node:path';

export function resolveRendererFile(root: string, requestUrl: string): string | null {
  let pathname: string;
  try {
    const url = new URL(requestUrl);
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (pathname === '/' || pathname.length === 0) pathname = '/index.html';
  const resolvedRoot = resolve(root);
  const file = resolve(resolvedRoot, `.${pathname}`);
  if (file !== resolvedRoot && !file.startsWith(`${resolvedRoot}${sep}`)) return null;
  return file;
}

export function windowUrl(devServerUrl: string | undefined): string {
  if (devServerUrl !== undefined && devServerUrl.length > 0) return devServerUrl;
  return 'app://agentgo/index.html';
}

export function contentType(file: string): string {
  switch (extname(file)) {
    case '.html':
      return 'text/html';
    case '.js':
      return 'text/javascript';
    case '.mjs':
      return 'text/javascript';
    case '.css':
      return 'text/css';
    case '.svg':
      return 'image/svg+xml';
    case '.json':
      return 'application/json';
    default:
      return 'application/octet-stream';
  }
}
