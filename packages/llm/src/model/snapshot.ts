import { computeAvailability } from './availability.js';
import {
  effectiveUpstreamModelId,
  findModel,
  nearestLowerEffort,
} from './catalog.js';
import type {
  AgentModelProfile,
  CatalogProvider,
  DesiredModel,
  EffortLevel,
  ModelAvailability,
  ModelRef,
  SnapshotResolution,
  TurnSnapshot,
} from './types.js';

export interface TurnOverride {
  modelRef?: ModelRef;
  effort?: EffortLevel;
}

export interface ResolveSnapshotInput {
  turnId: string;
  desired: DesiredModel;
  override?: TurnOverride;
  catalog: readonly CatalogProvider[];
  agent: AgentModelProfile;
  hasCredential: (keyRef: string) => boolean;
}

export class ModelUnavailableError extends Error {
  constructor(readonly availability: ModelAvailability) {
    super(`model unavailable: ${availability.reasons.join(',')}`);
    this.name = 'ModelUnavailableError';
  }
}

export function resolveTurnSnapshot(input: ResolveSnapshotInput): SnapshotResolution {
  const modelRef = input.override?.modelRef ?? input.desired.modelRef;
  const found = findModel(input.catalog, modelRef);
  if (found === null) {
    throw new ModelUnavailableError({
      state: 'unavailable',
      reasons: ['model_retired'],
      route: 'native',
      credentialSource: 'none',
      effectiveEffortLevels: [],
      warnings: [],
    });
  }
  const availability = computeAvailability({
    agent: input.agent,
    provider: found.provider,
    model: found.model,
    hasCredential: input.hasCredential,
  });
  if (availability.state === 'unavailable') {
    throw new ModelUnavailableError(availability);
  }
  const requestedEffort = input.override?.effort ?? input.desired.effort;
  const effort = nearestLowerEffort(requestedEffort, availability.effectiveEffortLevels);
  const adjustedEffort = effort !== requestedEffort;
  const snapshot: TurnSnapshot = {
    turnId: input.turnId,
    modelRef,
    effort,
    route: availability.route,
    ...(availability.route === 'gateway' && availability.endpointProtocol !== undefined
      ? { resolvedProtocol: availability.endpointProtocol }
      : {}),
    ...(availability.route === 'gateway' && availability.endpointProtocol !== undefined
      ? {
          resolvedUpstreamModelId: effectiveUpstreamModelId(
            found.model,
            availability.endpointProtocol,
          ),
        }
      : {}),
  };
  return { snapshot, availability, adjustedEffort };
}
