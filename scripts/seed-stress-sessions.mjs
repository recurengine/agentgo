#!/usr/bin/env node
import { createDaemonClient } from '@agentgo/client/daemon';

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

const baseUrl = option('--base-url', process.env.AGENTGO_DAEMON_URL ?? 'http://127.0.0.1:10000');
const token = option('--token', process.env.AGENTGO_DAEMON_TOKEN ?? '');
const count = Math.max(1, Number(option('--count', '1000')));
const agentId = option('--agent', undefined);
const titlePrefix = option('--prefix', 'stress');
const concurrency = Math.max(1, Math.min(32, Number(option('--concurrency', '8'))));

const client = createDaemonClient({ baseUrl, token });

console.log(`creating ${count} sessions on ${baseUrl} ...`);
let created = 0;
let failed = 0;
let nextIndex = 0;
const started = Date.now();

async function worker() {
  while (true) {
    const index = nextIndex;
    nextIndex += 1;
    if (index >= count) return;
    try {
      const reply = await client.createSession(agentId === undefined ? {} : { agentId });
      const sessionId = reply.session?.id;
      if (sessionId === undefined) throw new Error('daemon returned no session');
      await client.setSessionTitle({
        sessionId,
        title: `${titlePrefix} ${String(index + 1).padStart(4, '0')}`,
      });
      created += 1;
      if (created % 100 === 0) console.log(`  ${created}/${count}`);
    } catch (error) {
      failed += 1;
      console.error(`  failed at ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
const listed = await client.listSessions({});
console.log(
  `done: created=${created} failed=${failed} visible=${listed.sessions.length} elapsed=${(
    (Date.now() - started) / 1000
  ).toFixed(1)}s`,
);
if (failed > 0) process.exitCode = 1;
