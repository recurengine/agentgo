#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';

const scenario = process.env.FAKE_AGENT_SCENARIO ?? 'happy';
const pidFile = process.env.FAKE_AGENT_PID_FILE;
const inputFile = process.env.FAKE_AGENT_INPUT_FILE;
let grandchild = null;

if (scenario === 'orphan') {
  grandchild = spawn(
    process.execPath,
    ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
    { stdio: 'ignore' },
  );
}

if (pidFile) {
  writeFileSync(
    pidFile,
    `${JSON.stringify({ pid: process.pid, grandchildPid: grandchild?.pid ?? null })}\n`,
  );
}

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function cleanup() {
  if (grandchild !== null && scenario !== 'orphan') {
    try {
      grandchild.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});

process.on('exit', () => {
  cleanup();
});

write({ type: 'ready', pid: process.pid, scenario });

let pendingPermission = null;
let pendingPlan = null;
let planProposed = false;
let turnCounter = 0;

function finishTurn(text) {
  turnCounter += 1;
  write({ type: 'usage', inputTokens: 3, outputTokens: 2 });
  write({ type: 'completed', text, turn: turnCounter });
}

function runTurn(message) {
  const turn = message.turnId ?? `turn-${turnCounter + 1}`;
  switch (scenario) {
    case 'happy': {
      setTimeout(() => {
        write({ type: 'delta', text: 'hello ', turn });
      }, 5);
      setTimeout(() => {
        write({ type: 'delta', text: 'world', turn });
      }, 15);
      setTimeout(() => finishTurn('hello world'), 25);
      break;
    }
    case 'permission': {
      setTimeout(() => {
        write({ type: 'delta', text: 'need permission', turn });
        pendingPermission = {
          requestId: 'perm-1',
          turn,
          allowText: ' allowed',
        };
        write({
          type: 'permission_request',
          requestId: 'perm-1',
          kind: 'tool',
          detail: 'run tests',
          turn,
        });
      }, 5);
      break;
    }
    case 'crash': {
      setTimeout(() => {
        write({ type: 'delta', text: 'about to crash', turn });
      }, 5);
      setTimeout(() => process.exit(1), 15);
      break;
    }
    case 'usage-context': {
      setTimeout(() => {
        write({ type: 'context_usage', usedTokens: 9, windowTokens: 128000, turn });
        write({
          type: 'usage',
          inputTokens: 7,
          cachedInputTokens: 2,
          outputTokens: 3,
          requestCount: 1,
          turn,
        });
        write({ type: 'completed', text: 'ok', turn });
      }, 5);
      break;
    }
    case 'usage-progress': {
      setTimeout(() => {
        write({ type: 'usage_progress', inputTokens: 5, outputTokens: 4, turn });
      }, 5);
      setTimeout(() => {
        write({ type: 'usage_progress', inputTokens: 2, outputTokens: 6, turn });
      }, 15);
      setTimeout(() => {
        write({
          type: 'usage',
          inputTokens: 7,
          cachedInputTokens: 2,
          outputTokens: 10,
          requestCount: 1,
          turn,
        });
        write({ type: 'context_usage', usedTokens: 9, windowTokens: 128000, turn });
        write({ type: 'completed', text: 'ok', turn });
      }, 25);
      break;
    }
    case 'usage-error': {
      setTimeout(() => {
        write({
          type: 'usage',
          inputTokens: 7,
          cachedInputTokens: 2,
          outputTokens: 3,
          requestCount: 1,
          turn,
        });
        write({ type: 'error', message: 'boom', code: 'upstream_error', turn });
      }, 5);
      break;
    }
    case 'crash-once': {
      const marker = process.env.FAKE_AGENT_CRASH_ONCE_MARKER;
      if (marker && existsSync(marker)) {
        rmSync(marker, { force: true });
        setTimeout(() => finishTurn('recovered'), 15);
      } else {
        if (marker) writeFileSync(marker, '1');
        setTimeout(() => process.exit(1), 15);
      }
      break;
    }
    case 'rich': {
      write({
        type: 'item_started',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'inProgress',
          input: { path: 'README.md' },
        },
      });
      write({
        type: 'item_completed',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          input: { path: 'README.md' },
          result: 'file body',
        },
      });
      write({
        type: 'item_completed',
        item: {
          type: 'reasoning',
          id: 'reason-1',
          provider: 'fake',
          status: 'completed',
          summary: ['thought summary'],
          content: ['thinking body'],
          signature: 'sig-1',
          encrypted: 'enc-1',
        },
      });
      write({ type: 'delta', text: 'hello ', itemId: 'msg-1', provider: 'fake' });
      write({ type: 'delta', text: 'world', itemId: 'msg-1', provider: 'fake' });
      setTimeout(() => finishTurn('hello world'), 15);
      break;
    }
    case 'thinking-stream': {
      write({
        type: 'item_completed',
        item: {
          type: 'reasoning',
          id: 'think-1',
          provider: 'fake',
          status: 'completed',
          summary: [],
          content: ['first '],
        },
      });
      write({
        type: 'item_completed',
        item: {
          type: 'reasoning',
          id: 'think-1',
          provider: 'fake',
          status: 'completed',
          summary: [],
          content: ['first second'],
        },
      });
      write({ type: 'delta', text: 'hello ', itemId: 'msg-1', provider: 'fake' });
      write({ type: 'delta', text: 'world', itemId: 'msg-1', provider: 'fake' });
      setTimeout(() => finishTurn('hello world'), 15);
      break;
    }
    case 'tool-identity': {
      write({
        type: 'item_started',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'Read',
          kind: 'other',
          provider: 'fake',
          status: 'inProgress',
          input: { path: 'README.md' },
        },
      });
      write({
        type: 'item_completed',
        item: {
          type: 'toolCall',
          id: 'tool-1',
          name: 'tool',
          kind: 'other',
          provider: 'fake',
          status: 'completed',
          result: 'file body',
        },
      });
      setTimeout(() => finishTurn('done'), 15);
      break;
    }
    case 'mode-observed': {
      write({ type: 'mode_observed', mode: 'plan', source: 'system_status', turn });
      setTimeout(() => finishTurn('observed'), 15);
      break;
    }
    case 'plan-in-turn': {
      if (message.continuation === true) {
        setTimeout(() => finishTurn('continued'), 10);
        break;
      }
      setTimeout(() => {
        write({ type: 'delta', text: 'drafting plan', turn });
        pendingPlan = {
          approvalId: message.planApprovalId ?? `plan-${turn}`,
          turn,
          plan: '1. change code\n2. run tests',
          options: [
            { id: 'auto', kind: 'approve', targetMode: 'auto' },
            { id: 'manual', kind: 'approve', targetMode: 'default' },
            { id: 'feedback', kind: 'feedback' },
          ],
        };
        write({
          type: 'plan_approval_request',
          approvalId: pendingPlan.approvalId,
          plan: pendingPlan.plan,
          options: pendingPlan.options,
          contextUsage: { usedTokens: 1200, windowTokens: 128000 },
          turn,
        });
      }, 5);
      break;
    }
    case 'plan-post-turn': {
      if (!planProposed) {
        planProposed = true;
        write({
          type: 'plan_proposed',
          text: '1. change code\n2. run tests',
          source: 'plan_item',
          contextUsage: { usedTokens: 900, windowTokens: 128000 },
          turn,
        });
        setTimeout(() => finishTurn('plan ready'), 10);
      } else {
        setTimeout(() => finishTurn('implemented'), 10);
      }
      break;
    }
    case 'plan-no-text': {
      setTimeout(() => finishTurn('no plan text'), 10);
      break;
    }
    case 'restartable': {
      setTimeout(() => {
        write({ type: 'delta', text: 'working', turn });
      }, 150);
      setTimeout(() => finishTurn('restartable done'), 400);
      break;
    }
    case 'slow': {
      setTimeout(() => write({ type: 'delta', text: 'slow 1', turn }), 30);
      setTimeout(() => write({ type: 'delta', text: 'slow 2', turn }), 80);
      setTimeout(() => finishTurn('slow 1slow 2'), 130);
      break;
    }
    case 'large': {
      const text = 'large payload '.repeat(120) + 'end';
      setTimeout(() => write({ type: 'delta', text, turn }), 30);
      setTimeout(() => finishTurn(text), 80);
      break;
    }
    case 'snapshot-large': {
      const itemCount = Math.max(0, Number(process.env.FAKE_AGENT_SNAPSHOT_ITEMS ?? 80));
      const resultBytes = Math.max(
        0,
        Number(process.env.FAKE_AGENT_SNAPSHOT_RESULT_BYTES ?? 64 * 1024),
      );
      const holdMs = Math.max(0, Number(process.env.FAKE_AGENT_SNAPSHOT_HOLD_MS ?? 10_000));
      for (let i = 0; i < itemCount; i += 1) {
        write({
          type: 'item_completed',
          item: {
            type: 'toolCall',
            id: `snapshot-tool-${i}`,
            name: 'Bash',
            kind: 'other',
            provider: 'fake',
            status: 'completed',
            input: { command: `echo snapshot-${i}` },
            result: 'y'.repeat(resultBytes),
          },
          turn,
        });
      }
      write({
        type: 'delta',
        text: 'streaming tail',
        itemId: 'snapshot-msg',
        provider: 'fake',
        turn,
      });
      setTimeout(() => finishTurn('streaming tail'), holdMs);
      break;
    }
    case 'very-slow': {
      setTimeout(() => write({ type: 'delta', text: 'slow 1', turn }), 300);
      setTimeout(() => write({ type: 'delta', text: 'slow 2', turn }), 600);
      setTimeout(() => finishTurn('slow 1slow 2'), 900);
      break;
    }
    case 'mobile-slow': {
      setTimeout(() => write({ type: 'delta', text: 'mobile 1', turn }), 2_000);
      setTimeout(() => write({ type: 'delta', text: 'mobile 2', turn }), 3_500);
      setTimeout(() => finishTurn('mobile 1mobile 2'), 5_000);
      break;
    }
    case 'flood': {
      for (let i = 0; i < 50; i += 1) {
        setTimeout(() => write({ type: 'delta', text: 'x', turn }), i * 2);
      }
      setTimeout(() => finishTurn('x'.repeat(50)), 120);
      break;
    }
    case 'stress': {
      const textBytes = Math.max(
        0,
        Number(process.env.FAKE_AGENT_STRESS_TEXT_BYTES ?? 256 * 1024),
      );
      const toolBytes = Math.max(
        0,
        Number(process.env.FAKE_AGENT_STRESS_TOOL_BYTES ?? 256 * 1024),
      );
      const itemCount = Math.max(
        0,
        Number(process.env.FAKE_AGENT_STRESS_ITEMS ?? 100),
      );
      const chunk = 64 * 1024;
      for (let i = 0; i < itemCount; i += 1) {
        write({
          type: 'item_completed',
          item: {
            type: 'toolCall',
            id: `stress-tool-${i}`,
            name: 'Bash',
            kind: 'other',
            provider: 'fake',
            status: 'completed',
            input: { command: `echo stress-${i}` },
            result: 'y'.repeat(toolBytes),
          },
          turn,
        });
      }
      let sent = 0;
      const stream = () => {
        const next = Math.min(textBytes, sent + chunk);
        write({
          type: 'delta',
          text: 'x'.repeat(next - sent),
          itemId: 'msg-1',
          provider: 'fake',
          turn,
        });
        sent = next;
        if (sent < textBytes) setTimeout(stream, 0);
        else finishTurn('x'.repeat(textBytes));
      };
      setTimeout(stream, 5);
      break;
    }
    case 'orphan': {
      setTimeout(() => write({ type: 'delta', text: 'orphan', turn }), 5);
      setTimeout(() => finishTurn('orphan'), 15);
      break;
    }
    case 'commands':
    case 'commands-empty':
    case 'commands-slow':
    case 'commands-error': {
      setTimeout(() => finishTurn(`command:${message.input ?? ''}`), 15);
      break;
    }
    case 'commands-slow-turn': {
      setTimeout(() => finishTurn(`command:${message.input ?? ''}`), 400);
      break;
    }
    default: {
      write({ type: 'error', message: `unknown scenario: ${scenario}`, code: 'bad_scenario' });
    }
  }
}

function handle(message) {
  if (message.type === 'shutdown') {
    cleanup();
    process.exit(0);
  }
  if (message.type === 'interrupt') {
    write({ type: 'error', message: 'interrupted', code: 'canceled' });
    if (scenario === 'restartable' || process.env.FAKE_AGENT_KEEP_ALIVE === '1') return;
    cleanup();
    process.exit(0);
  }
  if (message.type === 'plan_approval_response') {
    if (pendingPlan === null || pendingPlan.approvalId !== message.approvalId) {
      write({ type: 'error', message: 'stale plan approval', code: 'stale_plan_approval' });
      return;
    }
    const plan = pendingPlan;
    pendingPlan = null;
    if (message.optionId === 'feedback') {
      write({ type: 'delta', text: `feedback:${message.feedback ?? ''}`, turn: plan.turn });
      finishTurn('feedback received');
    } else if (message.optionId === 'stay') {
      finishTurn('stay');
    } else {
      write({ type: 'delta', text: 'implementing', turn: plan.turn });
      finishTurn('implemented');
    }
    return;
  }
  if (message.type === 'start_turn') {
    if (inputFile) {
      appendFileSync(
        inputFile,
        `${JSON.stringify({ turnId: message.turnId ?? null, input: message.input })}\n`,
      );
    }
    runTurn(message);
    return;
  }
  if (message.type === 'permission_response') {
    if (pendingPermission === null || pendingPermission.requestId !== message.requestId) {
      write({ type: 'error', message: 'stale permission response', code: 'stale_permission' });
      return;
    }
    const permission = pendingPermission;
    pendingPermission = null;
    if (message.allow === true) {
      write({ type: 'delta', text: permission.allowText, turn: permission.turn });
      finishTurn('need permission allowed');
    } else {
      write({ type: 'error', message: 'permission denied', code: 'permission_denied' });
    }
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf('\n');
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) {
      handle(JSON.parse(line));
    }
    newline = buffer.indexOf('\n');
  }
});
