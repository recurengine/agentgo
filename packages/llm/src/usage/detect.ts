import { hostIs, hostnameOf, pathOf } from './helpers.js';
import type { DetectedUsageAdapter, UsageDetectInput } from './types.js';

/**
 * 按供应商端点识别余量适配器。识别只依赖 baseUrl 的 host/path；
 * presetId 仅用于无法从地址区分的场景（当前没有）。
 */
export function detectUsageAdapter(
  input: UsageDetectInput,
): DetectedUsageAdapter | null {
  const host = hostnameOf(input.baseUrl);
  const path = pathOf(input.baseUrl);

  if (hostIs(host, ['api.deepseek.com'])) {
    return { adapterId: 'deepseek-balance' };
  }
  if (hostIs(host, ['api.stepfun.ai', 'api.stepfun.com'])) {
    return { adapterId: 'stepfun-balance' };
  }
  if (hostIs(host, ['api.siliconflow.cn'])) {
    return { adapterId: 'siliconflow-cn-balance' };
  }
  if (hostIs(host, ['api.siliconflow.com'])) {
    return { adapterId: 'siliconflow-global-balance' };
  }
  if (hostIs(host, ['openrouter.ai'])) {
    return { adapterId: 'openrouter-balance' };
  }
  if (hostIs(host, ['api.novita.ai'])) {
    return { adapterId: 'novita-balance' };
  }
  if (hostIs(host, ['token-plan-cn.xiaomimimo.com'])) {
    return { adapterId: 'mimo-token-plan' };
  }
  if (hostIs(host, ['api.xiaomimimo.com'])) {
    return { adapterId: 'mimo-balance' };
  }
  if (hostIs(host, ['bigmodel.cn', 'api.z.ai'])) {
    return { adapterId: 'zhipu-plan' };
  }
  if (hostIs(host, ['api.kimi.com', 'api.kimi.ai']) && path.startsWith('/coding')) {
    return { adapterId: 'kimi-coding' };
  }
  if (hostIs(host, ['api.moonshot.cn'])) {
    return { adapterId: 'moonshot-cn-balance' };
  }
  if (hostIs(host, ['api.moonshot.ai'])) {
    return { adapterId: 'moonshot-global-balance' };
  }
  if (hostIs(host, ['api.minimax.cn', 'api.minimaxi.com'])) {
    return { adapterId: 'minimax-cn-plan' };
  }
  if (hostIs(host, ['api.minimax.io'])) {
    return { adapterId: 'minimax-global-plan' };
  }
  if (hostIs(host, ['zenmux.ai'])) {
    return { adapterId: 'zenmux-plan' };
  }
  if (hostIs(host, ['opencode.ai']) && path.includes('/inference/go')) {
    return { adapterId: 'opencode-go' };
  }
  if (
    hostIs(host, ['api.commandcode.ai']) &&
    (path === '/provider' || path.startsWith('/provider/'))
  ) {
    return { adapterId: 'command-code-plan' };
  }
  if (hostIs(host, ['ollama.com'])) {
    return { adapterId: 'ollama-cloud' };
  }
  if (
    hostIs(host, ['volces.com']) &&
    (path.startsWith('/api/plan') || path.startsWith('/api/coding'))
  ) {
    return { adapterId: 'volcengine-plan' };
  }
  return null;
}
