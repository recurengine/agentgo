import { CLI_AGENT_DEFINITIONS, type CliAgentDefinition } from '../definitions.js';

export interface AcpAgentDefinition extends CliAgentDefinition {
  /** Arguments that start the CLI in ACP mode. */
  acpArgs: string[];
}

const ACP_ARGS: Record<string, string[]> = {
  gemini: ['--experimental-acp'],
  qwen: ['--acp'],
  opencode: ['acp'],
  kimi: ['acp'],
  deepseek: ['--profile', 'acp'],
};

export const ACP_AGENT_DEFINITIONS: AcpAgentDefinition[] = CLI_AGENT_DEFINITIONS.map(
  (definition) => ({
    ...definition,
    acpArgs: ACP_ARGS[definition.id] ?? ['acp'],
  }),
);

export function acpDefinition(id: string): AcpAgentDefinition | undefined {
  return ACP_AGENT_DEFINITIONS.find((definition) => definition.id === id);
}
