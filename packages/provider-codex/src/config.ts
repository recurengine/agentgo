import { addLoopbackNoProxy, gatewayAgentDir, type GatewayTurnInfo } from '@agentgo/provider';

export interface CodexConfigInput {
  home: string;
  sessionId: string;
  route: 'native' | 'gateway';
  gateway?: GatewayTurnInfo;
  modelId: string;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface CodexConfigResult {
  env: NodeJS.ProcessEnv;
  configDir: string | null;
  configToml: string | null;
}

function gatewayConfig(modelId: string, gateway: GatewayTurnInfo): string {
  const baseUrl = `${gateway.url.replace(/\/$/, '')}/v1`;
  return [
    ...(modelId === 'default' ? [] : [`model = ${JSON.stringify(modelId)}`]),
    'model_provider = "agentgo"',
    '',
    '[model_providers.agentgo]',
    'name = "agentgo"',
    `base_url = ${JSON.stringify(baseUrl)}`,
    'wire_api = "responses"',
    'env_key = "AGENTGO_GATEWAY_TOKEN"',
    'requires_openai_auth = false',
    '',
  ].join('\n');
}

function scrubNativeEndpointOverrides(env: NodeJS.ProcessEnv): void {
  // Native route must reach the official OpenAI provider. Any base URL
  // override would redirect it to a relay.
  delete env.OPENAI_BASE_URL;
  delete env.OPENAI_API_BASE;
}

export function buildCodexConfig(input: CodexConfigInput): CodexConfigResult {
  const baseEnv = input.baseEnv ?? process.env;
  if (input.route === 'gateway' && input.gateway !== undefined) {
    const configDir = gatewayAgentDir(input.home, 'codex', input.sessionId);
    const env: NodeJS.ProcessEnv = {
      ...baseEnv,
      CODEX_HOME: configDir,
      AGENTGO_GATEWAY_TOKEN: input.gateway.token,
    };
    delete env.OPENAI_API_KEY;
    delete env.OPENAI_BASE_URL;
    delete env.OPENAI_API_BASE;
    addLoopbackNoProxy(env);
    return {
      env,
      configDir,
      configToml: gatewayConfig(input.modelId, input.gateway),
    };
  }
  const env = { ...baseEnv };
  scrubNativeEndpointOverrides(env);
  return { env, configDir: null, configToml: null };
}
