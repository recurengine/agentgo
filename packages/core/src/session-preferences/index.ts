import type { EffortLevel, ModelRef } from '@agentgo/llm/model';

/** 项目会话配置的单个字段。 */
export type SessionPreferenceField =
  | 'agent'
  | 'mode'
  | 'provider'
  | 'model'
  | 'effort'
  | 'syncWorktree';

/** 用户为项目保存的一组会话选择；未出现的字段表示跟随下一级默认。 */
export interface SessionPreferenceValues {
  agentId?: string;
  mode?: string;
  providerId?: string;
  model?: ModelRef;
  effort?: EffortLevel;
  syncWorktree?: boolean;
}

/** 发起新会话时最终使用的配置。 */
export interface SessionLaunchSettings {
  agentId?: string;
  mode?: string;
  model?: ModelRef;
  effort?: EffortLevel;
  syncWorktree?: boolean;
}

export interface ProjectSessionPreferences {
  defaults: SessionPreferenceValues;
  lastUsed: SessionPreferenceValues;
  /** 按当前可用性解析后，下一次新会话会采用的配置。 */
  resolved: SessionLaunchSettings;
}

export function samePreferenceModel(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.providerId === b.providerId &&
    a.modelId === b.modelId
  );
}
