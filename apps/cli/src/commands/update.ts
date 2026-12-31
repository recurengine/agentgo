import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '@agentgo/config/atomic';
import { installInfoPath } from '@agentgo/config/paths';
import {
  readInstallInfo,
  validateDesktopMarker,
  writeInstallInfo,
} from '@agentgo/config/install';
import { compareVersions, isNewerVersion, parseSemver } from '@agentgo/config/version';
import { downloadArtifact, loadManifest, verifyArtifact, verifyManifestSignature } from '../update/source.js';
import { CLI_VERSION } from '../version.js';
import { CliCommandError } from './install.js';

export interface UpdateCommandOptions {
  home: string;
  artifact?: string | undefined;
  manifest?: string | undefined;
  version?: string | undefined;
  target?: string | undefined;
  standalone: boolean;
}

export interface UpdateResult {
  status: 'updated' | 'up-to-date';
  from: string;
  to: string;
  target: string;
  signatureVerified?: boolean;
}

export async function updateCommand(options: UpdateCommandOptions): Promise<UpdateResult> {
  const target = options.target ?? process.argv[1];
  if (target === undefined || target.length === 0) {
    throw new CliCommandError('no_target', 'unable to determine CLI target path');
  }
  const hasArtifact = options.artifact !== undefined && options.artifact.length > 0;
  const hasManifest = options.manifest !== undefined && options.manifest.length > 0;
  if (hasArtifact === hasManifest) {
    throw new CliCommandError(
      'missing_source',
      'update requires exactly one of --artifact <path> or --manifest <url>',
    );
  }
  let treeVersion = options.version?.trim() ?? '';
  if (!hasManifest && parseSemver(treeVersion) === null) {
    throw new CliCommandError('invalid_version', 'update requires a valid --version');
  }
  const markerFile = installInfoPath(options.home);
  const info = await readInstallInfo(markerFile);
  if (info?.owner === 'desktop' && !options.standalone) {
    const marker = await validateDesktopMarker(info);
    if (marker.valid) {
      throw new CliCommandError(
        'desktop_managed',
        'agentgo is managed by the desktop app; use the desktop updater or doctor --fix',
      );
    }
    throw new CliCommandError(
      'desktop_marker_invalid',
      `desktop marker is invalid (${marker.reason ?? 'unknown'}); run doctor --fix to switch to standalone`,
    );
  }
  let artifact: Uint8Array;
  if (hasManifest) {
    try {
      const loaded = await loadManifest(options.manifest ?? '');
      const publicKey = process.env.AGENTGO_UPDATE_PUBLIC_KEY;
      const signatureVerified = publicKey !== undefined && publicKey.length > 0;
      if (signatureVerified) verifyManifestSignature(loaded, publicKey);
      treeVersion = loaded.manifest.version;
      if (compareVersions(treeVersion, CLI_VERSION) === null) {
        throw new Error('unable to compare manifest version');
      }
      if (!isNewerVersion(treeVersion, CLI_VERSION)) {
        return { status: 'up-to-date', from: CLI_VERSION, to: treeVersion, target, signatureVerified };
      }
      artifact = await downloadArtifact(loaded.artifactUrl);
      verifyArtifact(artifact, loaded.manifest.sha256);
      return updatedResult(artifact, treeVersion, target, info, markerFile, signatureVerified);
    } catch (error) {
      throw new CliCommandError(
        'online_update_failed',
        error instanceof Error ? error.message : String(error),
      );
    }
  } else {
    if (compareVersions(treeVersion, CLI_VERSION) === null) {
      throw new CliCommandError('invalid_version', 'unable to compare CLI versions');
    }
    if (!isNewerVersion(treeVersion, CLI_VERSION)) {
      return { status: 'up-to-date', from: CLI_VERSION, to: treeVersion, target };
    }
    try {
      artifact = new Uint8Array(await readFile(options.artifact ?? ''));
    } catch (error) {
      throw new CliCommandError(
        'artifact_missing',
        `unable to read update artifact: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return updatedResult(artifact, treeVersion, target, info, markerFile, undefined);
}

async function updatedResult(
  artifact: Uint8Array,
  treeVersion: string,
  target: string,
  info: Awaited<ReturnType<typeof readInstallInfo>>,
  markerFile: string,
  signatureVerified: boolean | undefined,
): Promise<UpdateResult> {
  await writeFileAtomic(target, artifact, { mode: 0o755 });
  if (info !== null) {
    await writeInstallInfo(markerFile, {
      ...info,
      cli: { path: target, version: treeVersion },
    });
  }
  return {
    status: 'updated',
    from: CLI_VERSION,
    to: treeVersion,
    target,
    ...(signatureVerified === undefined ? {} : { signatureVerified }),
  };
}
