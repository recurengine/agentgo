export interface CanonicalTextBlock {
  type: 'text';
  text: string;
}

export interface CanonicalToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

export interface CanonicalToolResultBlock {
  type: 'tool_result';
  toolUseId: string;
  content: string;
}

export type CanonicalBlock =
  | CanonicalTextBlock
  | CanonicalToolUseBlock
  | CanonicalToolResultBlock;

export interface CanonicalMessage {
  role: 'user' | 'assistant';
  content: CanonicalBlock[];
}

export interface CanonicalTool {
  name: string;
  description?: string;
  inputSchema: unknown;
}

export interface CanonicalRequest {
  model: string;
  system?: string;
  messages: CanonicalMessage[];
  tools: CanonicalTool[];
  maxTokens?: number;
  stream: boolean;
}

export type CanonicalEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
    }
  | { type: 'stop'; reason?: string }
  | { type: 'error'; code: string; message: string };

export function textOf(blocks: readonly CanonicalBlock[]): string {
  return blocks
    .filter((block): block is CanonicalTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

export function stringContent(content: unknown): CanonicalBlock[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  const blocks: CanonicalBlock[] = [];
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record.type === 'text' && typeof record.text === 'string') {
      blocks.push({ type: 'text', text: record.text });
    }
    if (record.type === 'tool_use' && typeof record.id === 'string' && typeof record.name === 'string') {
      blocks.push({ type: 'tool_use', id: record.id, name: record.name, input: record.input });
    }
    if (record.type === 'tool_result' && typeof record.tool_use_id === 'string') {
      blocks.push({
        type: 'tool_result',
        toolUseId: record.tool_use_id,
        content:
          typeof record.content === 'string'
            ? record.content
            : JSON.stringify(record.content ?? ''),
      });
    }
  }
  return blocks;
}
