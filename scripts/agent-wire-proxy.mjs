#!/usr/bin/env node
/**
 * Tee JSON-RPC stdio between the Daemon adapter and a real Agent CLI.
 *
 * Usage:
 *   node agent-wire-proxy.mjs --real /path/to/cli --log /tmp/wire.jsonl \
 *     [--fail session/resume] [--arg --acp]
 *
 * The proxy is selected through AGENTGO_<AGENT>_BIN / AGENTGO_<AGENT>_ACP_ARGS.
 * It never interprets the agent protocol beyond newline-delimited JSON-RPC.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
function take(flag) {
  const index = argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  argv.splice(index, 2);
  return value;
}

const real = take('--real');
if (real === undefined) {
  console.error('agent-wire-proxy: --real is required');
  process.exit(2);
}
const logPath = take('--log');
let failOnce = false;
const onceIndex = argv.indexOf('--fail-once');
if (onceIndex >= 0) {
  failOnce = true;
  argv.splice(onceIndex, 1);
}
const failMarker = take('--fail-marker');
const failMethods = new Set();
for (;;) {
  const method = take('--fail');
  if (method === undefined) break;
  failMethods.add(method);
}
const args = [];
for (;;) {
  const arg = take('--arg');
  if (arg === undefined) break;
  args.push(arg);
}
args.push(...argv);

function log(entry) {
  if (logPath === undefined) return;
  try {
    appendFileSync(logPath, `${JSON.stringify({ t: Date.now(), ...entry })}\n`);
  } catch {
    // logging must never break the agent transport
  }
}

const child = spawn(real, args, {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
});
log({ dir: 'meta', event: 'spawn', real, args });

let stdinBuffer = '';
function handleIncomingLine(line) {
  if (line.trim().length === 0) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    log({ dir: 'in', raw: line });
    child.stdin.write(`${line}\n`);
    return;
  }
  log({ dir: 'in', msg: message });
  if (
    failMethods.has(message.method) &&
    message.id !== undefined &&
    message.id !== null &&
    !(failOnce && failMarker !== undefined && existsSync(failMarker))
  ) {
    if (failOnce) {
      failMethods.delete(message.method);
      if (failMarker !== undefined) writeFileSync(failMarker, '1', { mode: 0o600 });
    }
    const response = {
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32000, message: `injected ${message.method} failure` },
    };
    process.stdout.write(`${JSON.stringify(response)}\n`);
    log({ dir: 'out', msg: response, injected: true });
    return;
  }
  child.stdin.write(`${line}\n`);
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  stdinBuffer += chunk;
  let newline = stdinBuffer.indexOf('\n');
  while (newline >= 0) {
    const line = stdinBuffer.slice(0, newline);
    stdinBuffer = stdinBuffer.slice(newline + 1);
    handleIncomingLine(line);
    newline = stdinBuffer.indexOf('\n');
  }
});
process.stdin.on('end', () => {
  if (stdinBuffer.trim().length > 0) handleIncomingLine(stdinBuffer);
  child.stdin.end();
});

let stdoutBuffer = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  stdoutBuffer += chunk;
  let newline = stdoutBuffer.indexOf('\n');
  while (newline >= 0) {
    const line = stdoutBuffer.slice(0, newline);
    stdoutBuffer = stdoutBuffer.slice(newline + 1);
    if (line.trim().length > 0) {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        message = { raw: line };
      }
      log({ dir: 'out', msg: message });
    }
    newline = stdoutBuffer.indexOf('\n');
  }
});
child.stderr.on('data', (chunk) => {
  process.stderr.write(chunk);
});

function shutdown(signal) {
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

child.on('exit', (code, signal) => {
  if (stdoutBuffer.trim().length > 0) log({ dir: 'out', msg: { raw: stdoutBuffer } });
  log({ dir: 'meta', event: 'exit', code, signal });
  process.exit(code ?? (signal === null ? 1 : 0));
});
child.on('error', (error) => {
  log({ dir: 'meta', event: 'error', error: String(error) });
  console.error(`agent-wire-proxy: failed to spawn ${real}: ${String(error)}`);
  process.exit(1);
});
