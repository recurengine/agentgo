export { AcpAgentAdapter } from './acp/adapter.js';
export type { AcpAgentAdapterOptions } from './acp/adapter.js';
export { ACP_AGENT_DEFINITIONS, acpDefinition } from './acp/defs.js';
export type { AcpAgentDefinition } from './acp/defs.js';
export { listAcpModels } from './acp/models.js';
export type { AcpModelProbeOptions } from './acp/models.js';
export type {
  AcpModelInfo,
  AcpSessionModels,
  AcpSessionResult,
} from './acp/protocol.js';
export {
  CLI_AGENT_DEFINITIONS,
  DEEPSEEK_GATEWAY_ROUTE_ID,
  DEEPSEEK_GATEWAY_TOKEN_ENV,
  DEEPSEEK_MODEL_ALIAS,
  deepseekProfilePath,
  renderDeepseekProfilePatch,
} from './definitions.js';
export type {
  CliAcpConfigHooks,
  CliAcpConfigInput,
  CliAcpConfigOptionHook,
  CliAgentDefinition,
  CliGatewayConfig,
  CliGatewayContext,
} from './definitions.js';
