import { describe, expect, it } from 'vitest';
import {
  MOBILE_TOOL_VALUE_MAX_CHARS,
  projectMobileLinePayload,
  projectMobileLivePayload,
  projectMobileLiveSnapshot,
  projectMobileToolValue,
} from './projection.js';

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object');
  }
  return value as Record<string, unknown>;
}

describe('[mobile-remote-access/mobile-tool-payload-projection] 手机端工具载荷展示投影', () => {
  it('截断 durable 工具输入/结果与原始块，保留展示字段且不截断普通文本', () => {
    const huge = 'A'.repeat(200_000);
    const assistantText = 'ordinary assistant text '.repeat(200);
    const payload = {
      type: 'assistant',
      uuid: 'assistant-1',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: assistantText },
          {
            type: 'tool_use',
            id: 'tool-1',
            name: 'cloudflare.execute',
            input: {
              server: 'cloudflare',
              tool: 'execute',
              arguments: { code: `atob("${huge}")` },
            },
          },
          {
            type: 'tool_result',
            tool_use_id: 'tool-1',
            content: huge,
          },
          {
            type: 'agentgo_raw',
            itemType: 'custom',
            item: { output: huge },
          },
        ],
      },
      toolUseResult: { content: huge, exitCode: 0 },
    };

    const projected = record(projectMobileLinePayload(payload));
    const content = record(projected.message).content as Array<Record<string, unknown>>;
    expect(content[0]?.text).toBe(assistantText);
    const toolUse = record(content[1]);
    expect(toolUse.name).toBe('cloudflare.execute');
    const toolInput = record(toolUse.input);
    expect(toolInput.server).toBe('cloudflare');
    expect(toolInput.tool).toBe('execute');
    const code = record(toolInput.arguments).code as string;
    expect(code.length).toBeLessThan(MOBILE_TOOL_VALUE_MAX_CHARS);
    expect(code).toContain('truncated for mobile');
    expect(content[2]?.tool_use_id).toBe('tool-1');
    expect(content[2]?.content).toContain('truncated for mobile');
    expect(record(content[3]).itemType).toBe('custom');
    expect(record(record(content[3]).item).output).toContain('truncated for mobile');
    expect(record(projected.toolUseResult).exitCode).toBe(0);
    expect(record(projected.toolUseResult).content).toContain('truncated for mobile');
    expect(JSON.stringify(projected).length).toBeLessThan(60_000);
  });

  it('单个工具值总字符受预算约束并保留小字段', () => {
    const projected = record(
      projectMobileToolValue({
        command: 'echo hi',
        exitCode: 0,
        chunks: Array.from({ length: 20 }, () => 'B'.repeat(20_000)),
      }),
    );
    expect(projected.command).toBe('echo hi');
    expect(projected.exitCode).toBe(0);
    expect(JSON.stringify(projected).length).toBeLessThan(MOBILE_TOOL_VALUE_MAX_CHARS + 4_000);
  });
});

describe('[mobile-remote-access/mobile-live-tool-payload-projection] 手机端 live 工具载荷展示投影', () => {
  it('投影 turn.snapshot 与 turn.item.* 中的 toolCall，保留普通 assistant item', () => {
    const huge = 'C'.repeat(200_000);
    const toolCall = {
      type: 'toolCall',
      id: 'tool-live-1',
      name: 'cloudflare.execute',
      kind: 'mcp',
      status: 'in_progress',
      input: { arguments: { code: huge } },
      result: { content: huge },
      raw: { arguments: { code: huge } },
      subagentItems: [
        {
          type: 'toolCall',
          id: 'child-tool',
          name: 'exec_command',
          kind: 'command',
          input: { command: huge },
        },
      ],
    };
    const snapshot = record(
      projectMobileLivePayload({
        turnId: 'turn-1',
        items: [
          { type: 'agentMessage', id: 'm1', text: 'visible reply', status: 'completed' },
          toolCall,
        ],
      }),
    );
    const items = snapshot.items as Array<Record<string, unknown>>;
    expect(items[0]).toEqual({
      type: 'agentMessage',
      id: 'm1',
      text: 'visible reply',
      status: 'completed',
    });
    const projectedTool = items[1]!;
    expect(projectedTool.name).toBe('cloudflare.execute');
    expect(projectedTool.kind).toBe('mcp');
    expect(projectedTool.status).toBe('in_progress');
    expect(JSON.stringify(projectedTool.input)).toContain('truncated for mobile');
    expect(JSON.stringify(projectedTool.result)).toContain('truncated for mobile');
    expect(JSON.stringify(projectedTool.raw)).toContain('truncated for mobile');
    const child = (projectedTool.subagentItems as Array<Record<string, unknown>>)[0]!;
    expect(child.name).toBe('exec_command');
    expect(JSON.stringify(child.input)).toContain('truncated for mobile');
    expect(JSON.stringify(projectedTool).length).toBeLessThan(80_000);

    const liveEvent = record(
      projectMobileLivePayload({ turnId: 'turn-1', item: toolCall }),
    );
    expect(record(liveEvent.item).name).toBe('cloudflare.execute');
    expect(JSON.stringify(liveEvent).length).toBeLessThan(80_000);
  });
});

describe('[mobile-remote-access/live-snapshot-budget] live 快照字节预算', () => {
  it('只保留最新的连续进行中项且维持原顺序', () => {
    const text = 'x'.repeat(120_000);
    const items = [
      { type: 'agentMessage', id: 'm1', text, status: 'completed' },
      { type: 'agentMessage', id: 'm2', text, status: 'completed' },
      { type: 'agentMessage', id: 'm3', text, status: 'inProgress' },
    ];
    const projected = record(
      projectMobileLiveSnapshot({ turnId: 'turn-1', items }, 260_000),
    );
    const kept = projected.items as Array<Record<string, unknown>>;
    expect(kept.map((item) => item.id)).toEqual(['m2', 'm3']);
  });

  it('最新项自身超过预算时省略整份快照', () => {
    expect(
      projectMobileLiveSnapshot(
        {
          turnId: 'turn-1',
          items: [{ type: 'agentMessage', id: 'm1', text: 'x'.repeat(120_000) }],
        },
        10_000,
      ),
    ).toBeUndefined();
  });

  it('没有进行中项时保留空的快照载荷', () => {
    const projected = record(
      projectMobileLiveSnapshot({ turnId: 'turn-1', items: [] }, 10_000),
    );
    expect(projected.items).toEqual([]);
  });
});
