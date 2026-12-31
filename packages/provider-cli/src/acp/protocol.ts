export interface AcpTextBlock {
  type: 'text';
  text: string;
}

export interface AcpImageBlock {
  type: 'image';
  mimeType: string;
  data?: string;
  uri?: string;
}

export type AcpContentBlock =
  | AcpTextBlock
  | AcpImageBlock
  | { type: string; [key: string]: unknown };

export type AcpCapabilityFlag = boolean | Record<string, unknown>;

export interface AcpAgentCapabilities {
  loadSession?: AcpCapabilityFlag;
  sessionCapabilities?: {
    resume?: AcpCapabilityFlag;
    close?: AcpCapabilityFlag;
    list?: AcpCapabilityFlag;
    fork?: AcpCapabilityFlag;
  };
  promptCapabilities?: {
    image?: AcpCapabilityFlag;
    audio?: AcpCapabilityFlag;
    embeddedContext?: AcpCapabilityFlag;
  };
}

export interface AcpInitializeResult {
  protocolVersion?: number;
  agentCapabilities?: AcpAgentCapabilities;
  agentInfo?: { name?: string; version?: string };
}

export interface AcpConfigOptionChoice {
  value: string;
  name?: string;
}

export interface AcpConfigOptionGroup {
  group?: string;
  name?: string;
  value?: string;
  options?: AcpConfigOptionChoice[];
}

export interface AcpConfigOption {
  id: string;
  category?: string;
  currentValue?: string;
  /** Flat choices or grouped choices, depending on the ACP agent. */
  options?: AcpConfigOptionGroup[];
}

/** Model entry advertised by an ACP `session/new`/`session/resume` result. */
export interface AcpModelInfo {
  modelId?: string;
  name?: string;
  title?: string;
  displayName?: string;
  description?: string;
  /** Some CLIs use `value` instead of `modelId` in their internal config. */
  value?: string;
}

export interface AcpSessionModels {
  availableModels?: AcpModelInfo[];
  currentModelId?: string;
}

export interface AcpSessionResult {
  sessionId: string;
  modes?: { availableModes?: Array<{ id: string; name?: string }> };
  configOptions?: AcpConfigOption[];
  /** Unstable upstream field; treat as optional and validate defensively. */
  models?: AcpSessionModels;
}

export interface AcpSessionUpdateNotification {
  sessionId: string;
  update: Record<string, unknown>;
}

/** Loose shape of an `available_commands_update` entry. */
export interface AcpAvailableCommand {
  name?: unknown;
  description?: unknown;
  input?: { hint?: unknown } | null;
  argumentHint?: unknown;
  inputHint?: unknown;
  aliases?: unknown;
}

export interface AcpPromptResult {
  stopReason?: string;
  /** Per-turn usage in unstable ACP revisions; parsed best-effort. */
  usage?: unknown;
}

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export interface AcpPermissionRequest {
  sessionId: string;
  toolCall?: Record<string, unknown>;
  options?: AcpPermissionOption[];
}

export type AcpPermissionResponse =
  | { outcome: { outcome: 'selected'; optionId: string } }
  | { outcome: { outcome: 'cancelled' } };

export interface AcpSessionPromptParams {
  sessionId: string;
  prompt: AcpContentBlock[];
}
