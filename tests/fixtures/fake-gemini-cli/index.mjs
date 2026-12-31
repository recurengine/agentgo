#!/usr/bin/env node
import { appendFileSync } from 'node:fs';

const baseUrl = process.env.GOOGLE_GEMINI_BASE_URL;
const apiKey = process.env.GEMINI_API_KEY;
const defaultModel = process.env.GEMINI_MODEL;
const envFile = process.env.FAKE_GEMINI_ENV_FILE;
const forbidden = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY'].filter(
  (key) => (process.env[key] ?? '').length > 0,
);

let sessionId = 'gemini-acp-session-1';
let pendingPromptId = null;

function write(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function record(extra) {
  if (!envFile) return;
  appendFileSync(
    envFile,
    `${JSON.stringify({
      pid: process.pid,
      baseUrl,
      apiKey,
      model: defaultModel,
      forbidden,
      ...extra,
    })}\n`,
  );
}

function textUpdate(text) {
  write({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    },
  });
}

function promptText(params) {
  const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

async function runPrompt(message) {
  const promptId = message.id;
  pendingPromptId = promptId;
  const model = defaultModel ?? 'gemini-model';
  record({
    turnModel: model,
    turnId: message.params?.sessionId ?? null,
  });

  try {
    if (!baseUrl || !apiKey || forbidden.length > 0) {
      write({ id: promptId, result: { stopReason: 'end_turn' } });
      return;
    }
    const url = `${baseUrl.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: promptText(message.params) }] }],
      }),
    });
    if (!response.ok) {
      write({ id: promptId, result: { stopReason: 'end_turn' } });
      return;
    }
    const raw = await response.text();
    for (const line of raw.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice('data: '.length);
      if (data === '[DONE]') continue;
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      const parts = event.candidates?.[0]?.content?.parts ?? [];
      for (const part of parts) {
        if (typeof part.text === 'string' && part.text.length > 0) {
          textUpdate(part.text);
        }
      }
    }
  } catch {
    // The turn still terminates below; the test will assert the upstream call.
  }
  if (pendingPromptId === promptId) {
    pendingPromptId = null;
    write({ id: promptId, result: { stopReason: 'end_turn' } });
  }
}

function handle(message) {
  switch (message.method) {
    case 'initialize':
      write({
        id: message.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            promptCapabilities: {
              image: false,
              audio: false,
              embeddedContext: false,
            },
          },
          agentInfo: { name: 'fake-gemini-acp', version: '0.0.1' },
        },
      });
      return;
    case 'session/new':
      sessionId = 'gemini-acp-session-1';
      write({ id: message.id, result: { sessionId } });
      return;
    case 'session/resume':
    case 'session/load':
      sessionId = message.params?.sessionId ?? sessionId;
      write({ id: message.id, result: { sessionId } });
      return;
    case 'session/set_model':
      write({
        id: message.id,
        result: { currentModelId: message.params?.modelId ?? defaultModel },
      });
      return;
    case 'session/set_mode':
    case 'session/set_config_option':
      write({ id: message.id, result: {} });
      return;
    case 'session/prompt':
      void runPrompt(message);
      return;
    case 'session/cancel': {
      const promptId = pendingPromptId;
      pendingPromptId = null;
      if (promptId !== null) {
        write({ id: promptId, result: { stopReason: 'cancelled' } });
      }
      return;
    }
    case 'session/close':
      write({ id: message.id, result: {} });
      return;
    case 'shutdown':
    case 'exit':
      process.exit(0);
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
    if (line.trim().length > 0) {
      try {
        handle(JSON.parse(line));
      } catch {
        // Ignore malformed input.
      }
    }
    newline = buffer.indexOf('\n');
  }
});

process.on('SIGTERM', () => process.exit(0));
