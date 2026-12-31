import { createServer } from 'node:http';

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text.length === 0 ? {} : JSON.parse(text));
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(response, status, body) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
  });
  response.end(data);
}

function sendSse(response, events) {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  for (const event of events) response.write(event);
  response.end();
}

function anthropicEvents(mode) {
  const events = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_fake","type":"message","role":"assistant","model":"fake-upstream","content":[]}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"fake "}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"upstream"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  ];
  if (mode === 'tool') {
    events.push(
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tool-1","name":"read","input":{}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"x\\"}"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
    );
  }
  events.push(
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":3,"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  );
  return events;
}

function chatEvents(mode) {
  const events = [
    'data: {"id":"chatcmpl-fake","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"fake "},"finish_reason":null}]}\n\n',
    'data: {"id":"chatcmpl-fake","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"upstream"},"finish_reason":null}]}\n\n',
  ];
  if (mode === 'tool') {
    events.push(
      'data: {"id":"chatcmpl-fake","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"tool-1","type":"function","function":{"name":"read","arguments":"{\\"path\\":\\"x\\"}"}}]},"finish_reason":null}]}\n\n',
    );
  }
  events.push(
    'data: {"id":"chatcmpl-fake","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
    'data: [DONE]\n\n',
  );
  return events;
}

function geminiEvents(mode) {
  const events = [
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"fake "}]}}]}\n\n',
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"upstream"}]}}]}\n\n',
  ];
  if (mode === 'tool') {
    events.push(
      'data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"read","args":{"path":"x"}}}]}}]}\n\n',
    );
  }
  events.push(
    'data: {"candidates":[{"content":{"role":"model","parts":[]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2}}\n\n',
  );
  return events;
}

function responsesEvents(mode) {
  const events = [
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"fake "}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"upstream"}\n\n',
  ];
  if (mode === 'tool') {
    events.push(
      'event: response.output_item.added\ndata: {"type":"response.output_item.added","item":{"type":"function_call","call_id":"tool-1","name":"read","arguments":"{\\"path\\":\\"x\\"}"}}\n\n',
    );
  }
  events.push(
    'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":3,"output_tokens":2}}}\n\n',
  );
  return events;
}

export async function startFakeUpstream(options = {}) {
  const mode = options.mode ?? 'text';
  const requests = [];
  let closed = 0;
  const server = createServer(async (request, response) => {
    const rawUrl = request.url ?? '/';
    const path = new URL(rawUrl, 'http://127.0.0.1').pathname;
    const body = await readBody(request);
    requests.push({
      path,
      url: rawUrl,
      method: request.method ?? '',
      headers: request.headers,
      body,
    });
    if (mode === 'hang' && path === '/v1/messages') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"first"}}\n\n',
      );
      const timer = setInterval(() => response.write(': ping\n\n'), 50);
      response.on('close', () => {
        closed += 1;
        clearInterval(timer);
      });
      return;
    }
    if (mode === 'rate_limit') {
      response.writeHead(429, { 'retry-after': '1', 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'rate limited' } }));
      return;
    }
    if (mode === 'auth_error') {
      sendJson(response, 401, { error: { message: 'bad key' } });
      return;
    }
    if (path === '/v1/messages/count_tokens') {
      sendJson(response, 200, { input_tokens: 3 });
      return;
    }
    if (path === '/v1/messages') {
      sendSse(response, anthropicEvents(mode));
      return;
    }
    if (path === '/v1/chat/completions') {
      sendSse(response, chatEvents(mode));
      return;
    }
    if (path === '/v1/responses') {
      sendSse(response, responsesEvents(mode));
      return;
    }
    if (/^\/v1beta\/models\/[^/:]+:(generateContent|streamGenerateContent)$/.test(path)) {
      sendSse(response, geminiEvents(mode));
      return;
    }
    sendJson(response, 404, { error: { message: 'not found' } });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    get closed() {
      return closed;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
