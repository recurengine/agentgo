#!/usr/bin/env node
import { appendFileSync } from 'node:fs';

const mode = process.env.FAKE_ACP_MODE ?? 'happy';
const requestsFile = process.env.FAKE_ACP_REQUESTS_FILE;
const envFile = process.env.FAKE_ACP_ENV_FILE;
let nextId = 1;
let nextServerId = 1000;
let sessionCounter = 0;
let sessionId = 'acp-session-1';
let pendingPrompt = null;
let pendingPermission = null;
const currentConfig = {
  model: JSON.stringify(['agentgo', 'stale-model']),
  reasoning_effort: 'low',
};

if (envFile) {
  appendFileSync(
    envFile,
    `${JSON.stringify({
      dshHome: process.env.DSH_HOME ?? null,
      gatewayToken: process.env.AGENTGO_GATEWAY_TOKEN ?? null,
      deepseekApiKeyPresent: process.env.DEEPSEEK_API_KEY !== undefined,
      openaiApiKeyPresent: process.env.OPENAI_API_KEY !== undefined,
      anthropicApiKeyPresent: process.env.ANTHROPIC_API_KEY !== undefined,
      deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL ?? null,
      openaiBaseUrl: process.env.OPENAI_BASE_URL ?? null,
      anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL ?? null,
    })}\n`,
  );
}

function write(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function record(message) {
  if (!requestsFile) return;
  appendFileSync(
    requestsFile,
    `${JSON.stringify({
      method: message.method ?? null,
      id: message.id ?? null,
      params: message.params ?? null,
    })}\n`,
  );
}

function capabilities() {
  if (mode === 'no_resume' || mode === 'no_resume_exit') {
    return {
      loadSession: false,
      sessionCapabilities: { resume: false },
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
    };
  }
  if (mode === 'load_only') {
    return {
      loadSession: true,
      sessionCapabilities: { resume: false },
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
    };
  }
  if (process.env.FAKE_ACP_OBJECT_CAPABILITIES === '1') {
    return {
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
      sessionCapabilities: { close: {}, list: {}, resume: {} },
    };
  }
  return {
    loadSession: true,
    sessionCapabilities: { resume: true },
    promptCapabilities: { image: false, audio: false, embeddedContext: false },
  };
}

function advertisedCommands() {
  const mode = process.env.FAKE_ACP_COMMANDS;
  if (!mode) return null;
  if (mode === 'empty') return [];
  if (mode === 'malformed') {
    return [
      { name: 123, description: 'invalid name' },
      { description: 'missing name' },
      { name: '/review', description: 42, argumentHint: '<path>', aliases: ['rv', 7] },
      { name: 'test', inputHint: 'args' },
    ];
  }
  return [
    { name: 'review', description: 'Review changes', input: { hint: '<path>' } },
    { name: 'test', description: 'Run tests' },
  ];
}

function sendAvailableCommands() {
  const commands = advertisedCommands();
  if (commands === null) return;
  write({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: commands,
      },
    },
  });
}

function thoughtUpdate(text, messageId) {
  write({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_thought_chunk',
        ...(messageId === undefined ? {} : { messageId }),
        content: { type: 'text', text },
      },
    },
  });
}

function updatesFor(id) {
  if (mode === 'thinking' || mode === 'thinking_hang') {
    thoughtUpdate('');
    thoughtUpdate('Let me ');
    // Metadata-only updates must not split the thought segment.
    write({
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'usage_update', inputTokens: 1, outputTokens: 1 },
      },
    });
    thoughtUpdate('think.');
    write({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'image', data: 'ignored' },
        },
      },
    });
  }
  if (mode === 'thinking_message_id') {
    thoughtUpdate('Part A ', 'thought-1');
    thoughtUpdate('and B.', 'thought-1');
    thoughtUpdate('Other.', 'thought-2');
  }
  if (mode === 'thinking' || mode === 'thinking_hang' || mode === 'thinking_message_id') {
    write({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg-1',
          content: { type: 'text', text: mode === 'thinking_message_id' ? 'done' : 'hello ' },
        },
      },
    });
  }
  if (mode === 'thinking' || mode === 'thinking_hang') {
    thoughtUpdate('Second ');
    thoughtUpdate('segment.');
    write({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          title: 'Bash',
          kind: 'execute',
          status: 'inProgress',
          rawInput: { command: 'echo hi' },
        },
      },
    });
    write({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tool-1',
          status: 'completed',
          rawOutput: 'hi\n',
        },
      },
    });
    if (mode === 'thinking_hang') return;
    write({ id, result: { stopReason: 'end_turn' } });
    pendingPrompt = null;
    return;
  }
  if (mode === 'thinking_message_id') {
    write({ id, result: { stopReason: 'end_turn' } });
    pendingPrompt = null;
    return;
  }
  write({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg-1',
        content: { type: 'text', text: 'hello ' },
      },
    },
  });
  if (process.env.FAKE_ACP_AUTO_COMPACT_PATH) {
    appendCompactionLine(
      process.env.FAKE_ACP_AUTO_COMPACT_PATH,
      process.env.FAKE_ACP_AUTO_COMPACT_LINE,
    );
    const delay = Number(process.env.FAKE_ACP_AUTO_COMPACT_DELAY_MS ?? '0');
    if (delay > 0) {
      setTimeout(() => defaultUpdatesTail(id), delay);
      return;
    }
  }
  defaultUpdatesTail(id);
}

function appendCompactionLine(path, line) {
  if (!path || line === undefined || line === '') return;
  appendFileSync(path, `${line}\n`);
}

function defaultUpdatesTail(id) {
  write({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg-1',
        content: { type: 'text', text: 'world' },
      },
    },
  });
  write({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: 'Bash',
        kind: 'execute',
        status: 'inProgress',
        rawInput: { command: 'echo hi' },
      },
    },
  });
  write({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        rawOutput: 'hi\n',
      },
    },
  });
  if (mode === 'permission') {
    pendingPermission = nextServerId;
    nextServerId += 1;
    write({
      id: pendingPermission,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { toolCallId: 'tool-1', title: 'Bash', kind: 'execute' },
        options: [
          { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    });
    return;
  }
  if (mode === 'hang') return;
  write({ id, result: { stopReason: 'end_turn' } });
  pendingPrompt = null;
  if (mode === 'no_resume_exit') {
    // Simulate a CLI whose peer exits between turns and cannot resume.
    setTimeout(() => process.exit(0), 20);
  }
}

function requestedConfigOptions() {
  return (process.env.FAKE_ACP_CONFIG_OPTIONS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

function sessionConfigOptions() {
  const requested = new Set(requestedConfigOptions());
  const options = [];
  if (requested.has('model')) {
    options.push({
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: currentConfig.model,
      options: [
        {
          group: 'agentgo',
          name: 'agentgo',
          options: [
            { value: JSON.stringify(['agentgo', 'stale-model']), name: 'stale-model' },
            { value: JSON.stringify(['agentgo', 'agentgo-model']), name: 'deepseek-flash' },
          ],
        },
      ],
    });
  }
  if (requested.has('reasoning_effort')) {
    options.push({
      id: 'reasoning_effort',
      name: 'Reasoning effort',
      category: 'thought_level',
      type: 'select',
      currentValue: currentConfig.reasoning_effort,
      options: [
        { value: 'low', name: 'low' },
        { value: 'medium', name: 'medium' },
        { value: 'high', name: 'high' },
      ],
    });
  }
  return options;
}

function nativeModes() {
  const configured = process.env.FAKE_ACP_AVAILABLE_MODES;
  if (configured === undefined) return [{ id: 'default' }, { id: 'plan' }];
  return configured
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
    .map((id) => ({ id }));
}

function advertisedModels() {
  if (process.env.FAKE_ACP_MODELS !== '1') return null;
  return {
    availableModels: [
      { modelId: 'model-a', name: 'Model A', description: 'first' },
      { modelId: 'model-b', name: 'Model B', description: 'second' },
    ],
    currentModelId: process.env.FAKE_ACP_CURRENT_MODEL ?? 'model-a',
  };
}

function sessionState() {
  if (process.env.FAKE_ACP_CONFIG_MODES === '1') {
    return {
      configOptions: [
        {
          id: 'mode',
          name: 'Session Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'build',
          options: [
            { value: 'default', name: 'default' },
            { value: 'build', name: 'build' },
            { value: 'plan', name: 'plan' },
            { value: 'auto', name: 'auto' },
            { value: 'acceptEdits', name: 'acceptEdits' },
          ],
        },
        ...sessionConfigOptions(),
      ],
    };
  }
  const configOptions = sessionConfigOptions();
  const modes = nativeModes();
  const models = advertisedModels();
  return {
    ...(modes.length === 0 ? {} : { modes: { availableModes: modes } }),
    ...(configOptions.length === 0 ? {} : { configOptions }),
    ...(models === null ? {} : { models }),
  };
}

function handle(message) {  record(message);
  if (message.id !== undefined && message.method === undefined) {
    if (pendingPermission !== null && message.id === pendingPermission) {
      pendingPermission = null;
      const promptId = pendingPrompt;
      pendingPrompt = null;
      if (promptId !== null) write({ id: promptId, result: { stopReason: 'end_turn' } });
    }
    return;
  }
  switch (message.method) {
    case 'initialize':
      write({
        id: message.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: capabilities(),
          agentInfo: { name: 'fake-acp', version: '0.0.1' },
        },
      });
      return;
    case 'session/new': {
      sessionCounter += 1;
      sessionId = `acp-session-${sessionCounter}`;
      sendAvailableCommands();
      write({
        id: message.id,
        result: {
          sessionId,
          ...sessionState(),
        },
      });
      return;
    }
    case 'session/resume':
      if (mode === 'resume_missing') {
        write({ id: message.id, error: { code: -32002, message: 'session not found' } });
        return;
      }
      sessionId = message.params?.sessionId ?? sessionId;
      if (process.env.FAKE_ACP_RESUME_REPLAY === '1') {
        // Replay old history during resume; the adapter must suppress it.
        write({
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              messageId: 'replay-resume',
              content: { type: 'text', text: 'REPLAYED' },
            },
          },
        });
      }
      sendAvailableCommands();
      write({
        id: message.id,
        result: {
          sessionId,
          ...sessionState(),
        },
      });
      return;
    case 'session/list': {
      let sessions = [];
      try {
        sessions = JSON.parse(process.env.FAKE_ACP_SESSIONS ?? '[]');
      } catch {
        sessions = [];
      }
      write({ id: message.id, result: { sessions } });
      return;
    }
    case 'session/load':
      sessionId = message.params?.sessionId ?? sessionId;
      if (process.env.FAKE_ACP_REPLAY !== undefined) {
        let replay = [];
        try {
          replay = JSON.parse(process.env.FAKE_ACP_REPLAY ?? '[]');
        } catch {
          replay = [];
        }
        for (const update of replay) {
          write({
            method: 'session/update',
            params: { sessionId, update },
          });
        }
        sendAvailableCommands();
        write({ id: message.id, result: {} });
        return;
      }
      // Replay an old update while loading; the adapter must suppress it.
      write({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'replay-1',
            content: { type: 'text', text: 'REPLAYED' },
          },
        },
      });
      sendAvailableCommands();
      write({ id: message.id, result: {} });
      return;
    case 'session/set_mode':
      write({ id: message.id, result: {} });
      return;
    case 'session/set_model': {
      if (process.env.FAKE_ACP_SET_MODEL_ERROR === 'method_not_found') {
        write({ id: message.id, error: { code: -32601, message: 'method not found' } });
        return;
      }
      const modelId = message.params?.modelId;
      if (typeof modelId === 'string') currentConfig.model = modelId;
      write({ id: message.id, result: { currentModelId: modelId } });
      return;
    }
    case 'session/set_config_option': {
      if (process.env.FAKE_ACP_SET_CONFIG_ERROR === 'method_not_found') {
        write({ id: message.id, error: { code: -32601, message: 'method not found' } });
        return;
      }
      const configId = message.params?.configId;
      const value = message.params?.value;
      if (typeof configId === 'string' && typeof value === 'string') {
        currentConfig[configId] = value;
      }
      write({ id: message.id, result: { configOptions: sessionConfigOptions() } });
      return;
    }
    case 'session/prompt':
      pendingPrompt = message.id;
      updatesFor(message.id);
      if (process.env.FAKE_ACP_ASYNC_COMPACT_PATH) {
        const delay = Number(process.env.FAKE_ACP_ASYNC_COMPACT_DELAY_MS ?? '50');
        setTimeout(
          () =>
            appendCompactionLine(
              process.env.FAKE_ACP_ASYNC_COMPACT_PATH,
              process.env.FAKE_ACP_ASYNC_COMPACT_LINE,
            ),
          delay,
        );
      }
      return;
    case 'session/cancel': {
      const promptId = pendingPrompt;
      pendingPrompt = null;
      if (promptId !== null) write({ id: promptId, result: { stopReason: 'cancelled' } });
      return;
    }
    case 'session/close':
      write({ id: message.id, result: {} });
      return;
    default:
      if (message.id !== undefined) {
        write({ id: message.id, error: { code: -32601, message: 'method not found' } });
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
