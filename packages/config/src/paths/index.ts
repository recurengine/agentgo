import { homedir } from 'node:os';
import { join } from 'node:path';

export function resolveAgentgoHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.AGENTGO_HOME;
  if (configured !== undefined && configured.length > 0) return configured;
  return join(homedir(), '.agentgo');
}

export function daemonRoot(home: string): string {
  return join(home, 'daemon');
}

export function daemonVersionsDir(home: string): string {
  return join(daemonRoot(home), 'versions');
}

export function daemonVersionDir(home: string, version: string): string {
  return join(daemonVersionsDir(home), version);
}

export function daemonCurrentLink(home: string): string {
  return join(daemonRoot(home), 'current');
}

export function installInfoPath(home: string): string {
  return join(home, 'install.json');
}

export function endpointPath(home: string): string {
  return join(home, 'endpoint.json');
}

export function daemonLockPath(home: string): string {
  return join(home, 'daemon.lock');
}

export function stateDbPath(home: string): string {
  return join(home, 'daemon', 'state.db');
}
