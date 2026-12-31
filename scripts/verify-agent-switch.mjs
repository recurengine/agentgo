#!/usr/bin/env node
/**
 * Real-Agent A -> B -> A context switch verification.
 *
 * Each case gets a fresh Daemon home and a fresh custom DeepSeek provider.
 * The script asserts both the model-visible recall and the native ledgers:
 *   native_context, native_transfer, durable event, Claude JSONL chain,
 *   and (optionally) the ACP JSON-RPC wire captured through a stdio proxy.
 *
 * Usage:
 *   pnpm tsx scripts/verify-agent-switch.mjs --case c-q-c
 *   pnpm tsx scripts/verify-agent-switch.mjs --list
 */
import { execFileSync } from 'node:child_process';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDaemonClient } from '@agentgo/client/daemon';
import { EffortLevel, Protocol } from '@agentgo/proto/daemon';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}
const caseName = option('--case');
const modelId = option('--model', process.env.SWITCH_SMOKE_MODEL ?? 'deepseek-flash');
const baseUrl = option('--base-url', process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com');
const apiKey = process.env.DEEPSEEK_API_KEY;
const keepHome = args.includes('--keep');
const turnTimeoutMs = Number(option('--turn-timeout', '240000'));
const turnGapMs = Number(option('--turn-gap', '1000'));

const AGENT_ALIASES = {
  claude: ['claude'],
  codex: ['codex'],
  gemini: ['gemini'],
  qwen: ['qwen'],
  opencode: ['opencode'],
  kimi: ['kimi'],
  deepseek: ['deepseek', 'dsh'],
};
const ACP_ARGS = {
  gemini: ['--experimental-acp'],
  qwen: ['--acp'],
  opencode: ['acp'],
  kimi: ['acp'],
  deepseek: ['--profile', 'acp'],
};
const REAL_BIN = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'gemini',
  qwen: 'qwen',
  opencode: 'opencode',
  kimi: 'kimi',
  deepseek: 'dsh',
};

const tokens = {
  alpha: randomBytes(3).toString('hex'),
  bravo: randomBytes(3).toString('hex'),
  charlie: randomBytes(3).toString('hex'),
  canary: `canary-${randomBytes(4).toString('hex')}`,
};
const t1 = `这是上下文切换测试。请在本对话中使用两个代号：ALPHA 是 ${tokens.alpha}，CANARY 是 ${tokens.canary}。不要使用任何工具，不要写入文件或记忆。只回复 OK。`;
const t2 = `这是上下文切换测试。请在本对话中使用代号 BRAVO 是 ${tokens.bravo}。另外，刚才的 ALPHA 是多少？不要使用任何工具，不要写入文件或记忆。只回复：ALPHA=<值> BRAVO=<值>。`;
const t3 = 'BRAVO 是多少？它是在哪个 Agent 里告诉你的？不要使用任何工具。只回复：BRAVO=<值> AGENT=<名称>。';
const t4 = '再复述一次 BRAVO 的值。不要使用任何工具。';
const t5 = 'ALPHA 和 BRAVO 分别是什么？分别是在哪个 Agent 里说的？不要使用任何工具。';
const t3multi = `这是上下文切换测试。请在本对话中使用代号 CHARLIE 是 ${tokens.charlie}。另外，BRAVO 是多少？不要使用任何工具，不要写入文件或记忆。只回复：BRAVO=<值> CHARLIE=<值>。`;
const t4multi = 'CHARLIE 是多少？它是在哪个 Agent 里告诉你的？不要使用任何工具。只回复：CHARLIE=<值> AGENT=<名称>。';
const t5multi = 'CHARLIE 是多少？它最早是在哪个 Agent 里告诉你的？不要使用任何工具。';
const t6multi = '再复述一次 CHARLIE 的值。不要使用任何工具。';

function completed(agent, prompt, expected) {
  return { agent, prompt, expected: { status: 'completed', ...expected } };
}
function switchCase(turns, extra = {}) {
  return { turns, ...extra };
}

const CASES = {
  'c-q-c': switchCase(
    [
      completed('claude', t1, {}),
      completed('qwen', t2, { includes: [tokens.alpha, tokens.bravo] }),
      completed('claude', t3, { includes: [tokens.bravo], mentions: ['qwen'] }),
      completed('claude', t4, { includes: [tokens.bravo] }),
    ],
    { claudeDelta: true },
  ),
  'o-c-o': switchCase(
    [
      completed('opencode', t1, {}),
      completed('claude', t2, { includes: [tokens.alpha, tokens.bravo] }),
      completed('opencode', t3, { includes: [tokens.bravo], mentions: ['claude'] }),
      completed('opencode', t4, { includes: [tokens.bravo] }),
    ],
    { wire: { agent: 'opencode', expectResume: true } },
  ),
  'g-c-g': switchCase(
    [
      completed('gemini', t1, {}),
      completed('claude', t2, { includes: [tokens.alpha, tokens.bravo] }),
      {
        agent: 'gemini',
        prompt: t3,
        expected: { status: 'failed', code: 'native_resume_failed' },
      },
      completed('gemini', t5, { includes: [tokens.alpha, tokens.bravo] }),
      completed('gemini', t4, { includes: [tokens.bravo] }),
    ],
    { wire: { agent: 'gemini', expectResume: false }, failClosed: true },
  ),
  'o-c-o-fail': switchCase(
    [
      completed('opencode', t1, {}),
      completed('claude', t2, { includes: [tokens.alpha, tokens.bravo] }),
      {
        agent: 'opencode',
        prompt: t3,
        expected: { status: 'failed', code: 'native_resume_failed' },
      },
      completed('opencode', t5, { includes: [tokens.alpha, tokens.bravo] }),
      completed('opencode', t4, { includes: [tokens.bravo] }),
    ],
    {
      wire: {
        agent: 'opencode',
        expectResume: true,
        failMethods: ['session/resume'],
        failOnce: true,
      },
      failClosed: true,
    },
  ),
  'x-o-x': switchCase([
    completed('codex', t1, {}),
    completed('opencode', t2, { includes: [tokens.alpha, tokens.bravo] }),
    completed('codex', t3, { includes: [tokens.bravo], mentions: ['opencode'] }),
    completed('codex', t4, { includes: [tokens.bravo] }),
  ]),
  'q-x-q': switchCase([
    completed('qwen', t1, {}),
    completed('codex', t2, { includes: [tokens.alpha, tokens.bravo] }),
    completed('qwen', t3, { includes: [tokens.bravo], mentions: ['codex'] }),
    completed('qwen', t4, { includes: [tokens.bravo] }),
  ]),
  'o-q-o': switchCase([
    completed('opencode', t1, {}),
    completed('qwen', t2, { includes: [tokens.alpha, tokens.bravo] }),
    completed('opencode', t3, { includes: [tokens.bravo], mentions: ['qwen'] }),
    completed('opencode', t4, { includes: [tokens.bravo] }),
  ]),
  'k-o-k': switchCase([
    completed('kimi', t1, {}),
    completed('opencode', t2, { includes: [tokens.alpha, tokens.bravo] }),
    completed('kimi', t3, { includes: [tokens.bravo], mentions: ['opencode'] }),
    completed('kimi', t4, { includes: [tokens.bravo] }),
  ]),
  'd-q-d': switchCase([
    completed('deepseek', t1, {}),
    completed('qwen', t2, { includes: [tokens.alpha, tokens.bravo] }),
    completed('deepseek', t3, { includes: [tokens.bravo], mentions: ['qwen'] }),
    completed('deepseek', t4, { includes: [tokens.bravo] }),
  ]),
  'c-q-x-q-c': switchCase(
    [
      completed('claude', t1, {}),
      completed('qwen', t2, { includes: [tokens.alpha, tokens.bravo] }),
      completed('codex', t3multi, { includes: [tokens.bravo, tokens.charlie] }),
      completed('qwen', t4multi, { includes: [tokens.charlie], mentions: ['codex'] }),
      completed('claude', t5multi, { includes: [tokens.charlie], mentions: ['codex'] }),
      completed('claude', t6multi, { includes: [tokens.charlie] }),
    ],
    { claudeDelta: true, multiHop: true },
  ),
};

if (args.includes('--list')) {
  console.log(Object.keys(CASES).join('\n'));
  process.exit(0);
}
if (caseName === undefined) {
  console.error('usage: pnpm tsx scripts/verify-agent-switch.mjs --case <name> [--keep]');
  console.error(`cases: ${Object.keys(CASES).join(', ')}`);
  process.exit(2);
}
const definition = CASES[caseName];
if (definition === undefined) {
  console.error(`unknown case: ${caseName}`);
  process.exit(2);
}
if (apiKey === undefined || apiKey.length === 0) {
  console.error('DEEPSEEK_API_KEY is required');
  process.exit(2);
}

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const resultsDir = resolve(
  option('--results-dir', join('/tmp', 'agentgo-agent-switch', `${caseName}-${timestamp}`)),
);
const home = await mkdtemp(join(tmpdir(), `agentgo-switch-${caseName}-`));
const endpointFile = join(home, 'endpoint.json');
const wirePath = definition.wire === undefined ? null : join(resultsDir, `wire-${definition.wire.agent}.jsonl`);
const checks = [];

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  return Boolean(ok);
}
function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
function eventText(event) {
  try {
    const payload = JSON.parse(event.payloadJson);
    if (event.type === 'turn.delta') return typeof payload.text === 'string' ? payload.text : '';
    if (event.type === 'assistant') {
      const content = payload.message?.content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        return content
          .filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('');
      }
      if (typeof payload.text === 'string') return payload.text;
    }
  } catch {
    // ignore malformed payloads
  }
  return '';
}
function normalized(text) {
  return String(text ?? '').toLowerCase();
}
function includesToken(text, token) {
  return normalized(text).includes(normalized(token));
}
function mentionsAgent(text, agent) {
  return (AGENT_ALIASES[agent] ?? [agent]).some((alias) =>
    normalized(text).includes(normalized(alias)),
  );
}
function which(binary) {
  return execFileSync('/usr/bin/which', [binary], { encoding: 'utf8' }).trim();
}

async function waitFor(checkFn, timeout = 30_000, interval = 50) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await checkFn();
    if (value) return value;
    await sleep(interval);
  }
  throw new Error('timed out waiting for daemon');
}

async function readEndpoint() {
  if (!existsSync(endpointFile)) return null;
  try {
    return JSON.parse(await readFile(endpointFile, 'utf8'));
  } catch {
    return null;
  }
}

function wireEnv() {
  if (definition.wire === undefined) return {};
  const agent = definition.wire.agent;
  const envName = `AGENTGO_${agent.toUpperCase()}_BIN`;
  const argsName = `AGENTGO_${agent.toUpperCase()}_ACP_ARGS`;
  const real = which(REAL_BIN[agent]);
  const proxyArgs = [
    '--real',
    real,
    '--log',
    wirePath,
    ...(definition.wire.failMethods ?? []).flatMap((method) => ['--fail', method]),
    ...(definition.wire.failOnce === true
      ? ['--fail-once', '--fail-marker', join(resultsDir, 'resume-failed.once')]
      : []),
    ...(ACP_ARGS[agent] ?? []).flatMap((arg) => ['--arg', arg]),
  ];
  return {
    [envName]: process.execPath,
    [argsName]: [join(root, 'scripts', 'agent-wire-proxy.mjs'), ...proxyArgs].join(' '),
  };
}

function summaryWire(agent, start, end) {
  if (wirePath === null) return null;
  const text = existsSync(wirePath) ? readFileSyncUtf8(wirePath) : '';
  const entries = text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((entry) => entry !== null && entry.t >= start && entry.t <= end);
  const requests = entries
    .filter((entry) => entry.dir === 'in' && entry.msg?.method !== undefined)
    .map((entry) => entry.msg);
  const promptText = requests
    .filter((message) => message.method === 'session/prompt')
    .flatMap((message) => message.params?.prompt ?? [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
  const resume = requests.find(
    (message) => message.method === 'session/resume' || message.method === 'session/load',
  );
  return {
    requestCount: requests.length,
    methods: requests.map((message) => message.method),
    resume: resume === undefined ? null : {
      method: resume.method,
      sessionId: resume.params?.sessionId ?? null,
    },
    newSession: requests.some((message) => message.method === 'session/new'),
    promptCalls: requests.filter((message) => message.method === 'session/prompt').length,
    promptText,
    injectedFailure: entries.some((entry) => entry.injected === true),
  };
}
function readFileSyncUtf8(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

async function findClaudeTranscript(sessionId) {
  const base = join(home, 'agents', 'claude', sessionId);
  const stack = [base];
  while (stack.length > 0) {
    const dir = stack.pop();
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) return full;
    }
  }
  return null;
}

async function inspectClaudeTranscript(sessionId) {
  const file = await findClaudeTranscript(sessionId);
  if (file === null) return { ok: false, reason: 'claude transcript not found' };
  const lines = (await readFile(file, 'utf8'))
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((line) => line !== null);
  const synthetic = lines
    .map((line, index) => ({ line, index }))
    .filter(
      ({ line }) =>
        line.agentgoSynthetic === true &&
        typeof line.agentgoTransferId === 'string' &&
        (line.type === 'user' || line.type === 'assistant'),
    );
  if (synthetic.length === 0) return { ok: false, reason: 'no synthetic lines', file };
  const transferId = synthetic.at(-1).line.agentgoTransferId;
  const batch = synthetic.filter(({ line }) => line.agentgoTransferId === transferId);
  const first = batch[0];
  const last = batch.at(-1);
  const previousLeaf = [...lines.slice(0, first.index)]
    .reverse()
    .find((line) => line.type === 'last-prompt' && typeof line.leafUuid === 'string');
  const marker = lines[last.index + 1];
  const nextReal = lines
    .slice(last.index + 2)
    .find((line) => line.type === 'user' && line.agentgoSynthetic !== true);
  const texts = batch.map(({ line }) => {
    const content = line.message?.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .filter((block) => block?.type === 'text')
      .map((block) => block.text)
      .join('');
  });
  const userTexts = batch
    .filter(({ line }) => line.type === 'user')
    .map(({ line }) => {
      const content = line.message?.content;
      if (typeof content === 'string') return content;
      if (!Array.isArray(content)) return '';
      return content
        .filter((block) => block?.type === 'text')
        .map((block) => block.text)
        .join('');
    });
  const turn1InDelta = userTexts.some((text) => text.includes(t1));
  const turn2InDelta = userTexts.some((text) => text.includes(t2));
  return {
    ok:
      previousLeaf?.leafUuid === first.line.parentUuid &&
      marker?.type === 'last-prompt' &&
      marker?.leafUuid === last.line.uuid &&
      nextReal?.parentUuid === last.line.uuid &&
      !turn1InDelta &&
      turn2InDelta,
    file,
    transferId,
    batchLines: batch.length,
    chainedToPreviousLeaf: previousLeaf?.leafUuid === first.line.parentUuid,
    leafUpdated: marker?.type === 'last-prompt' && marker?.leafUuid === last.line.uuid,
    nextUserFollowsLeaf: nextReal?.parentUuid === last.line.uuid,
    turn1InDelta,
    turn2InDelta,
    texts,
  };
}

function readDb(sessionId) {
  const file = join(home, 'daemon', 'state.db');
  const db = new DatabaseSync(file);
  try {
    const contexts = db
      .prepare(
        `SELECT agent_id, route, kind, native_session_id, state,
                covered_through_seq, storage_root, workspace_path
         FROM native_context WHERE session_id = ? ORDER BY agent_id`,
      )
      .all(sessionId);
    const transfers = db
      .prepare(
        `SELECT id, agent_id, source_agent_id, mode, strategy, from_seq, to_seq,
                status, marker, error_json, created_at, completed_at
         FROM native_transfer WHERE session_id = ? ORDER BY created_at`,
      )
      .all(sessionId);
    const events = db
      .prepare(
        `SELECT seq, type, turn_id, provider, row_kind, payload_json
         FROM event WHERE session_id = ? ORDER BY seq`,
      )
      .all(sessionId);
    return { contexts, transfers, events };
  } finally {
    db.close();
  }
}

async function main() {
  await mkdir(resultsDir, { recursive: true });
  const daemon = spawn(
    process.execPath,
    ['--import', 'tsx', join(root, 'apps/daemon/src/main.ts')],
    {
      cwd: root,
      env: {
        ...process.env,
        AGENTGO_HOME: home,
        ...wireEnv(),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stderr = '';
  daemon.stderr.setEncoding('utf8');
  daemon.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  daemon.stdout.on('data', () => undefined);

  let sessionId = null;
  const turns = [];
  const switches = [];
  const permissions = [];
  let report = null;
  try {
    const endpoint = await waitFor(readEndpoint);
    const client = createDaemonClient({
      baseUrl: `http://127.0.0.1:${endpoint.port}`,
      token: endpoint.token,
    });
    const custom = await client.upsertCustomProvider({
      name: `Switch Verify ${caseName}`,
      apiKey,
      endpoints: [
        { protocol: Protocol.OPENAI_CHAT, baseUrl },
        { protocol: Protocol.ANTHROPIC_MESSAGES, baseUrl: `${baseUrl.replace(/\/$/, '')}/anthropic` },
        { protocol: Protocol.OPENAI_RESPONSES, baseUrl },
      ],
      models: [
        {
          modelId,
          upstreamModelId: modelId,
          capabilities: {
            toolCalling: true,
            vision: false,
            reasoning: true,
            contextWindow: 1_048_576n,
            effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
          },
          bindings: [
            { protocol: Protocol.OPENAI_CHAT, upstreamModelId: modelId },
            { protocol: Protocol.ANTHROPIC_MESSAGES, upstreamModelId: modelId },
            { protocol: Protocol.OPENAI_RESPONSES, upstreamModelId: modelId },
          ],
        },
      ],
    });
    const providerId = custom.provider?.providerId;
    if (providerId === undefined) throw new Error('custom provider was not created');
    const created = await client.createSession({
      agentId: definition.turns[0].agent,
      model: { providerId, modelId },
      effort: EffortLevel.MEDIUM,
    });
    sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session was not created');

    let afterSeq = 0n;
    let currentAgent = definition.turns[0].agent;
    async function runTurn(prompt) {
      let streamed = '';
      let durable = '';
      let terminal = null;
      let failure = null;
      let error = null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), turnTimeoutMs);
      const subscription = (async () => {
        try {
          for await (const response of client.subscribeEvents(
            { sessionId, afterSeq },
            { signal: controller.signal },
          )) {
            const event = response.event;
            if (event === undefined) continue;
            afterSeq = event.seq;
            if (event.type === 'turn.delta') streamed += eventText(event);
            else if (event.type === 'assistant') {
              const text = eventText(event);
              if (text.length > 0) durable += text;
            } else if (event.type === 'permission.requested') {
              const payload = JSON.parse(event.payloadJson);
              const detail = String(payload.detail ?? '');
              // The prompt asks models not to use tools. Deny the known
              // memory/config writers as a safety net so a real CLI can never
              // modify the user's home during the test.
              const allow = !/save_memory|memory|GEMINI\.md|\.claude|\.codex|\.config/i.test(
                detail,
              );
              permissions.push({ detail, allow });
              await client
                .respondPermission({
                  sessionId,
                  permissionId: payload.permissionId,
                  allow,
                })
                .catch(() => undefined);
            } else if (event.type === 'turn.completed') {
              terminal = 'completed';
              break;
            } else if (event.type === 'turn.failed' || event.type === 'turn.canceled') {
              terminal = event.type === 'turn.failed' ? 'failed' : 'canceled';
              try {
                failure = JSON.parse(event.payloadJson);
              } catch {
                failure = { code: null, message: null };
              }
              break;
            }
          }
        } catch (caught) {
          error = caught instanceof Error ? caught.message : String(caught);
        } finally {
          clearTimeout(timer);
        }
      })();
      try {
        await client.startTurn({
          sessionId,
          clientTurnId: `${caseName}-${turns.length}-${Date.now()}`,
          input: prompt,
        });
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
        controller.abort();
      }
      await subscription;
      return { terminal, failure, error, text: durable.length > 0 ? durable : streamed };
    }

    for (const [index, turn] of definition.turns.entries()) {
      if (index > 0) await sleep(turnGapMs);
      if (index > 0 && turn.agent !== currentAgent) {
        const from = currentAgent;
        const switched = await client.setSessionAgent({ sessionId, agentId: turn.agent });
        const actual = switched.session?.agentId ?? null;
        switches.push({ from, to: turn.agent, actual });
        check(
          `switch ${from}->${turn.agent}`,
          actual === turn.agent,
          { actual },
        );
        currentAgent = actual ?? turn.agent;
      }
      const wireStart = Date.now();
      const result = await runTurn(turn.prompt);
      const wireEnd = Date.now() + 300;
      await sleep(300);
      const wire = summaryWire(turn.agent, wireStart, wireEnd);
      const record = {
        index,
        agent: turn.agent,
        prompt: turn.prompt,
        terminal: result.terminal,
        failure: result.failure,
        error: result.error,
        text: result.text,
        expected: turn.expected,
        wire,
      };
      turns.push(record);
      const expected = turn.expected;
      check(
        `turn ${index + 1} status`,
        result.terminal === expected.status,
        { expected: expected.status, actual: result.terminal, failure: result.failure, error: result.error },
      );
      if (expected.status === 'completed') {
        for (const token of expected.includes ?? []) {
          check(
            `turn ${index + 1} includes ${token}`,
            includesToken(result.text, token),
            { text: result.text.slice(0, 800) },
          );
        }
        for (const agent of expected.mentions ?? []) {
          check(
            `turn ${index + 1} mentions ${agent}`,
            mentionsAgent(result.text, agent),
            { text: result.text.slice(0, 800) },
          );
        }
        for (const token of expected.excludes ?? []) {
          check(
            `turn ${index + 1} excludes ${token}`,
            !includesToken(result.text, token),
            { text: result.text.slice(0, 800) },
          );
        }
      } else if (expected.status === 'failed') {
        check(
          `turn ${index + 1} failure code`,
          result.failure?.code === expected.code,
          { expected: expected.code, actual: result.failure },
        );
      }
      if (result.terminal === 'failed' && expected.status !== 'failed') {
        break;
      }
    }

    await sleep(300);
    daemon.kill('SIGTERM');
    await new Promise((resolvePromise) => {
      const timer = setTimeout(resolvePromise, 8_000);
      daemon.once('exit', () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
    await sleep(300);

    const db = readDb(sessionId);
    const finalContexts = db.contexts;
    const finalTransfers = db.transfers;
    const agents = [...new Set(definition.turns.map((turn) => turn.agent))];

    for (const agent of agents) {
      const context = finalContexts.find((row) => row.agent_id === agent);
      check(`context ${agent} exists`, context !== undefined, null);
      check(`context ${agent} ready`, context?.state === 'ready', context);
      check(`context ${agent} covered`, Number(context?.covered_through_seq ?? 0) > 0, context);
    }
    const unfinished = finalTransfers.filter((row) =>
      ['pending', 'transferring', 'injected'].includes(row.status),
    );
    check('no unfinished transfers', unfinished.length === 0, unfinished);

    if (definition.failClosed === true) {
      const failedDelta = finalTransfers.find(
        (row) =>
          row.status === 'failed' &&
          row.mode === 'delta' &&
          row.error_json !== null,
      );
      check('fail-closed delta transfer failed', failedDelta !== undefined, finalTransfers);
      const recovery = finalTransfers.find(
        (row) => row.status === 'committed' && row.mode === 'full' && row.from_seq === 0,
      );
      check('fail-closed followed by full seed', recovery !== undefined, finalTransfers);
    } else {
      check(
        'has full seed transfer',
        finalTransfers.some((row) => row.mode === 'full' && row.status === 'committed'),
        finalTransfers,
      );
      check(
        'has committed delta transfer',
        finalTransfers.some((row) => row.mode === 'delta' && row.status === 'committed'),
        finalTransfers,
      );
      check(
        'no failed transfer',
        finalTransfers.every((row) => row.status !== 'failed'),
        finalTransfers,
      );
    }

    const switchEvents = db.events.filter((event) => event.type === 'session.agent.changed');
    check(
      'agent.changed event count',
      switchEvents.length === switches.length,
      { expected: switches.length, actual: switchEvents.length },
    );
    for (const item of switches) {
      let payload = {};
      const event = switchEvents.find((candidate) => {
        try {
          payload = JSON.parse(candidate.payload_json);
        } catch {
          payload = {};
        }
        return payload.agentId === item.to && payload.previousAgentId === item.from;
      });
      check(`agent.changed ${item.from}->${item.to}`, event !== undefined, payload);
    }

    const assistantTexts = [];
    for (const event of db.events) {
      if (event.row_kind !== 'line' || event.type !== 'assistant') continue;
      const text = eventText({ type: 'assistant', payloadJson: event.payload_json });
      if (text.trim().length > 0) assistantTexts.push(text);
    }
    const duplicateAssistant = assistantTexts.find(
      (text, index) =>
        index > 0 &&
        text.trim().length > 20 &&
        text.trim() === assistantTexts[index - 1]?.trim(),
    );
    check('no duplicated assistant line', duplicateAssistant === undefined, duplicateAssistant ?? null);
    check(
      'no injected transcript text in durable events',
      !db.events.some((event) => event.payload_json.includes('[Conversation transcript]')),
      null,
    );
    check(
      'no No-response-requested artifact',
      !assistantTexts.some((text) => text.includes('No response requested.')),
      null,
    );

    if (definition.claudeDelta === true) {
      const transcript = await inspectClaudeTranscript(sessionId);
      check('claude delta transcript', transcript.ok, transcript);
      if (transcript.file !== undefined) {
        check(
          'claude delta excludes turn-1 user prompt',
          transcript.turn1InDelta === false,
          transcript,
        );
        check(
          'claude delta includes turn-2 user prompt',
          transcript.turn2InDelta === true,
          transcript,
        );
      }
    }

    if (definition.wire !== undefined) {
      const switchTurnIndex = turns.findIndex(
        (turn) => turn.index > 0 && turn.agent === definition.wire.agent && turn.wire !== null,
      );
      const backTurn = turns.find(
        (turn) =>
          turn.index > 0 &&
          turn.agent === definition.wire.agent &&
          turn.expected.status === 'completed' &&
          turn.index > 1,
      );
      if (switchTurnIndex >= 0 && backTurn !== undefined) {
        const wire = backTurn.wire ?? {};
        if (definition.wire.expectResume === true && definition.failClosed !== true) {
          check('wire resume/load called', wire.resume !== null, wire);
          const agentContext = finalContexts.find(
            (row) => row.agent_id === definition.wire.agent,
          );
          check(
            'wire resume uses ledger session id',
            wire.resume !== null &&
              wire.resume.sessionId === agentContext?.native_session_id,
            { resume: wire.resume, context: agentContext },
          );
        }
        if (definition.failClosed === true) {
          const failedTurn = turns.find((turn) => turn.expected.status === 'failed');
          if (failedTurn !== undefined) {
            const failedWire = failedTurn.wire ?? {};
            check(
              'fail-closed turn sent no prompt',
              failedWire.promptCalls === 0 && failedWire.newSession !== true,
              failedWire,
            );
            if (definition.wire.failMethods !== undefined) {
              check(
                'fail-closed resume was attempted',
                (failedWire.methods ?? []).includes('session/resume'),
                failedWire,
              );
            }
          }
        }
        const promptText = wire.promptText ?? '';
        const hasTurn1UserLine = promptText.includes(`User: ${t1}`);
        const hasTurn2UserLine = promptText.includes(`User: ${t2}`);
        if (definition.failClosed === true) {
          check(
            'wire recovery full seed includes turn-1 user prompt',
            hasTurn1UserLine && hasTurn2UserLine,
            { promptText: promptText.slice(0, 2500) },
          );
        } else {
          check(
            'wire delta excludes turn-1 user prompt',
            !hasTurn1UserLine && hasTurn2UserLine,
            { promptText: promptText.slice(0, 2500) },
          );
        }
        check(
          'wire prompt includes bravo',
          includesToken(promptText, tokens.bravo),
          { promptText: promptText.slice(0, 2500) },
        );
      }
    }

    const pass = checks.every((item) => item.ok);
    report = {
      case: caseName,
      sessionId,
      model: { providerId, modelId, baseUrl },
      tokens,
      turns: turns.map((turn) => ({
        ...turn,
        text: turn.text.slice(0, 4000),
        wire: turn.wire === null ? null : { ...turn.wire, promptText: turn.wire.promptText.slice(0, 4000) },
      })),
      switches,
      permissions,
      db: {
        contexts: finalContexts,
        transfers: finalTransfers.map((row) => ({
          ...row,
          error_json: row.error_json === null ? null : row.error_json,
        })),
        assistantTexts: assistantTexts.map((text) => text.slice(0, 1000)),
      },
      checks,
      pass,
      secretLeak: stderr.includes('sk-') || /Bearer\s+\S+/.test(stderr),
      home: keepHome ? home : null,
      resultsDir,
    };
    await writeFile(join(resultsDir, 'daemon.log'), stderr
      .replace(/sk-[A-Za-z0-9]+/g, '<redacted>')
      .replace(/Bearer\s+\S+/g, 'Bearer <redacted>'));
    await writeFile(join(resultsDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({
      case: caseName,
      pass,
      sessionId,
      turns: turns.map((turn) => ({
        agent: turn.agent,
        terminal: turn.terminal,
        failure: turn.failure,
        text: turn.text.slice(0, 300),
      })),
      contexts: finalContexts.map((row) => ({
        agent: row.agent_id,
        state: row.state,
        nativeSessionId: row.native_session_id,
        covered: row.covered_through_seq,
      })),
      transfers: finalTransfers.map((row) => ({
        agent: row.agent_id,
        source: row.source_agent_id,
        mode: row.mode,
        status: row.status,
        from: row.from_seq,
        to: row.to_seq,
      })),
      permissions,
      failedChecks: checks.filter((item) => !item.ok),
      resultsDir,
    }, null, 2));
    if (!pass) process.exitCode = 1;
  } finally {
    daemon.kill('SIGTERM');
    await sleep(500);
    if (!keepHome && report?.pass === true) {
      await rm(home, { recursive: true, force: true }).catch(() => undefined);
    } else {
      console.error(`[home] ${home}`);
    }
  }
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  await writeFile(
    join(resultsDir, 'harness-error.txt'),
    error instanceof Error ? error.stack ?? error.message : String(error),
  ).catch(() => undefined);
  await rm(home, { recursive: true, force: true }).catch(() => undefined);
  process.exit(1);
});
