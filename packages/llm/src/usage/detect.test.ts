import { describe, expect, it } from 'vitest';
import { detectUsageAdapter } from './detect.js';

describe('[provider-usage/unsupported] 适配器识别', () => {
  it('按域名与路径识别已支持的供应商', () => {
    const cases: Array<[string, string | null]> = [
      ['https://api.deepseek.com', 'deepseek-balance'],
      ['https://api.stepfun.ai/v1', 'stepfun-balance'],
      ['https://api.siliconflow.cn/v1', 'siliconflow-cn-balance'],
      ['https://api.siliconflow.com/v1', 'siliconflow-global-balance'],
      ['https://openrouter.ai/api/v1', 'openrouter-balance'],
      ['https://api.novita.ai/v3', 'novita-balance'],
      ['https://api.xiaomimimo.com/v1', 'mimo-balance'],
      ['https://token-plan-cn.xiaomimimo.com/v1', 'mimo-token-plan'],
      ['https://open.bigmodel.cn/api/paas/v4', 'zhipu-plan'],
      ['https://api.z.ai/api/paas/v4', 'zhipu-plan'],
      ['https://api.kimi.com/coding/v1', 'kimi-coding'],
      ['https://api.kimi.ai/coding/v1', 'kimi-coding'],
      ['https://api.moonshot.cn/v1', 'moonshot-cn-balance'],
      ['https://api.moonshot.ai/v1', 'moonshot-global-balance'],
      ['https://api.minimax.cn/v1', 'minimax-cn-plan'],
      ['https://api.minimaxi.com/v1', 'minimax-cn-plan'],
      ['https://api.minimax.io/v1', 'minimax-global-plan'],
      ['https://zenmux.ai/api/v1', 'zenmux-plan'],
      ['https://opencode.ai/inference/go/openai/v1', 'opencode-go'],
      ['https://api.commandcode.ai/provider/v1', 'command-code-plan'],
      ['https://ollama.com/v1', 'ollama-cloud'],
      ['https://ark.cn-beijing.volces.com/api/coding', 'volcengine-plan'],
      ['https://ark.cn-beijing.volces.com/api/plan/v3', 'volcengine-plan'],
    ];
    for (const [baseUrl, expected] of cases) {
      expect(detectUsageAdapter({ baseUrl })?.adapterId ?? null, baseUrl).toBe(expected);
    }
  });

  it('不识别第三方中转、旧 OpenCode 地址与普通推理路径', () => {
    expect(detectUsageAdapter({ baseUrl: 'https://relay.example.com/v1' })).toBeNull();
    expect(detectUsageAdapter({ baseUrl: 'https://opencode.ai/zen/go/v1' })).toBeNull();
    expect(
      detectUsageAdapter({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }),
    ).toBeNull();
    expect(detectUsageAdapter({ baseUrl: 'https://not-ollama.com/v1' })).toBeNull();
  });
});
