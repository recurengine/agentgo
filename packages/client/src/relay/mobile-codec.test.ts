import { describe, expect, it } from 'vitest';
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  EventSchema,
  EventType,
  ListSessionEventsResultSchema,
  LiveEventSchema,
  LiveEventType,
  DaemonPushSchema,
  ResponseSchema,
} from '@agentgo/proto/relay';
import type {
  MobileAgent,
  MobileEvent,
  MobileLiveEvent,
  MobileMethod,
  MobileModelAvailability,
  MobileOfficialSubscription,
  MobileProject,
  MobileProvider,
  MobileProviderUsage,
  MobileRequest,
  MobileSession,
  MobileUsageStatsResult,
} from '@agentgo/core/mobile';
import {
  decodeMobilePush,
  decodeMobileRequest,
  decodeMobileResponse,
  encodeMobilePush,
  encodeMobileRequest,
  encodeMobileResponse,
} from './mobile-codec.js';

const session: MobileSession = {
  id: 's1',
  agentId: 'claude',
  status: 'running',
  title: 'hello',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 3,
  desiredModel: { providerId: 'fake', modelId: 'm1' },
  desiredEffort: 'high',
  desiredMode: 'plan',
  projectId: 'p1',
  projectPath: '/tmp/p',
  lastSeq: 9,
  nativeContext: {
    agentId: 'claude',
    route: 'native',
    state: 'ready',
    coveredThroughSeq: 9,
  },
};

const agent: MobileAgent = {
  id: 'claude',
  name: 'Claude',
  version: '1.0.0',
  inboundProtocol: 'anthropic_messages',
  switchMode: 'perTurn',
  toolCalling: true,
  vision: true,
  reasoning: true,
  modelSwitch: true,
  installed: true,
  latestVersion: '1.1.0',
  executablePath: '/usr/bin/claude',
  loginStatus: 'authenticated',
  updateAvailable: true,
  isDefault: true,
  sessionCount: 2,
  modes: ['plan', 'acceptEdits'],
  nativeContext: {
    supported: true,
    resume: true,
    export: 'structured',
    seed: 'native-jsonl',
    persistentHome: true,
  },
};

const usageStats: MobileUsageStatsResult = {
  buckets: [
    {
      start: 1_700_000_000_000,
      inputCachedTokens: 60,
      inputUncachedTokens: 40,
      outputTokens: 10,
      turnCount: 1,
      modelRequestCount: 1,
    },
  ],
  totals: {
    inputCachedTokens: 60,
    inputUncachedTokens: 40,
    outputTokens: 10,
    turnCount: 1,
    modelRequestCount: 1,
    turnsWithUsage: 1,
  },
  agents: [{ id: 'claude', name: 'Claude' }],
  providers: [{ id: 'anthropic', name: 'Anthropic' }],
  models: [{ id: 'm1', name: 'm1' }],
};

const availability: MobileModelAvailability = {  model: { providerId: 'fake', modelId: 'm1' },
  state: 'degraded',
  reasons: ['rate_limited'],
  route: 'gateway',
  effectiveEffortLevels: ['low', 'high'],
  providerName: 'Fake',
  providerOfficial: false,
  vision: true,
};

const project: MobileProject = {
  id: 'p1',
  name: 'proj',
  path: '/tmp/p',
  currentBranch: 'dev',
  isGit: true,
  sessionCount: 1,
  branchCount: 2,
  worktreeCount: 3,
  lastSelectedAt: 1_700_000_000_000,
};

const provider: MobileProvider = {
  providerId: 'fake',
  name: 'Fake',
  presetId: 'deepseek',
  endpoints: [{ protocol: 'anthropic_messages', baseUrl: 'https://fake' }],
  models: ['m1', 'm2'],
};

const officialSubscription: MobileOfficialSubscription = {
  agentId: 'claude',
  agentName: 'Claude Code',
  providerName: 'Anthropic',
  installed: true,
  authenticated: false,
  subscriptionLogin: false,
  loginStatus: 'unauthenticated',
  planName: '',
};

const providerUsage: MobileProviderUsage = {
  ref: { kind: 'added_provider', id: 'fake' },
  state: 'available',
  reason: '',
  planName: '',
  amounts: [
    {
      id: 'cny',
      label: '人民币',
      unit: 'CNY',
      total: '110.00',
      granted: '10.00',
      toppedUp: '100.00',
      used: '0.00',
    },
  ],
  windows: [
    {
      id: 'five_hour',
      label: '5 小时',
      usedPercent: 30,
      resetsAt: 1_700_003_600_000,
      status: 'ok',
    },
    {
      id: 'weekly_limit',
      label: '每周',
      usedPercent: 100,
      resetsAt: 0,
      status: 'rate_limited',
    },
  ],
  fetchedAt: 1_700_000_000_000,
  stale: false,
  staleReason: '',
};

const failedProviderUsage: MobileProviderUsage = {
  ref: { kind: 'official_subscription', id: 'claude' },
  state: 'unavailable',
  reason: 'unauthorized',
  planName: 'Pro',
  amounts: [],
  windows: [],
  fetchedAt: 1_700_000_000_000,
  stale: true,
  staleReason: 'upstream_error',
};

const event: MobileEvent = {
  seq: 7,
  sessionId: 's1',
  turnId: 't1',
  type: 'user',
  payloadJson: '{"text":"hi"}',
  createdAt: 4,
  rowKind: 'line',
  uuid: 'u1',
  parentUuid: 'p0',
  subpath: 'subagents/a',
  isSidechain: true,
  timestamp: '2026-01-01T00:00:00Z',
  provider: 'claude',
};

const liveEvent: MobileLiveEvent = {
  sessionId: 's1',
  turnId: 't1',
  type: 'turn.delta',
  payloadJson: '{"text":"hi"}',
  createdAt: 4,
};

const requestCases: Array<[MobileMethod, Record<string, unknown>]> = [
  ['ping', {}],
  ['list_sessions', {}],
  ['list_sessions', { beforeUpdatedAt: 1_700_000_000_000, beforeSessionId: 's1', limit: 50 }],
  ['get_session', { sessionId: 's1' }],
  ['list_agents', {}],
  ['detect_agents', {}],
  ['get_ai_recipient', { sessionId: 's1' }],
  ['get_ai_recipient', { sessionId: 's1', switching: true, model: { modelId: 'a', providerId: 'fake' } }],
  ['list_models', { agentId: 'claude' }],
  [
    'start_turn',
    { sessionId: 's1', clientTurnId: 'ct1', input: 'hi', attachmentIds: ['a1', 'a2'] },
  ],
  [
    'stage_attachment_begin',
    {
      sessionId: 's1',
      clientTurnId: 'ct1',
      clientAttachmentId: 'ca1',
      name: 'a.png',
      mimeType: 'image/png',
      size: 3,
      sha256: 'h1',
    },
  ],
  ['stage_attachment_chunk', { sessionId: 's1', uploadId: 'up1', offset: 0, data: 'AQID' }],
  ['stage_attachment_commit', { sessionId: 's1', uploadId: 'up1' }],
  ['stage_attachment_abort', { sessionId: 's1', uploadId: 'up1' }],
  ['read_attachment', { sessionId: 's1', attachmentId: 'a1', offset: 10, length: 20 }],
  ['read_attachment', { sessionId: 's1', attachmentId: 'a1' }],
  ['steer_turn', { sessionId: 's1', clientMessageId: 'msg-1', input: 'keep going' }],
  ['interrupt_turn', { sessionId: 's1' }],
  ['open_url_on_computer', { url: 'http://127.0.0.1:5173/' }],
  ['respond_permission', { sessionId: 's1', permissionId: 'perm-1', allow: true }],
  [
    'respond_plan_approval',
    { sessionId: 's1', approvalId: 'approval-1', optionId: 'auto', feedback: '' },
  ],
  [
    'set_session_model',
    {
      sessionId: 's1',
      model: { providerId: 'fake', modelId: 'm1' },
      effort: 'medium',
      clientRequestId: 'req-1',
    },
  ],
  [
    'set_session_model',
    {
      sessionId: 's1',
      model: { providerId: 'openai', modelId: 'gpt-6.3-astra' },
      effort: 'ultra',
      clientRequestId: 'req-ultra',
    },
  ],
  ['set_session_mode', { sessionId: 's1', mode: 'plan' }],
  ['set_session_title', { sessionId: 's1', title: 'Renamed 会话' }],
  ['delete_session', { sessionId: 's1' }],
  ['set_session_agent', { sessionId: 's1', agentId: 'codex' }],
  [
    'set_session_agent',
    {
      sessionId: 's1',
      agentId: 'claude',
      model: { providerId: 'deepseek', modelId: 'deepseek-flash' },
      effort: 'low',
    },
  ],
  [
    'set_session_agent',
    {
      sessionId: 's1',
      agentId: 'claude',
      model: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    },
  ],
  ['list_projects', {}],
  ['record_project_selection', { projectId: 'p1' }],
  ['list_import_agents', {}],
  ['list_import_projects', { agentId: 'claude' }],
  ['list_import_projects', { agentId: 'claude', cursor: 'next-page', limit: 20 }],
  [
    'list_import_projects',
    { agentId: 'claude', registeredProjectId: 'project-1', limit: 1 },
  ],
  ['list_import_sessions', { agentId: 'claude', projectKey: '-Users-me-demo' }],
  [
    'list_import_sessions',
    { agentId: 'claude', projectKey: '-Users-me-demo', cursor: 'next-page', limit: 20 },
  ],
  [
    'import_session',
    { agentId: 'claude', projectKey: '-Users-me-demo', nativeSessionId: 'n1' },
  ],
  ['get_project', { projectId: 'p1' }],
  ['add_project', { path: '/Users/me/demo' }],
  ['browse_dirs', {}],
  ['browse_dirs', { path: '/Users/me' }],
  ['create_file_session', { clientRequestId: 'task-1', agentId: 'claude' }],
  ['create_file_session', { clientRequestId: 'task-2' }],
  ['list_project_sessions', { projectId: 'p1' }],
  [
    'create_project_session',
    {
      projectId: 'p1',
      baseBranch: 'dev',
      newBranch: 'feature',
      worktreeName: 'wt',
      agentId: 'claude',
    },
  ],
  ['create_project_session', { projectId: 'p1', baseBranch: 'dev' }],
  [
    'create_project_session',
    {
      projectId: 'p1',
      baseBranch: 'dev',
      syncWorktree: false,
      rememberSyncWorktree: true,
    },
  ],
  ['list_branches', { projectId: 'p1' }],
  ['list_worktrees', { projectId: 'p1' }],
  ['list_providers', {}],
  ['list_usages', {}],
  ['list_usages', { refresh: true }],
  ['list_usages', { refresh: false }],
  ['get_provider_usage', { providerId: 'fake' }],
  ['get_provider_usage', { providerId: 'fake', refresh: true }],
  ['get_changes', { sessionId: 's1' }],
  ['get_changes', { sessionId: 's1', knownRevision: 'mw1:abc' }],
  ['list_dir', { sessionId: 's1' }],
  [
    'list_dir',
    { sessionId: 's1', directory: 'src', knownRevision: 'mw1:dir:abc', limit: 500, after: 'a.txt' },
  ],
  ['get_change_diff', { sessionId: 's1', path: 'a.txt' }],
  ['read_workspace_file', { sessionId: 's1', path: 'a.txt' }],
  ['stage_workspace_content', { sessionId: 's1', kind: 'file', path: 'a.txt' }],
  ['stage_workspace_content', { sessionId: 's1', kind: 'diff', path: 'a.txt' }],
  [
    'stage_workspace_content',
    { sessionId: 's1', kind: 'file', path: 'a.txt', transferId: 'transfer-1' },
  ],
  ['list_commands', { sessionId: 's1', refresh: true }],
  ['list_commands', { sessionId: 's1' }],
  ['sync_subscriptions', { sessionIds: ['s1'] }],
  ['sync_subscriptions', { sessionIds: [] }],
  ['list_session_events', { sessionId: 's1', afterSeq: 0, limit: 500 }],
  ['list_session_events', { sessionId: 's1', afterSeq: 0 }],
  ['list_session_events', { sessionId: 's1', afterSeq: 0, beforeSeq: 42, limit: 20 }],
  ['list_session_events', { sessionId: 's1', afterSeq: 0, beforeSeq: 42 }],
  [
    'list_session_changes',
    { afterUpdatedAt: 3, afterSessionId: 's1', limit: 200 },
  ],
  ['list_session_changes', {}],
  ['get_storage_settings', {}],
  ['update_storage_settings', { usageRetentionMonths: 12 }],
  ['update_storage_settings', { sessionRetentionMonths: 0 }],
  ['update_storage_settings', { usageRetentionMonths: 12, sessionRetentionMonths: 0 }],
  [
    'get_usage_stats',
    {
      from: 1_700_000_000_000,
      to: 1_700_003_600_000,
      granularity: 'hour',
      agentIds: ['claude'],
      providerIds: [],
      modelIds: ['m1'],
    },
  ],
  [
    'get_usage_stats',
    {
      from: 0,
      to: 1,
      granularity: 'day',
      agentIds: [],
      providerIds: ['anthropic'],
      modelIds: [],
    },
  ],
  ['get_project_session_preferences', { projectId: 'p1' }],
  ['get_project_session_preferences', { projectId: 'p1', skipResolved: true }],
  [
    'set_project_session_default',
    { projectId: 'p1', field: 'syncWorktree', value: { syncWorktree: false } },
  ],
  [
    'set_project_session_default',
    { projectId: 'p1', field: 'model', value: { model: { providerId: 'fake', modelId: 'm1' } } },
  ],
  [
    'set_session_model',
    {
      sessionId: 's1',
      model: { providerId: 'fake', modelId: 'm1' },
      effort: 'medium',
      clientRequestId: 'remember-model',
      rememberModel: true,
    },
  ],
];

function request(method: MobileMethod, params: Record<string, unknown>): MobileRequest {
  return { kind: 'request', id: 'req-1', method, params };
}

describe('mobile relay codec — requests', () => {
  it.each(requestCases.map(([method, params]) => [method, params] as const))(
    'round-trips %s',
    (method, params) => {
      const original = request(method, params);
      expect(decodeMobileRequest(encodeMobileRequest(original))).toEqual(original);
    },
  );
});

it('[mobile-privacy/route] preserves the authorization envelope for all guarded calls', () => {
  const guarded = new Set(['start_turn', 'steer_turn', 'respond_plan_approval', 'respond_permission', 'set_session_model', 'set_session_mode']);
  for (const [method, params] of requestCases) {
    if (!guarded.delete(method)) continue;
    const original = {
      kind: 'request' as const, id: 'r', method,
      params: { ...params, aiRecipientId: 'r1', ...(method === 'set_session_model' ? { autoFallback: true } : {}) },
    };
    expect(decodeMobileRequest(encodeMobileRequest(original))).toEqual(original);
    expect(() => encodeMobileRequest({ ...original, params: { ...original.params, aiRecipientId: '' } })).toThrow();
  }
  expect(guarded.size).toBe(0);
});

const resultCases: Array<[MobileMethod, unknown]> = [
  ['ping', { pong: true }],
  ['list_sessions', { sessions: [session] }],
  [
    'list_sessions',
    {
      sessions: [session],
      hasMore: true,
      nextUpdatedAt: 1_700_000_000_000,
      nextSessionId: 's1',
    },
  ],
  ['get_session', { session, storeEpoch: 'epoch-1' }],
  ['list_agents', { agents: [agent] }],
  ['detect_agents', { agents: [agent] }],
  ['get_ai_recipient', { id: 'r1', provider: 'Example', model: 'a', origin: 'https://example.org', idle: false }],
  ['list_models', { models: [availability] }],
  [
    'list_models',
    {
      models: [availability],
      providerDefaults: [{ providerId: 'custom-1', modelId: 'kimi-k3', effort: 'high' }],
    },
  ],
  ['start_turn', { turn: { id: 't1', status: 'running' } }],
  ['stage_attachment_begin', { uploadId: 'up1' }],
  ['stage_attachment_chunk', { accepted: 1024 }],
  [
    'stage_attachment_commit',
    { attachment: { id: 'a1', name: 'a.png', mimeType: 'image/png', size: 3, sha256: 'h1' } },
  ],
  ['stage_attachment_abort', {}],
  ['read_attachment', { data: 'AQID', eof: true, totalSize: 3 }],
  ['steer_turn', { turnId: 't1', messageId: 'agentgo-steered-msg-1' }],
  ['interrupt_turn', {}],
  ['open_url_on_computer', {}],
  ['respond_permission', {}],
  ['respond_plan_approval', { accepted: true, turnId: 'turn-impl', error: '' }],
  ['set_session_model', {
    effortAdjusted: false,
    effectiveAt: 'current_turn',
    strategy: 'restart',
    turnId: 'turn-restart-1',
  }],
  ['set_session_mode', {
    effectiveAt: 'current_turn',
    strategy: 'live',
    turnId: 'turn-live-1',
  }],
  ['set_session_title', { session }],
  ['delete_session', { sessionId: 's1', warnings: ['w1', 'w2'] }],
  ['set_session_agent', { session }],
  ['list_projects', { projects: [project] }],
  ['record_project_selection', { lastSelectedAt: 1_700_000_000_123 }],
  ['get_project', { project }],
  ['add_project', { project }],
  [
    'browse_dirs',
    {
      path: '/Users/me',
      parent: '/Users',
      dirs: [{ name: 'demo', path: '/Users/me/demo' }],
    },
  ],
  [
    'browse_dirs',
    {
      path: '/Users/me',
      parent: '/Users',
      dirs: [],
      error: 'permission denied',
    },
  ],
  ['list_project_sessions', { sessions: [session] }],
  [
    'create_file_session',
    {
      session: {
        id: 's2',
        agentId: 'claude',
        status: 'completed',
        title: '',
        createdAt: 1,
        updatedAt: 1,
        lastUserMessageAt: 1,
        lastSeq: 1,
        projectPath: '/home/AgentGo/Inbox/task-1',
      } satisfies MobileSession,
    },
  ],
  ['create_project_session', { session }],
  [
    'get_project_session_preferences',
    {
      preferences: {
        defaults: { model: { providerId: 'fake', modelId: 'm1' }, effort: 'high', syncWorktree: false },
        lastUsed: { agentId: 'fake-agent' },
        resolved: { agentId: 'fake-agent', model: { providerId: 'fake', modelId: 'm1' }, effort: 'high' },
      },
    },
  ],
  ['list_branches', { branches: [{ name: 'dev', current: true }] }],
  ['list_worktrees', { worktrees: [{ path: '/tmp/wt', branch: 'dev', current: false }] }],
  [
    'list_providers',
    { providers: [provider], officialSubscriptions: [officialSubscription] },
  ],
  ['list_providers', { providers: [provider], officialSubscriptions: [] }],
  ['list_usages', { entries: [providerUsage, failedProviderUsage] }],
  ['list_usages', { entries: [] }],
  ['get_provider_usage', { usage: providerUsage }],
  ['get_provider_usage', { usage: failedProviderUsage }],
  [
    'get_changes',
    {
      changes: [
        { path: 'a.txt', status: 'M', additions: 1, deletions: 0, binary: false, truncated: false },
      ],
      error: 'oops',
      revision: 'mw1:r',
      unchanged: false,
      truncated: false,
    },
  ],
  [
    'list_dir',
    {
      entries: [
        { path: 'src', name: 'src', directory: true, size: 0, updatedAt: 0 },
        { path: 'a.txt', name: 'a.txt', directory: false, size: 3, updatedAt: 4 },
      ],
      error: 'oops',
      revision: 'mw1:dir:r',
      unchanged: false,
      hasMore: true,
      nextAfter: 'a.txt',
    },
  ],
  ['get_change_diff', { path: 'a.txt', diff: '@@', binary: false, truncated: false, revision: 'mw1:r' }],
  [
    'get_change_diff',
    {
      path: 'a.txt',
      diff: '@@',
      binary: false,
      truncated: true,
      revision: 'mw1:r',
      size: 300_000,
      sha256: 'a'.repeat(64),
      transfer: true,
      transferMaxBytes: 134_217_728,
    },
  ],
  ['read_workspace_file', { path: 'a.txt', content: 'hi', size: 2, binary: false, truncated: false }],
  [
    'read_workspace_file',
    {
      path: 'a.bin',
      content: '',
      size: 900,
      binary: true,
      truncated: false,
      sha256: 'b'.repeat(64),
      transfer: true,
      transferMaxBytes: 134_217_728,
    },
  ],
  [
    'stage_workspace_content',
    { sha256: 'c'.repeat(64), size: 300_000, binary: false },
  ],
  [
    'stage_workspace_content',
    { sha256: 'c'.repeat(64), size: 300_000, binary: false, uploaded: true },
  ],
  [
    'list_commands',
    {
      commands: [{ name: 'compact', description: 'Compact', aliases: ['c'], builtin: true }],
      state: 'ready',
      code: 'ok',
      detail: 'done',
    },
  ],
  ['sync_subscriptions', { synced: true }],
  ['list_session_events', { events: [event], lastSeq: 7, firstSeq: 3 }],
  [
    'list_session_changes',
    {
      changes: [
        { kind: 'session', changedAt: 10, session },
        { kind: 'deletion', changedAt: 11, sessionId: 's2', deletedAt: 12 },
      ],
      hasMore: true,
      nextUpdatedAt: 11,
      nextSessionId: 's2',
      storeEpoch: 'epoch-1',
    },
  ],
  [
    'get_storage_settings',
    { settings: { usageRetentionMonths: 12, sessionRetentionMonths: 0 } },
  ],
  [
    'update_storage_settings',
    { settings: { usageRetentionMonths: 0, sessionRetentionMonths: 12 } },
  ],
  [
    'list_import_agents',
    {
      agents: [
        { id: 'claude', name: 'Claude', version: '1.0.0', importable: true },
        {
          id: 'kimi',
          name: 'Kimi',
          version: '0.9.0',
          importable: false,
          unavailableReason: 'unsupported',
        },
      ],
    },
  ],
  ['list_import_agents', { agents: [] }],
  [
    'list_import_projects',
    {
      items: [
        {
          key: 'p1',
          name: 'demo',
          path: '/Users/me/demo',
          sessionCount: 2,
          updatedAt: 10,
          available: true,
        },
        {
          key: 'p2',
          name: 'gone',
          path: '/Users/me/gone',
          sessionCount: 1,
          updatedAt: 5,
          registeredProjectId: 'proj-1',
          available: false,
        },
      ],
      hasMore: true,
      nextCursor: 'next-page',
    },
  ],
  ['list_import_projects', { items: [], hasMore: false }],
  [
    'list_import_sessions',
    {
      items: [
        {
          id: 'n1',
          title: 'hello',
          preview: 'world',
          createdAt: 1,
          updatedAt: 2,
          lastUserMessageAt: 3,
          imported: false,
        },
        {
          id: 'n2',
          title: 'old',
          preview: '',
          createdAt: 1,
          updatedAt: 2,
          lastUserMessageAt: 3,
          imported: true,
          importedSessionId: 's1',
        },
      ],
      hasMore: true,
      nextCursor: 'next-page',
    },
  ],
  ['list_import_sessions', { items: [], hasMore: false }],
  ['import_session', { session, created: true, projectId: 'p1' }],
  ['import_session', { session, created: false, projectId: '' }],
  ['get_usage_stats', usageStats],
  [
    'get_usage_stats',
    {
      buckets: [],
      totals: {
        inputCachedTokens: 0,
        inputUncachedTokens: 0,
        outputTokens: 0,
        turnCount: 0,
        modelRequestCount: 0,
        turnsWithUsage: 0,
      },
      agents: [],
      providers: [],
      models: [],
    },
  ],
];

describe('mobile relay codec — responses', () => {
  it.each(resultCases.map(([method, result]) => [method, result] as const))(
    'round-trips %s',
    (method, result) => {
      const bytes = encodeMobileResponse(method, {
        kind: 'response',
        id: 'req-1',
        ok: true,
        result,
      });
      expect(decodeMobileResponse(bytes).result).toEqual(result);
    },
  );

  it.each(['completed', 'running', 'pending', 'ended'] as const)(
    'round-trips session status %s',
    (status) => {
      const bytes = encodeMobileResponse('list_sessions', {
        kind: 'response',
        id: 'req-1',
        ok: true,
        result: { sessions: [{ ...session, status }] },
      });
      expect(
        (decodeMobileResponse(bytes).result as { sessions: MobileSession[] }).sessions[0]?.status,
      ).toBe(status);
    },
  );

  it('round-trips error responses with daemon business codes', () => {
    const bytes = encodeMobileResponse('get_session', {
      kind: 'response',
      id: 'req-1',
      ok: false,
      error: 'project not found',
      errorCode: 21002,
    });
    expect(decodeMobileResponse(bytes)).toMatchObject({
      kind: 'response',
      id: 'req-1',
      ok: false,
      error: 'project not found',
      errorCode: 21002,
    });
  });

  it('returns ok for error_code 0 responses', () => {
    const bytes = encodeMobileResponse('ping', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { pong: true },
    });
    expect(decodeMobileResponse(bytes)).toMatchObject({
      kind: 'response',
      id: 'req-1',
      ok: true,
    });
  });
});

describe('mobile relay codec — push frames', () => {
  it('round-trips live_event pushes', () => {
    const bytes = encodeMobilePush({
      kind: 'live_event',
      event: liveEvent,
    });
    expect(decodeMobilePush(bytes)).toEqual({
      kind: 'live_event',
      event: liveEvent,
    });
  });

  it('round-trips change notice, catalog and resubscribe pushes', () => {
    const notice = encodeMobilePush({
      kind: 'session_events_changed',
      sessionId: 's1',
      lastSeq: 9,
    });
    expect(decodeMobilePush(notice)).toEqual({
      kind: 'session_events_changed',
      sessionId: 's1',
      lastSeq: 9,
    });

    expect(decodeMobilePush(encodeMobilePush({ kind: 'sessions_changed' }))).toEqual({
      kind: 'sessions_changed',
    });
    expect(
      decodeMobilePush(encodeMobilePush({ kind: 'resubscribe_required' })),
    ).toEqual({ kind: 'resubscribe_required' });
  });

  it('round-trips responses with the standalone response codec', () => {
    const bytes = encodeMobileResponse('list_projects', {
      kind: 'response',
      id: 'r1',
      ok: true,
      result: { projects: [] },
    });
    expect(decodeMobileResponse(bytes)).toMatchObject({
      kind: 'response',
      id: 'r1',
      ok: true,
      result: { projects: [] },
    });
  });
});

function wireEvent(type: string, rowKind: MobileEvent['rowKind']) {
  const bytes = encodeMobileResponse('list_session_events', {
    kind: 'response',
    id: 'r1',
    ok: true,
    result: {
      events: [{ ...event, type, ...(rowKind === undefined ? {} : { rowKind }) }],
      lastSeq: 1,
    },
  });
  const response = fromBinary(ResponseSchema, bytes);
  if (response.result.case !== 'listSessionEvents') {
    throw new Error('expected event result');
  }
  return response.result.value.events[0]!;
}

function wireLiveEvent(type: string) {
  const bytes = encodeMobilePush({
    kind: 'live_event',
    event: { ...liveEvent, type },
  });
  const push = fromBinary(DaemonPushSchema, bytes);
  if (push.body.case !== 'liveEvent') throw new Error('expected live event push');
  return push.body.value;
}

describe('mobile relay codec — event type enums', () => {
  it('事件与 live 帧不携带 device_id', () => {
    expect(wireEvent('user', 'line')).not.toHaveProperty('deviceId');
    expect(wireLiveEvent('turn.delta')).not.toHaveProperty('deviceId');
  });

  it('[mobile-remote-access/event-type-enum] durable 行类型使用 1–99 号段', () => {
    const cases: Array<[string, EventType]> = [
      ['user', EventType.LINE_USER],
      ['assistant', EventType.LINE_ASSISTANT],
      ['system', EventType.LINE_SYSTEM],
      ['attachment', EventType.LINE_ATTACHMENT],
    ];
    for (const [name, expected] of cases) {
      expect(wireEvent(name, 'line').type).toBe(expected);
      expect(expected).toBeGreaterThanOrEqual(1);
      expect(expected).toBeLessThan(100);
    }
  });

  it('[mobile-remote-access/event-type-enum] Daemon 生命周期使用 100 起号段', () => {
    const cases: Array<[string, EventType]> = [
      ['session.created', EventType.DAEMON_SESSION_CREATED],
      ['session.updated', EventType.DAEMON_SESSION_UPDATED],
      ['session.status.changed', EventType.DAEMON_SESSION_STATUS_CHANGED],
      ['session.ended', EventType.DAEMON_SESSION_ENDED],
      ['session.agent.changed', EventType.DAEMON_SESSION_AGENT_CHANGED],
      ['session.mode.changed', EventType.DAEMON_SESSION_MODE_CHANGED],
      ['session.model.changed', EventType.DAEMON_SESSION_MODEL_CHANGED],
      ['session.effort.changed', EventType.DAEMON_SESSION_EFFORT_CHANGED],
      ['session.native.changed', EventType.DAEMON_SESSION_NATIVE_CHANGED],
      ['turn.started', EventType.DAEMON_TURN_STARTED],
      ['turn.completed', EventType.DAEMON_TURN_COMPLETED],
      ['turn.failed', EventType.DAEMON_TURN_FAILED],
      ['turn.canceled', EventType.DAEMON_TURN_CANCELED],
      ['permission.requested', EventType.DAEMON_PERMISSION_REQUESTED],
      ['permission.resolved', EventType.DAEMON_PERMISSION_RESOLVED],
      ['plan.approval.requested', EventType.DAEMON_PLAN_APPROVAL_REQUESTED],
      ['plan.approval.resolved', EventType.DAEMON_PLAN_APPROVAL_RESOLVED],
    ];
    for (const [name, expected] of cases) {
      expect(wireEvent(name, 'daemon').type).toBe(expected);
      expect(expected).toBeGreaterThanOrEqual(100);
    }
  });

  it('[mobile-remote-access/event-type-enum] live 事件使用独立枚举', () => {
    const cases: Array<[string, LiveEventType]> = [
      ['turn.snapshot', LiveEventType.TURN_SNAPSHOT],
      ['turn.delta', LiveEventType.TURN_DELTA],
      ['turn.item.started', LiveEventType.TURN_ITEM_STARTED],
      ['turn.item.completed', LiveEventType.TURN_ITEM_COMPLETED],
      ['turn.usage', LiveEventType.TURN_USAGE],
      ['workspace.summary', LiveEventType.WORKSPACE_SUMMARY],
      ['workspace.transfer_progress', LiveEventType.WORKSPACE_TRANSFER_PROGRESS],
    ];
    for (const [name, expected] of cases) {
      expect(wireLiveEvent(name).type).toBe(expected);
    }
  });

  it('[mobile-remote-access/event-type-enum-roundtrip] 枚举解码回稳定名称', () => {
    const durableCases: Array<[string, MobileEvent['rowKind']]> = [
      ['user', 'line'],
      ['session.status.changed', 'daemon'],
      ['turn.completed', 'daemon'],
      ['permission.requested', 'daemon'],
      ['plan.approval.requested', 'daemon'],
      ['plan.approval.resolved', 'daemon'],
    ];
    for (const [name, rowKind] of durableCases) {
      const bytes = encodeMobileResponse('list_session_events', {
        kind: 'response',
        id: 'r1',
        ok: true,
        result: {
          events: [
            { ...event, type: name, ...(rowKind === undefined ? {} : { rowKind }) },
          ],
          lastSeq: 1,
        },
      });
      const decoded = decodeMobileResponse(bytes).result as { events: MobileEvent[] };
      expect(decoded.events[0]?.type).toBe(name);
    }

    const liveCases = [
      'turn.snapshot',
      'turn.delta',
      'turn.item.started',
      'turn.item.completed',
      'turn.usage',
      'workspace.summary',
      'workspace.transfer_progress',
    ];
    for (const name of liveCases) {
      const bytes = encodeMobilePush({
        kind: 'live_event',
        event: { ...liveEvent, type: name },
      });
      const decoded = decodeMobilePush(bytes);
      expect(decoded.kind === 'live_event' ? decoded.event.type : '').toBe(name);
    }
  });

  it('[mobile-remote-access/event-type-enum-unknown] 未知枚举值解码为占位类型', () => {
    const unknownEvent = create(ResponseSchema, {
      id: 'r1',
      errorCode: 0,
      result: {
        case: 'listSessionEvents',
        value: create(ListSessionEventsResultSchema, {
          events: [
            create(EventSchema, {
              seq: 1n,
              sessionId: 's1',
              type: 999 as EventType,
              payloadJson: '{}',
              createdAt: 1n,
            }),
          ],
          lastSeq: 1n,
        }),
      },
    });
    const decodedEvent = decodeMobileResponse(
      toBinary(ResponseSchema, unknownEvent),
    ).result as { events: MobileEvent[] };
    expect(decodedEvent.events[0]?.type).toBe('unknown.999');

    const unknownLive = create(DaemonPushSchema, {
      body: {
        case: 'liveEvent',
        value: create(LiveEventSchema, {
          sessionId: 's1',
          type: 999 as LiveEventType,
          payloadJson: '{}',
          createdAt: 1n,
        }),
      },
    });
    const decodedLive = decodeMobilePush(toBinary(DaemonPushSchema, unknownLive));
    expect(decodedLive.kind === 'live_event' ? decodedLive.event.type : '').toBe('unknown.999');
  });

  it('拒绝编码未登记的事件类型', () => {
    expect(() =>
      encodeMobileResponse('list_session_events', {
        kind: 'response',
        id: 'r1',
        ok: true,
        result: { events: [{ ...event, type: 'not.registered' }], lastSeq: 1 },
      }),
    ).toThrow('unknown mobile event type');
    expect(() =>
      encodeMobilePush({
        kind: 'live_event',
        event: { ...liveEvent, type: 'not.registered' },
      }),
    ).toThrow('unknown mobile live event type');
  });
});

describe('mobile relay codec — agent steering', () => {
  it.each([true, false])('round-trips steering=%s', (steering) => {
    const original: MobileAgent = { ...agent, steering };
    const bytes = encodeMobileResponse('list_agents', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { agents: [original] },
    });
    const result = decodeMobileResponse(bytes).result as { agents: MobileAgent[] };
    expect(result.agents).toEqual([original]);
  });
});

describe('[session-git-status/no-status-omitted] Session Git 状态编解码', () => {
  const withGit: MobileSession = {
    ...session,
    gitStatus: {
      state: 'unmerged',
      branch: 'feature/x',
      changeCount: 0,
      commitCount: 2,
    },
  };

  it('list_sessions 与 list_session_changes 保留 gitStatus', () => {
    const listed = encodeMobileResponse('list_sessions', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { sessions: [withGit] },
    });
    expect(
      (decodeMobileResponse(listed).result as { sessions: MobileSession[] }).sessions[0]
        ?.gitStatus,
    ).toEqual(withGit.gitStatus);

    const changes = encodeMobileResponse('list_session_changes', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: {
        changes: [{ kind: 'session', changedAt: 2, session: withGit }],
        hasMore: false,
        storeEpoch: 'epoch-1',
      },
    });
    const decoded = decodeMobileResponse(changes).result as {
      changes: Array<{ kind: 'session'; session: MobileSession }>;
    };
    expect(decoded.changes[0]?.session.gitStatus).toEqual(withGit.gitStatus);
  });

  it('[mobile-remote-access/session-git-status-omitted] 无状态时中继快照省略字段', () => {
    const bytes = encodeMobileResponse('get_session', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { session, storeEpoch: 'epoch-1' },
    });
    expect(
      (decodeMobileResponse(bytes).result as { session: MobileSession }).session.gitStatus,
    ).toBeUndefined();
  });

  it('缺失 gitStatus 时不产生字段', () => {
    const bytes = encodeMobileResponse('list_sessions', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { sessions: [session] },
    });
    expect(
      (decodeMobileResponse(bytes).result as { sessions: MobileSession[] }).sessions[0]
        ?.gitStatus,
    ).toBeUndefined();
  });
});

describe('[mobile-remote-access/session-git-branch-list] Session 当前分支编解码', () => {
  const withBranch: MobileSession = { ...session, gitBranch: 'feature/x' };

  it('list_sessions 与 list_session_changes 保留 gitBranch', () => {
    const listed = encodeMobileResponse('list_sessions', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { sessions: [withBranch] },
    });
    expect(
      (decodeMobileResponse(listed).result as { sessions: MobileSession[] }).sessions[0]
        ?.gitBranch,
    ).toBe('feature/x');

    const changes = encodeMobileResponse('list_session_changes', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: {
        changes: [{ kind: 'session', changedAt: 2, session: withBranch }],
        hasMore: false,
        storeEpoch: 'epoch-1',
      },
    });
    const decoded = decodeMobileResponse(changes).result as {
      changes: Array<{ kind: 'session'; session: MobileSession }>;
    };
    expect(decoded.changes[0]?.session.gitBranch).toBe('feature/x');
  });

  it('[mobile-remote-access/session-git-branch-catalog] 缺失或空分支时省略字段', () => {
    const bytes = encodeMobileResponse('list_sessions', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { sessions: [session, { ...session, id: 's2', gitBranch: '' }] },
    });
    const decoded = decodeMobileResponse(bytes).result as { sessions: MobileSession[] };
    expect(decoded.sessions[0]?.gitBranch).toBeUndefined();
    expect(decoded.sessions[1]?.gitBranch).toBeUndefined();
  });
});

describe('[codex-agent-adapter/model-catalog-effort-levels] 扩展 effort 编解码', () => {
  it('模型可用性保留 xhigh/max/ultra/persistent 等级', () => {
    const model: MobileModelAvailability = {
      ...availability,
      effectiveEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
    };
    const bytes = encodeMobileResponse('list_models', {
      kind: 'response',
      id: 'req-1',
      ok: true,
      result: { models: [model] },
    });
    const decoded = decodeMobileResponse(bytes);
    expect(decoded.ok).toBe(true);
    const models = (decoded.result as { models: MobileModelAvailability[] }).models;
    expect(models[0]?.effectiveEffortLevels).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
      'persistent',
    ]);
  });
});
