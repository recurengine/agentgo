const UUID_SEGMENT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOME_PREFIX = /^(?:\/Users|\/home|[A-Za-z]:\/Users)\/[^/]+\/(.+)$/;

/**
 * Keep the last few path segments so deep project paths fit on one line.
 * Home directories are stripped first; worktree UUID segments are shortened.
 */
export function compactProjectPath(path: string, keep = 3): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const absolute = normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized);
  if (!absolute) return path;
  const homeRelative = HOME_PREFIX.exec(normalized)?.[1] ?? null;
  const source = homeRelative ?? normalized;
  const parts = source.split('/').filter((part) => part.length > 0);
  if (parts.length === 0) return path;
  if (homeRelative === null && parts.length <= keep) return path;
  const tail = parts.slice(-keep).map((part) =>
    UUID_SEGMENT.test(part) ? `${part.slice(0, 8)}…` : part,
  );
  return `…/${tail.join('/')}`;
}
