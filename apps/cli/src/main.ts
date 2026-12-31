import { resolveAgentgoHome } from '@agentgo/config/paths';
import type { EndpointInfo } from '@agentgo/config/endpoint';
import {
  DaemonCommandError,
  ensureDaemon,
  startDaemon,
  statusDaemon,
  stopDaemon,
} from './commands/daemon.js';
import { CliCommandError, installCommand } from './commands/install.js';
import { updateCommand } from './commands/update.js';
import { doctorCommand } from './commands/doctor.js';
import { CLI_VERSION } from './version.js';

function publicEndpoint(endpoint: EndpointInfo): Omit<EndpointInfo, 'token'> {
  return {
    version: endpoint.version,
    pid: endpoint.pid,
    port: endpoint.port,
    startedAt: endpoint.startedAt,
  };
}

function publicResult(result: unknown): unknown {
  if (typeof result === 'object' && result !== null && 'endpoint' in result) {
    const record = result as { endpoint: EndpointInfo };
    return { ...record, endpoint: publicEndpoint(record.endpoint) };
  }
  return result;
}

function usage(): string {
  return [
    'usage: agentgo <group> <command> [options]',
    '',
    'groups:',
    '  daemon ensure|start|stop|status',
    '  install --owner desktop|standalone [--desktop-version v] [--desktop-app path] [--cli-path path] [--standalone]',
    '  update (--artifact path --version v | --manifest url) [--target path] [--standalone]',
    '  doctor [--fix] [--standalone]',
    '  version',
  ].join('\n');
}

function value(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function has(args: string[], name: string): boolean {
  return args.includes(name);
}

async function runDaemon(args: string[]): Promise<number> {
  const [command] = args;
  if (command === undefined) {
    console.error(usage());
    return 1;
  }
  const home = resolveAgentgoHome();
  try {
    switch (command) {
      case 'ensure': {
        const result = await ensureDaemon({ home });
        console.log(JSON.stringify(publicResult(result)));
        return 0;
      }
      case 'start': {
        const result = await startDaemon({ home });
        console.log(JSON.stringify(publicResult(result)));
        return 0;
      }
      case 'stop': {
        const result = await stopDaemon({ home });
        console.log(JSON.stringify(publicResult(result)));
        return 0;
      }
      case 'status': {
        const result = await statusDaemon({ home });
        console.log(JSON.stringify(publicResult(result)));
        return 0;
      }
      default: {
        console.error(usage());
        return 1;
      }
    }
  } catch (error) {
    if (error instanceof DaemonCommandError) {
      console.error(`${error.code}: ${error.message}`);
      return 1;
    }
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

async function run(argv: string[]): Promise<number> {
  const [group, ...rest] = argv;
  const home = resolveAgentgoHome();
  if (group === undefined) {
    console.error(usage());
    return 1;
  }
  if (group === 'daemon') return runDaemon(rest);
  if (group === 'version' || group === '--version' || group === '-v') {
    console.log(JSON.stringify({ version: CLI_VERSION }));
    return 0;
  }
  try {
    if (group === 'install') {
      const result = await installCommand({
        home,
        owner: value(rest, '--owner'),
        ...(value(rest, '--desktop-version') === undefined
          ? {}
          : { desktopVersion: value(rest, '--desktop-version') }),
        ...(value(rest, '--desktop-app') === undefined
          ? {}
          : { desktopApp: value(rest, '--desktop-app') }),
        ...(value(rest, '--cli-path') === undefined
          ? {}
          : { cliPath: value(rest, '--cli-path') }),
        ...(value(rest, '--version') === undefined
          ? {}
          : { cliVersion: value(rest, '--version') }),
        standalone: has(rest, '--standalone'),
      });
      console.log(JSON.stringify(result));
      return 0;
    }
    if (group === 'update') {
      const result = await updateCommand({
        home,
        ...(value(rest, '--artifact') === undefined
          ? {}
          : { artifact: value(rest, '--artifact') }),
        ...(value(rest, '--manifest') === undefined
          ? {}
          : { manifest: value(rest, '--manifest') }),
        ...(value(rest, '--version') === undefined
          ? {}
          : { version: value(rest, '--version') }),
        ...(value(rest, '--target') === undefined
          ? {}
          : { target: value(rest, '--target') }),
        standalone: has(rest, '--standalone'),
      });
      console.log(JSON.stringify(result));
      return 0;
    }
    if (group === 'doctor') {
      const result = await doctorCommand({
        home,
        fix: has(rest, '--fix'),
        standalone: has(rest, '--standalone'),
        ...(value(rest, '--cli-path') === undefined
          ? {}
          : { cliPath: value(rest, '--cli-path') }),
      });
      console.log(JSON.stringify(result));
      return result.fixed || result.problems.length === 0 ? 0 : 1;
    }
    console.error(usage());
    return 1;
  } catch (error) {
    if (error instanceof CliCommandError) {
      console.error(`${error.code}: ${error.message}`);
      return 1;
    }
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

void run(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
