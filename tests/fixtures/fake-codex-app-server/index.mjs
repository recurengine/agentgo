#!/usr/bin/env node
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';

const mode = process.env.FAKE_CODEX_MODE ?? 'happy';
const pidFile = process.env.FAKE_CODEX_PID_FILE;
const requestsFile = process.env.FAKE_CODEX_REQUESTS_FILE;
const tokenFile = process.env.FAKE_CODEX_TOKEN_FILE;
if (pidFile) writeFileSync(pidFile, `${process.pid}\n`);
if (tokenFile) {
  appendFileSync(tokenFile, `${process.env.AGENTGO_GATEWAY_TOKEN ?? ''}\n`);
}

let threadId = 'thread-1';
let threadCounter = 0;
let turnCounter = 0;
let pendingApproval = null;
let current = null;
const threadTotals = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function usage(inputTokens = 3, cachedInputTokens = 0, outputTokens = 2) {
  threadTotals.inputTokens += inputTokens;
  threadTotals.cachedInputTokens += cachedInputTokens;
  threadTotals.outputTokens += outputTokens;
  return {
    threadId,
    turnId: current?.turnId ?? '',
    tokenUsage: {
      last: {
        cachedInputTokens,
        inputTokens,
        outputTokens,
        reasoningOutputTokens: 0,
        totalTokens: inputTokens + outputTokens,
      },
      total: {
        cachedInputTokens: threadTotals.cachedInputTokens,
        inputTokens: threadTotals.inputTokens,
        outputTokens: threadTotals.outputTokens,
        reasoningOutputTokens: 0,
        totalTokens: threadTotals.inputTokens + threadTotals.outputTokens,
      },
      modelContextWindow: 258000,
    },
  };
}

function complete(status = 'completed', error = null) {
  write({
    method: 'turn/completed',
    params: {
      threadId,
      turn: {
        id: current?.turnId ?? 'turn-1',
        status,
        items: [],
        ...(error === null ? {} : { error }),
      },
    },
  });
  current = null;
  if (mode === 'exit_after_turn') setTimeout(() => process.exit(1), 20);
}

function runTurn(params, id) {
  turnCounter += 1;
  const providerTurnId = process.env.FAKE_CODEX_TURN_ID ?? `turn-${turnCounter}`;
  current = { turnId: providerTurnId, threadId };
  write({ id, result: { turn: { id: current.turnId, status: 'inProgress', items: [] } } });
  write({ method: 'turn/started', params: { threadId, turn: { id: current.turnId, status: 'inProgress', items: [] } } });
  if (params.collaborationMode?.mode === 'plan') {
    const planText = '# Final plan\n- first\n- second\n';
    if (mode !== 'plan_tags_only') {
      write({
        method: 'item/started',
        params: {
          threadId,
          turnId: current.turnId,
          item: { type: 'plan', id: 'plan-1', text: '' },
        },
      });
      write({
        method: 'item/plan/delta',
        params: { threadId, turnId: current.turnId, itemId: 'plan-1', delta: '# Final plan\n' },
      });
      write({
        method: 'item/plan/delta',
        params: {
          threadId,
          turnId: current.turnId,
          itemId: 'plan-1',
          delta: '- first\n- second\n',
        },
      });
      write({
        method: 'item/completed',
        params: {
          threadId,
          turnId: current.turnId,
          item: { type: 'plan', id: 'plan-1', text: planText },
        },
      });
    }
    // Real app-server turns also deliver the tagged final answer. It must not
    // be rendered next to the parsed plan item.
    write({
      method: 'item/agentMessage/delta',
      params: {
        threadId,
        turnId: current.turnId,
        itemId: 'msg-plan-1',
        delta: '<proposed_plan>\n',
      },
    });
    write({
      method: 'item/agentMessage/delta',
      params: { threadId, turnId: current.turnId, itemId: 'msg-plan-1', delta: planText },
    });
    write({
      method: 'item/agentMessage/delta',
      params: {
        threadId,
        turnId: current.turnId,
        itemId: 'msg-plan-1',
        delta: '</proposed_plan>',
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'agentMessage',
          id: 'msg-plan-1',
          phase: 'final_answer',
          text: `<proposed_plan>\n${planText}</proposed_plan>`,
        },
      },
    });
    write({ method: 'thread/tokenUsage/updated', params: usage() });
    complete('completed');
    return;
  }
  if (mode === 'tagged_message') {
    const text = 'note <proposed_plan>kept</proposed_plan> tail';
    write({
      method: 'item/agentMessage/delta',
      params: { threadId, turnId: current.turnId, itemId: 'msg-tag-1', delta: text },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: { type: 'agentMessage', id: 'msg-tag-1', text },
      },
    });
    write({ method: 'thread/tokenUsage/updated', params: usage() });
    complete('completed');
    return;
  }
  if (mode === 'auto_review') {
    if (params.approvalsReviewer !== 'auto_review') {
      complete('failed', {
        message: 'auto review expected approvalsReviewer=auto_review',
        codexErrorInfo: 'other',
      });
      return;
    }
    write({
      method: 'item/autoApprovalReview/started',
      params: {
        threadId,
        turnId: current.turnId,
        itemId: 'cmd-auto-1',
        startedAtMs: 0,
        review: {
          status: 'inProgress',
          riskLevel: 'low',
          userAuthorization: 'unknown',
          rationale: null,
        },
      },
    });
    write({
      method: 'item/autoApprovalReview/completed',
      params: {
        threadId,
        turnId: current.turnId,
        itemId: 'cmd-auto-1',
        startedAtMs: 0,
        review: {
          status: 'approved',
          riskLevel: 'low',
          userAuthorization: 'unknown',
          rationale: 'safe',
        },
        decisionSource: 'agent',
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'commandExecution',
          id: 'cmd-auto-1',
          command: 'echo auto',
          cwd: '/tmp',
          status: 'completed',
          aggregatedOutput: 'auto\n',
          exitCode: 0,
          durationMs: 5,
        },
      },
    });
    write({ method: 'thread/tokenUsage/updated', params: usage() });
    complete('completed');
    return;
  }
  if (mode === 'hang') {
    write({
      method: 'item/agentMessage/delta',
      params: { threadId, turnId: current.turnId, itemId: 'msg-1', delta: 'first' },
    });
    return;
  }
  const autoCompactRollout = process.env.FAKE_CODEX_AUTO_COMPACT_ROLLOUT;
  if (autoCompactRollout) {
    write({
      method: 'item/agentMessage/delta',
      params: { threadId, turnId: current.turnId, itemId: 'msg-1', delta: 'before compact ' },
    });
    appendFileSync(
      autoCompactRollout,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'compacted',
        payload: {
          message: process.env.FAKE_CODEX_AUTO_COMPACT_SUMMARY ?? 'auto compacted summary',
          replacement_history: [],
        },
      })}\n`,
    );
    const delay = Number(process.env.FAKE_CODEX_AUTO_COMPACT_DELAY_MS ?? '400');
    setTimeout(() => {
      write({
        method: 'item/agentMessage/delta',
        params: { threadId, turnId: current.turnId, itemId: 'msg-1', delta: 'after compact' },
      });
      write({ method: 'thread/tokenUsage/updated', params: usage() });
      complete('completed');
    }, delay);
    return;
  }
  write({
    method: 'item/agentMessage/delta',
    params: { threadId, turnId: current.turnId, itemId: 'msg-1', delta: 'hello ' },
  });
  write({
    method: 'item/agentMessage/delta',
    params: { threadId, turnId: current.turnId, itemId: 'msg-1', delta: 'world' },
  });
  if (mode === 'crash_during_turn') {
    setTimeout(() => process.exit(1), 10);
    return;
  }
  if (mode === 'usage_multi') {
    write({ method: 'thread/tokenUsage/updated', params: usage(3, 0, 2) });
    write({ method: 'thread/tokenUsage/updated', params: usage(4, 2, 1) });
  } else {
    write({ method: 'thread/tokenUsage/updated', params: usage() });
  }
  if (mode === 'subagent_thread') {
    const subThreadId = 'thread-subagent-1';
    const subTurnId = 'sub-turn-1';
    write({
      method: 'thread/started',
      params: { thread: { id: subThreadId, status: { type: 'idle' } } },
    });
    write({
      method: 'turn/started',
      params: {
        threadId: subThreadId,
        turn: { id: subTurnId, status: 'inProgress', items: [] },
      },
    });
    write({
      method: 'item/agentMessage/delta',
      params: {
        threadId: subThreadId,
        turnId: subTurnId,
        itemId: 'sub-msg-1',
        delta: 'subagent output',
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId: subThreadId,
        turnId: subTurnId,
        item: {
          type: 'agentMessage',
          id: 'sub-msg-1',
          text: 'subagent output',
          status: 'completed',
        },
      },
    });
    write({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: subThreadId,
        turnId: subTurnId,
        tokenUsage: {
          last: {
            cachedInputTokens: 0,
            inputTokens: 999,
            outputTokens: 888,
            reasoningOutputTokens: 0,
            totalTokens: 1887,
          },
          total: {
            cachedInputTokens: 0,
            inputTokens: 999,
            outputTokens: 888,
            reasoningOutputTokens: 0,
            totalTokens: 1887,
          },
          modelContextWindow: 123456,
        },
      },
    });
    write({
      method: 'turn/completed',
      params: {
        threadId: subThreadId,
        turn: { id: subTurnId, status: 'completed', items: [] },
      },
    });
    const failedThreadId = 'thread-subagent-2';
    const failedTurnId = 'sub-turn-2';
    write({
      method: 'turn/started',
      params: {
        threadId: failedThreadId,
        turn: { id: failedTurnId, status: 'inProgress', items: [] },
      },
    });
    write({
      method: 'error',
      params: {
        threadId: failedThreadId,
        turnId: failedTurnId,
        willRetry: false,
        error: { message: 'subagent failed', codexErrorInfo: 'other' },
      },
    });
    write({
      method: 'turn/completed',
      params: {
        threadId: failedThreadId,
        turn: {
          id: failedTurnId,
          status: 'failed',
          items: [],
          error: { message: 'subagent failed', codexErrorInfo: 'other' },
        },
      },
    });
    // Another turn on the main thread must not complete the active turn either.
    write({
      method: 'turn/completed',
      params: {
        threadId,
        turn: { id: 'turn-other', status: 'completed', items: [] },
      },
    });
    // The main thread continues after sub-agent turns finish.
    write({
      method: 'item/agentMessage/delta',
      params: {
        threadId,
        turnId: current.turnId,
        itemId: 'msg-1',
        delta: 'still ',
      },
    });
    const finishMain = () => {
      write({
        method: 'item/agentMessage/delta',
        params: {
          threadId,
          turnId: current.turnId,
          itemId: 'msg-1',
          delta: 'working',
        },
      });
      write({ method: 'thread/tokenUsage/updated', params: usage() });
      complete('completed');
    };
    if (process.env.FAKE_CODEX_SUBAGENT_GATE === '1') {
      const gateBase = `${process.env.CODEX_HOME ?? ''}/subagent-gate`;
      const timer = setInterval(() => {
        if (!existsSync(`${gateBase}.release`)) return;
        clearInterval(timer);
        finishMain();
      }, 5);
      return;
    }
    finishMain();
    return;
  }
  if (mode === 'rich') {
    write({
      method: 'item/started',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'commandExecution',
          id: 'cmd-1',
          command: 'echo hi',
          cwd: '/tmp',
          status: 'inProgress',
        },
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'commandExecution',
          id: 'cmd-1',
          command: 'echo hi',
          cwd: '/tmp',
          status: 'completed',
          aggregatedOutput: 'hi\n',
          exitCode: 0,
          durationMs: 10,
        },
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'reasoning',
          id: 'reason-1',
          status: 'completed',
          summary: ['summary'],
          content: ['content'],
        },
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'fileChange',
          id: 'fc-1',
          status: 'completed',
          changes: [{ path: 'a.txt', kind: { type: 'update' }, diff: '+a' }],
        },
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'mcpToolCall',
          id: 'mcp-1',
          status: 'completed',
          server: 'fs',
          tool: 'read',
          arguments: { path: 'a' },
          result: { content: 'x' },
        },
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'message',
          id: 'msg-assistant-1',
          role: 'assistant',
          status: 'completed',
          phase: 'final_answer',
          content: [{ type: 'output_text', text: 'agentgo-smoke-ok' }],
        },
      },
    });
    write({
      method: 'rawResponseItem/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'message',
          id: 'raw-msg-1',
          role: 'assistant',
          status: 'completed',
          phase: 'final_answer',
          content: [{ type: 'output_text', text: 'raw-agentgo-smoke-ok' }],
        },
      },
    });
    write({
      method: 'rawResponseItem/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'reasoning',
          id: 'raw-reason-1',
          summary: [{ type: 'summary_text', text: 'raw summary' }],
          encrypted_content: 'enc-raw',
        },
      },
    });
    // Redundant raw scaffolding/echo that must not reach the transcript.
    const redundant = [
      {
        type: 'function_call',
        id: 'raw-fn-1',
        name: 'exec_command',
        arguments: '{"cmd":"echo hi"}',
        call_id: 'call-1',
      },
      { type: 'function_call_output', id: 'raw-fn-out-1', call_id: 'call-1', output: 'hi\n' },
      {
        type: 'message',
        id: 'raw-user-1',
        role: 'user',
        content: [{ type: 'input_text', text: 'hello' }],
      },
      {
        type: 'message',
        id: 'raw-dev-1',
        role: 'developer',
        content: [{ type: 'input_text', text: 'instructions' }],
      },
      { type: 'web_search_call', id: 'raw-web-1', status: 'completed' },
    ];
    for (const item of redundant) {
      write({ method: 'rawResponseItem/completed', params: { threadId, turnId: current.turnId, item } });
    }
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: {
          type: 'userMessage',
          id: 'thread-user-1',
          content: [{ type: 'text', text: 'hello' }],
        },
      },
    });
    write({
      method: 'item/completed',
      params: {
        threadId,
        turnId: current.turnId,
        item: { type: 'futureThreadItem', id: 'future-1', status: 'completed', payload: { v: 1 } },
      },
    });
  }
  if (mode === 'permission') {
    pendingApproval = 100;
    write({
      jsonrpc: '2.0',
      id: pendingApproval,
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId,
        turnId: current.turnId,
        itemId: 'cmd-1',
        startedAtMs: 0,
        kind: 'command',
        environmentId: null,
        command: 'echo hi',
        reason: 'run a command',
      },
    });
    return;
  }
  if (mode === 'error') {
    complete('failed', { message: 'unauthorized', codexErrorInfo: 'unauthorized' });
    return;
  }
  if (mode === 'error_notification') {
    write({
      method: 'error',
      params: {
        threadId,
        turnId: current.turnId,
        willRetry: false,
        error: {
          message: 'unexpected status 502 Bad Gateway: upstream connect error',
          codexErrorInfo: 'other',
        },
      },
    });
    return;
  }
  if (mode === 'retry_error') {
    write({
      method: 'error',
      params: {
        threadId,
        turnId: current.turnId,
        willRetry: true,
        error: { message: 'transient upstream error', codexErrorInfo: 'serverOverloaded' },
      },
    });
    complete('completed');
    return;
  }
  complete('completed');
}

function runCompact(id) {
  if (mode === 'compact_unsupported') {
    write({ id, error: { code: -32601, message: 'method not found' } });
    return;
  }
  if (mode === 'compact_error') {
    write({ id, error: { code: -32603, message: 'failed to start compaction' } });
    return;
  }
  turnCounter += 1;
  current = { turnId: `turn-${turnCounter}`, threadId };
  write({ id, result: {} });
  write({
    method: 'turn/started',
    params: { threadId, turn: { id: current.turnId, status: 'inProgress', items: [] } },
  });
  write({
    method: 'item/started',
    params: {
      threadId,
      turnId: current.turnId,
      item: { type: 'contextCompaction', id: 'compact-1' },
    },
  });
  write({
    method: 'item/completed',
    params: {
      threadId,
      turnId: current.turnId,
      item: { type: 'contextCompaction', id: 'compact-1', status: 'completed' },
    },
  });
  if (mode === 'compact_hang') return;
  const compactRollout = process.env.FAKE_CODEX_COMPACT_ROLLOUT;
  if (compactRollout) {
    appendFileSync(
      compactRollout,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'compacted',
        payload: {
          message: process.env.FAKE_CODEX_COMPACT_SUMMARY ?? 'fake compacted summary',
          replacement_history: [],
        },
      })}\n`,
    );
  }
  write({ method: 'thread/tokenUsage/updated', params: usage() });
  complete('completed');
}

function runReview(id) {
  if (mode === 'review_unsupported') {
    write({ id, error: { code: -32601, message: 'method not found' } });
    return;
  }
  if (mode === 'review_invalid') {
    write({ id, error: { code: -32602, message: 'branch must not be empty' } });
    return;
  }
  turnCounter += 1;
  current = { turnId: `turn-${turnCounter}`, threadId };
  write({
    id,
    result: {
      turn: { id: current.turnId, status: 'inProgress', items: [] },
      reviewThreadId: threadId,
    },
  });
  write({
    method: 'item/started',
    params: {
      threadId,
      turnId: current.turnId,
      item: { type: 'enteredReviewMode', id: 'review-enter', review: 'Review target' },
    },
  });
  write({
    method: 'item/completed',
    params: {
      threadId,
      turnId: current.turnId,
      item: { type: 'enteredReviewMode', id: 'review-enter', review: 'Review target' },
    },
  });
  if (mode === 'review_hang') return;
  if (mode === 'review_error') {
    complete('failed', { message: 'review failed', codexErrorInfo: 'other' });
    return;
  }
  if (mode === 'review_stream') {
    write({
      method: 'item/agentMessage/delta',
      params: {
        threadId,
        turnId: current.turnId,
        itemId: 'review-msg',
        delta: 'Review result: looks good.',
      },
    });
  }
  write({
    method: 'item/completed',
    params: {
      threadId,
      turnId: current.turnId,
      item: {
        type: 'exitedReviewMode',
        id: 'review-exit',
        review: 'Review result: looks good.',
      },
    },
  });
  write({ method: 'thread/tokenUsage/updated', params: usage() });
  complete('completed');
}

function handle(message) {
  if (requestsFile) {
    appendFileSync(requestsFile, `${JSON.stringify({ method: message.method ?? null, id: message.id ?? null, params: message.params ?? null })}\n`);
  }
  if (message.method === 'initialize') {
    if (mode === 'start_error') {
      write({ id: message.id, error: { code: -32603, message: 'failed to start' } });
      return;
    }
    if (
      mode === 'experimental_rejected' &&
      message.params?.capabilities?.experimentalApi === true
    ) {
      write({ id: message.id, error: { code: -32602, message: 'experimental not supported' } });
      return;
    }
    write({ id: message.id, result: { userAgent: 'fake-codex/0.0.0' } });
    return;
  }
  if (message.method === 'thread/resume' && mode === 'no_inject' && message.params?.history !== undefined) {
    write({ id: message.id, error: { code: -32601, message: 'method not found' } });
    return;
  }
  if (message.method === 'thread/start' || message.method === 'thread/resume') {
    if (mode === 'resume_missing' && message.method === 'thread/resume') {
      write({
        id: message.id,
        error: {
          code: -32603,
          message: `no rollout found for thread id ${message.params?.threadId ?? threadId}`,
        },
      });
      return;
    }
    if (
      mode === 'experimental_rejected' &&
      message.method === 'thread/start' &&
      message.params?.experimentalRawEvents === true
    ) {
      write({ id: message.id, error: { code: -32602, message: 'raw events not supported' } });
      return;
    }
    if (
      mode === 'reset_error' &&
      message.method === 'thread/start' &&
      message.params?.sessionStartSource === 'clear'
    ) {
      write({ id: message.id, error: { code: -32603, message: 'failed to start thread' } });
      return;
    }
    if (message.method === 'thread/start') {
      threadCounter += 1;
      threadId = message.params?.threadId ?? `thread-${threadCounter}`;
    } else {
      threadId = message.params?.threadId ?? threadId;
    }
    const model = message.params?.model ?? 'gpt-5.1-codex';
    write({
      id: message.id,
      result: {
        thread: { id: threadId, cwd: message.params?.cwd ?? process.cwd() },
        model,
        modelProvider: message.params?.modelProvider ?? 'openai',
        cwd: message.params?.cwd ?? process.cwd(),
        approvalPolicy: 'on-request',
        approvalsReviewer: message.params?.approvalsReviewer ?? 'user',
        sandbox: { type: 'workspaceWrite' },
        collaborationMode: {
          mode: 'default',
          settings: {
            model,
            reasoning_effort: null,
            developer_instructions: null,
          },
        },
      },
    });
    return;
  }
  if (message.method === 'thread/inject_items') {
    if (mode === 'no_inject') {
      write({ id: message.id, error: { code: -32601, message: 'method not found' } });
      return;
    }
    if (mode === 'inject_echo') {
      // Real app-servers notify injected items before turn/start acknowledges
      // the turn; the adapter must not mirror them as new transcript lines.
      write({
        method: 'item/completed',
        params: {
          threadId,
          item: {
            type: 'agentMessage',
            id: 'msg-injected-echo',
            text: 'echoed seed message',
            status: 'completed',
          },
        },
      });
    }
    write({ id: message.id, result: {} });
    return;
  }
  if (message.method === 'thread/compact/start') {
    runCompact(message.id);
    return;
  }
  if (message.method === 'review/start') {
    runReview(message.id);
    return;
  }
  if (message.method === 'turn/start') {
    runTurn(message.params ?? {}, message.id);
    return;
  }
  if (message.method === 'turn/steer') {
    write({ id: message.id, result: { turnId: current?.turnId ?? 'turn-1' } });
    return;
  }
  if (message.method === 'turn/interrupt') {
    write({ id: message.id, result: {} });
    if (current) complete('interrupted');
    return;
  }
  if (message.method === 'config/read') {
    if (mode === 'status_config_error') {
      write({ id: message.id, error: { code: -32603, message: 'config unavailable' } });
      return;
    }
    write({
      id: message.id,
      result: {
        config: {
          model: 'gpt-5.1-codex',
          model_provider: 'openai',
          model_reasoning_effort: 'high',
          approval_policy: 'on-request',
          sandbox_mode: 'workspace-write',
          model_context_window: 258000,
        },
        origins: {},
      },
    });
    return;
  }
  if (message.method === 'account/read') {
    if (mode === 'status_account_error') {
      write({ id: message.id, error: { code: -32601, message: 'method not found' } });
      return;
    }
    write({
      id: message.id,
      result: {
        account: {
          type: 'chatgpt',
          email: 'dev@example.com',
          planType: 'plus',
          workspaceName: 'Secret Workspace',
        },
        requiresOpenaiAuth: true,
        userId: 'user-secret',
      },
    });
    return;
  }
  if (message.method === 'account/rateLimits/read') {
    if (mode === 'status_ratelimit_error') {
      write({ id: message.id, error: { code: -32603, message: 'rate limits unavailable' } });
      return;
    }
    write({
      id: message.id,
      result: {
        rateLimits: {
          limitId: 'codex',
          planType: 'plus',
          primary: {
            usedPercent: 20,
            windowDurationMins: 300,
            resetsAt: 1767225600,
          },
          secondary: {
            usedPercent: 5,
            windowDurationMins: 10080,
            resetsAt: null,
          },
        },
        rateLimitsByLimitId: null,
      },
    });
    return;
  }
  if (pendingApproval !== null && message.id === pendingApproval) {
    pendingApproval = null;
    const decision = message.result?.decision;
    if (decision === 'accept') complete('completed');
    else complete('failed', { message: 'declined', codexErrorInfo: 'other' });
    return;
  }
  if (message.id !== undefined) {
    write({ id: message.id, error: { code: -32601, message: 'method not found' } });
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
    if (line.trim()) {
      try {
        handle(JSON.parse(line));
      } catch {
        // ignore malformed lines
      }
    }
    newline = buffer.indexOf('\n');
  }
});

process.on('SIGTERM', () => process.exit(0));
process.on('exit', () => process.exit(0));
