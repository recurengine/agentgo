export interface SseMessage {
  event?: string;
  data: string;
}

export async function* parseSse(
  body: ReadableStream<Uint8Array> | null,
): AsyncIterable<SseMessage> {
  if (body === null) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.length === 0) {
          if (dataLines.length > 0) {
            yield { ...(eventName === undefined ? {} : { event: eventName }), data: dataLines.join('\n') };
          }
          eventName = undefined;
          dataLines = [];
        } else if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trimStart());
        }
        newline = buffer.indexOf('\n');
      }
    }
    if (dataLines.length > 0) {
      yield { ...(eventName === undefined ? {} : { event: eventName }), data: dataLines.join('\n') };
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function sseLine(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function dataLine(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}
