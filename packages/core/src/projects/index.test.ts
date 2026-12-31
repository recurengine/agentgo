import { describe, expect, it } from 'vitest';
import {
  defaultWorktreeName,
  parseWorkspaceUnavailable,
  sanitizeWorktreeName,
  sortProjectsForNewSession,
  workspaceUnavailableMessage,
} from './index.js';

describe('project worktree naming', () => {
  it('branch slashes map to dashes', () => {
    expect(defaultWorktreeName('feature/login')).toBe('feature-login');
    expect(defaultWorktreeName('main')).toBe('main');
  });

  it('sanitizes unsafe names and rejects empty/traversal', () => {
    expect(sanitizeWorktreeName(' feature/login ')).toBe('feature-login');
    expect(sanitizeWorktreeName('a b')).toBe('a-b');
    expect(() => sanitizeWorktreeName('')).toThrow();
    expect(() => sanitizeWorktreeName('..')).toThrow();
  });
});

describe('new-session project ordering', () => {
  it('[projects-workspaces/new-session-project-recency-order] sorts selected projects first and keeps the rest stable', () => {
    const projects = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B', lastSelectedAt: 20n },
      { id: 'c', name: 'C' },
      { id: 'd', name: 'D', lastSelectedAt: 40n },
      { id: 'e', name: 'E', lastSelectedAt: 20n },
    ];

    expect(sortProjectsForNewSession(projects).map((project) => project.id)).toEqual([
      'd',
      'b',
      'e',
      'a',
      'c',
    ]);
  });

  it('keeps an empty list and treats an absent selection as unselected', () => {
    expect(sortProjectsForNewSession([])).toEqual([]);
    expect(
      sortProjectsForNewSession([
        { id: 'a' },
        { id: 'b', lastSelectedAt: undefined },
      ]).map((project) => project.id),
    ).toEqual(['a', 'b']);
  });
});

describe('workspace unavailable message', () => {
  it('round-trips reason and path', () => {
    const message = workspaceUnavailableMessage('not_found', '/Users/me/projects/demo-app');
    expect(message).toBe('workspace directory is unavailable (not_found): /Users/me/projects/demo-app');
    expect(parseWorkspaceUnavailable(message)).toEqual({
      reason: 'not_found',
      path: '/Users/me/projects/demo-app',
    });
  });

  it('keeps separators and special characters inside the path', () => {
    const path = '/tmp/a): b/$& c';
    const parsed = parseWorkspaceUnavailable(workspaceUnavailableMessage('not_directory', path));
    expect(parsed).toEqual({ reason: 'not_directory', path });
  });

  it('ignores other messages', () => {
    expect(parseWorkspaceUnavailable('codex app-server is not running')).toBeUndefined();
    expect(parseWorkspaceUnavailable('workspace directory is unavailable: /tmp/x')).toBeUndefined();
    expect(parseWorkspaceUnavailable('workspace directory is unavailable (NOT-FOUND): /tmp/x')).toBeUndefined();
    expect(parseWorkspaceUnavailable('workspace directory is unavailable (not_found): ')).toBeUndefined();
  });
});
