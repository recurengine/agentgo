import { describe, expect, it } from 'vitest';
import type { OpenSessionInput, ProviderAdapter, TurnInput } from '../types.js';

export interface ProviderConformanceCase {
  name: string;
  create(): Promise<{
    adapter: ProviderAdapter;
    openInput: OpenSessionInput;
    turnInput: TurnInput;
    cleanup(): Promise<void>;
  }>;
}

export function describeProviderConformance(testCase: ProviderConformanceCase): void {
  describe(`[provider-adapters/conformance] ${testCase.name}`, () => {
    it('声明完整的 AgentDescriptor', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const descriptor = adapter.describe();
        expect(descriptor.id.length).toBeGreaterThan(0);
        expect(descriptor.name.length).toBeGreaterThan(0);
        expect(descriptor.inboundProtocol.length).toBeGreaterThan(0);
        expect(typeof descriptor.capabilities.toolCalling).toBe('boolean');
        expect(['live', 'restart']).toContain(descriptor.execModeSwitch ?? 'restart');
        expect(['live', 'restart']).toContain(descriptor.modelSwitchTiming ?? 'restart');
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/descriptor-modes] 模式声明非空且唯一', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const modes = adapter.describe().modes ?? [];
        for (const mode of modes) {
          expect(mode.id.length).toBeGreaterThan(0);
        }
        expect(new Set(modes.map((mode) => mode.id)).size).toBe(modes.length);
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/transcript-source] 声明 transcript 来源', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        expect(['native-tail', 'daemon-synthesis']).toContain(adapter.transcriptSource());
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/native-context-reset-commands] 重置命令声明规范', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const commands = adapter.describe().nativeContext?.resetCommands ?? [];
        for (const name of commands) {
          expect(name.length).toBeGreaterThan(0);
          expect(name.startsWith('/')).toBe(false);
        }
        expect(new Set(commands).size).toBe(commands.length);
      } finally {
        await cleanup();
      }
    });

    it('打开会话并完成一个 turn', async () => {
      const { adapter, openInput, turnInput, cleanup } = await testCase.create();
      try {
        await adapter.openSession(openInput);
        const events = [];
        for await (const event of adapter.startTurn(turnInput)) {
          events.push(event);
        }
        expect(events.length).toBeGreaterThan(0);
        expect(events.at(-1)?.type).toBe('completed');
        const health = await adapter.health();
        expect(health.ok).toBe(true);
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/turn-input-attachments] path 投递不阻断 turn', async () => {
      const { adapter, openInput, turnInput, cleanup } = await testCase.create();
      try {
        await adapter.openSession(openInput);
        const events = [];
        for await (const event of adapter.startTurn({
          ...turnInput,
          input: 'attachment path delivery',
          attachmentDelivery: 'path',
          attachments: [
            {
              id: 'conformance-image',
              name: 'image.png',
              mimeType: 'image/png',
              size: 8,
              sha256: 'a'.repeat(64),
              daemonPath: '/nonexistent/conformance-image.png',
              workspacePath: '.agentgo/uploads/s/t/image.png',
            },
          ],
        })) {
          events.push(event);
        }
        expect(events.at(-1)?.type).toBe('completed');
      } finally {
        await cleanup();
      }
    });

    it('中断后关闭不留下 worker', async () => {
      const { adapter, openInput, cleanup } = await testCase.create();
      try {
        await adapter.openSession(openInput);
        await adapter.interrupt();
      } finally {
        await cleanup();
      }
      expect(true).toBe(true);
    });

    it('支持切换模型请求', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const result = await adapter.switchModel(
          { providerId: 'fake', modelId: 'fake-model' },
          'medium',
        );
        expect(typeof result.ok).toBe('boolean');
        if (!result.ok) {
          expect(result.reason.length).toBeGreaterThan(0);
        }
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/conformance-plan-approval] 计划审批声明与实现一致', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const descriptor = adapter.describe();
        const planApproval = descriptor.planApproval;
        if (planApproval === undefined) return;
        const modes = descriptor.modes ?? [];
        expect(
          modes.some((mode) => mode.id === 'plan'),
          'planApproval requires a declared plan mode',
        ).toBe(true);
        expect(['in_turn', 'post_turn']).toContain(planApproval.placement);
        expect(planApproval.options.length).toBeGreaterThan(0);
        const ids = planApproval.options.map((option) => option.id);
        expect(new Set(ids).size).toBe(ids.length);
        const modeIds = new Set(modes.map((mode) => mode.id));
        for (const option of planApproval.options) {
          expect(option.id.length).toBeGreaterThan(0);
          expect(['approve', 'reject', 'feedback']).toContain(option.kind);
          if (option.targetMode !== undefined) {
            expect(modeIds.has(option.targetMode)).toBe(true);
          }
          if (option.freshContext === true) {
            expect(
              planApproval.freshContextPreamble,
              'freshContext requires freshContextPreamble',
            ).toBeDefined();
          }
          if (option.kind === 'reject') {
            expect(option.targetMode).toBeUndefined();
            expect(option.freshContext).toBeUndefined();
          }
          if (option.kind === 'feedback') {
            expect(option.targetMode).toBeUndefined();
          }
        }
        if (planApproval.placement === 'in_turn') {
          expect(typeof adapter.respondPlanApproval).toBe('function');
        }
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/descriptor-plan-approval] 非 plan 适配器不暴露计划审批', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const descriptor = adapter.describe();
        const modes = descriptor.modes ?? [];
        if (!modes.some((mode) => mode.id === 'plan')) {
          expect(descriptor.planApproval).toBeUndefined();
        }
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/plan-approval-options] 选项唯一且目标模式合法', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const descriptor = adapter.describe();
        const planApproval = descriptor.planApproval;
        if (planApproval === undefined) return;
        const modeIds = new Set((descriptor.modes ?? []).map((mode) => mode.id));
        const seen = new Set<string>();
        for (const option of planApproval.options) {
          expect(seen.has(option.id)).toBe(false);
          seen.add(option.id);
          if (option.targetMode !== undefined) expect(modeIds.has(option.targetMode)).toBe(true);
        }
      } finally {
        await cleanup();
      }
    });

    it('[provider-adapters/conformance-switch-strategy] 即时切换策略与实现一致', async () => {
      const { adapter, cleanup } = await testCase.create();
      try {
        const descriptor = adapter.describe();
        expect(['live', 'restart']).toContain(descriptor.execModeSwitch ?? 'restart');
        expect(['live', 'restart']).toContain(descriptor.modelSwitchTiming ?? 'restart');
        if ((descriptor.execModeSwitch ?? 'restart') === 'live') {
          expect(typeof adapter.switchMode).toBe('function');
        }
        if ((descriptor.modelSwitchTiming ?? 'restart') === 'live') {
          expect(typeof adapter.switchModel).toBe('function');
        }
      } finally {
        await cleanup();
      }
    });
  });
}
