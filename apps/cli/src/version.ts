declare const __AGENTGO_CLI_VERSION__: string | undefined;

export const CLI_VERSION =
  typeof __AGENTGO_CLI_VERSION__ === 'string' && __AGENTGO_CLI_VERSION__.length > 0
    ? __AGENTGO_CLI_VERSION__
    : '1.0.0';
