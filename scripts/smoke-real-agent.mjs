#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createDaemonClient } from '@agentgo/client/daemon';
import { EffortLevel, Protocol } from '@agentgo/proto/daemon';

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

const agent = option('--agent', 'claude');
if (!['claude', 'codex', 'gemini', 'opencode', 'qwen', 'kimi', 'deepseek'].includes(agent)) {
  console.error(
    'usage: pnpm smoke:real --agent claude|codex|gemini|opencode|qwen|kimi|deepseek [--prompt text] [--base-url URL --model ID --protocol openai_chat]',
  );
  process.exit(1);
}
const prompt = option('--prompt', 'Reply with exactly: agentgo-smoke-ok');
const timeoutMs = Number(option('--timeout', '180000'));
const imagePath = option('--image', undefined);
const debug = process.env.AGENTGO_SMOKE_DEBUG === '1';
const keepHome = process.env.AGENTGO_SMOKE_KEEP_HOME === '1';
const providerOverride = option('--provider', undefined);
const modelOverride = option('--model', undefined);
const baseUrl = option('--base-url', process.env.AGENTGO_SMOKE_BASE_URL);
const apiKey = option('--api-key', process.env.AGENTGO_SMOKE_API_KEY ?? process.env.DEEPSEEK_API_KEY);
const protocolName = option('--protocol', 'openai_chat');
const PROTOCOLS = {
  openai_chat: Protocol.OPENAI_CHAT,
  openai_responses: Protocol.OPENAI_RESPONSES,
  anthropic_messages: Protocol.ANTHROPIC_MESSAGES,
  gemini_generate_content: Protocol.GEMINI_GENERATE_CONTENT,
};
if (baseUrl !== undefined && PROTOCOLS[protocolName] === undefined) {
  console.error(`unknown --protocol: ${protocolName}`);
  process.exit(1);
}
if (baseUrl !== undefined && (apiKey === undefined || apiKey.length === 0)) {
  console.error('--base-url requires an API key (--api-key or AGENTGO_SMOKE_API_KEY)');
  process.exit(1);
}
const root = resolve(import.meta.dirname, '..');
const home = await mkdtemp(join(tmpdir(), 'agentgo-real-smoke-'));
const endpointFile = join(home, 'endpoint.json');

async function waitFor(check, timeout = 20_000, interval = 50) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await check();
    if (value) return value;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, interval));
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

async function main() {
  const env = { ...process.env, AGENTGO_HOME: home };
  delete env.AGENTGO_FAKE_AGENT;
  delete env.FAKE_AGENT_SCENARIO;
  const daemon = spawn(
    process.execPath,
    ['--import', 'tsx', join(root, 'apps/daemon/src/main.ts')],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  daemon.stderr.setEncoding('utf8');
  daemon.stderr.on('data', (chunk) => {
    stderr += String(chunk);
    if (debug) process.stderr.write(String(chunk));
  });
  daemon.stdout.setEncoding('utf8');
  daemon.stdout.on('data', () => {
    // startup logs contain only version/loopback port
  });

  try {
    const endpoint = await waitFor(readEndpoint);
    const client = createDaemonClient({
      baseUrl: `http://127.0.0.1:${endpoint.port}`,
      token: endpoint.token,
    });
    const providerByAgent = {
      claude: 'anthropic',
      codex: 'openai',
      gemini: 'gemini',
      opencode: 'openai',
      qwen: 'qwen',
      kimi: 'kimi',
      deepseek: 'deepseek',
    };
    const defaultSmokeModels = { deepseek: 'deepseek-flash' };
    let model;
    if (baseUrl !== undefined) {
      const modelId = modelOverride ?? defaultSmokeModels[agent] ?? 'default';
      const protocol = PROTOCOLS[protocolName];
      const custom = await client.upsertCustomProvider({
        name: `Smoke ${agent}`,
        apiKey,
        endpoints: [{ protocol, baseUrl }],
        models: [
          {
            modelId,
            upstreamModelId: modelId,
            capabilities: {
              toolCalling: true,
              vision: false,
              reasoning: true,
              contextWindow: 1_000_000n,
              effortLevels: [EffortLevel.LOW, EffortLevel.MEDIUM, EffortLevel.HIGH],
            },
            bindings: [{ protocol, upstreamModelId: modelId }],
          },
        ],
      });
      const providerId = custom.provider?.providerId;
      if (providerId === undefined || providerId.length === 0) {
        throw new Error('custom provider was not created');
      }
      model = { providerId, modelId };
    } else {
      model = {
        providerId: providerOverride ?? providerByAgent[agent],
        modelId: modelOverride ?? 'default',
      };
    }
    const created = await client.createSession({
      agentId: agent,
      model,
      effort: EffortLevel.MEDIUM,
    });
    const sessionId = created.session?.id;
    if (sessionId === undefined) throw new Error('session was not created');

    let attachmentIds = [];
    if (imagePath !== undefined) {
      const bytes = await readFile(imagePath);
      const lower = imagePath.toLowerCase();
      const mimeType = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
        ? 'image/jpeg'
        : lower.endsWith('.gif')
          ? 'image/gif'
          : lower.endsWith('.webp')
            ? 'image/webp'
            : 'image/png';
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const begun = await client.beginAttachment({
        sessionId,
        clientTurnId: `smoke-upload-${Date.now()}`,
        clientAttachmentId: `smoke-image-${Date.now()}`,
        name: basename(imagePath),
        mimeType,
        size: BigInt(bytes.byteLength),
        sha256,
      });
      let offset = 0;
      while (offset < bytes.byteLength) {
        const end = Math.min(offset + 256 * 1024, bytes.byteLength);
        await client.appendAttachment({
          uploadId: begun.uploadId,
          offset: BigInt(offset),
          data: bytes.subarray(offset, end),
        });
        offset = end;
      }
      const committed = await client.commitAttachment({ uploadId: begun.uploadId });
      const attachment = committed.attachment;
      if (attachment === undefined) throw new Error('attachment was not committed');
      attachmentIds = [attachment.id];
    }

    let resolveDone = () => undefined;
    let terminal = null;
    let textLength = 0;
    let usage = null;
    let failure = null;
    const done = new Promise((resolvePromise) => {
      resolveDone = resolvePromise;
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const subscription = (async () => {
      try {
        for await (const response of client.subscribeEvents(
          { sessionId, afterSeq: 0n },
          { signal: controller.signal },
        )) {
          const event = response.event;
          if (event === undefined) continue;
          if (debug) {
            console.error('[smoke-event]', event.type, event.payloadJson.slice(0, 800));
          }
          if (event.type === 'turn.delta') {
            textLength += String(JSON.parse(event.payloadJson).text ?? '').length;
          } else if (event.type === 'assistant') {
            const content = JSON.parse(event.payloadJson).message?.content;
            if (Array.isArray(content)) {
              textLength += content
                .filter((block) => block?.type === 'text' && typeof block.text === 'string')
                .reduce((total, block) => total + block.text.length, 0);
            }
          } else if (event.type === 'permission.requested') {
            const payload = JSON.parse(event.payloadJson);
            await client.respondPermission({
              sessionId,
              permissionId: payload.permissionId,
              allow: true,
            });
          } else if (event.type === 'turn.completed') {
            usage = JSON.parse(event.payloadJson).usage ?? null;
            terminal = 'completed';
            break;
          } else if (event.type === 'turn.failed' || event.type === 'turn.canceled') {
            terminal = event.type;
            const payload = JSON.parse(event.payloadJson);
            failure = { code: payload.code ?? null, message: payload.message ?? null };
            break;
          }
        }
      } catch {
        // timeout or cancellation
      } finally {
        clearTimeout(timer);
        resolveDone();
      }
    })();

    await client.startTurn({
      sessionId,
      clientTurnId: `smoke-${Date.now()}`,
      input: prompt,
      attachmentIds,
    });
    await Promise.race([
      done,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('real agent smoke timed out')), timeoutMs + 5_000),
      ),
    ]);
    controller.abort();
    await subscription.catch(() => undefined);

    console.log(
      JSON.stringify(
        {
          agent,
          terminal,
          textLength,
          attachments: attachmentIds.length,
          usage,
          failure,
          secretLeak: stderr.includes('sk-') || stderr.includes('Bearer '),
        },
        null,
        2,
      ),
    );
    if (terminal !== 'completed') process.exitCode = 1;
  } finally {
    daemon.kill('SIGTERM');
    await new Promise((resolvePromise) => {
      const timer = setTimeout(resolvePromise, 5_000);
      daemon.once('exit', () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
    if (!keepHome) {
      await rm(home, { recursive: true, force: true }).catch(() => undefined);
    } else {
      console.error('[smoke-home]', home);
    }
  }
}

await main();
