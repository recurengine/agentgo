import { useRef, type Dispatch, type SetStateAction } from 'react';
import type { DaemonClient } from '@agentgo/client/daemon';
import type { Messages } from '@agentgo/i18n';
import { localizedErrorInfo } from '../lib/errors.js';
import { AvailabilityState, EffortLevel, type AgentInfo } from '@agentgo/proto/daemon';
import type { Session } from '@agentgo/client/daemon';
import { defaultAgentMode, supportedAgentMode } from '@agentgo/core/agent-mode';
import { upsertSession } from '../lib/session-list.js';
import {
  groupVisibleModelsByProvider,
  pickFallbackModel,
  sameModelRef,
  type ModelRefValue,
} from '../lib/model-picker.js';

export interface UseComposerSwitchesOptions {
  client: DaemonClient | null;
  selected: string | null;
  agents: AgentInfo[];
  model: ModelRefValue | null;
  effort: EffortLevel;
  mode: string;
  t: Messages;
  setAgentId: Dispatch<SetStateAction<string>>;
  setMode: Dispatch<SetStateAction<string>>;
  setModel: Dispatch<SetStateAction<ModelRefValue | null>>;
  setModelProviderId: Dispatch<SetStateAction<string>>;
  setEffort: Dispatch<SetStateAction<EffortLevel>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  reportError: (error: unknown) => void;
}

/** Agent and mode switching; both are only surfaced through the composer. */
export function useComposerSwitches({
  client,
  selected,
  agents,
  model,
  effort,
  mode,
  t,
  setAgentId,
  setMode,
  setModel,
  setModelProviderId,
  setEffort,
  setSessions,
  reportError,
}: UseComposerSwitchesOptions): {
  switchAgent(value: string): Promise<void>;
  switchMode(value: string): Promise<void>;
} {
  const modeSwitchSeq = useRef(0);

  const switchAgent = async (value: string): Promise<void> => {
    const targetModes = (agents.find((agent) => agent.id === value)?.modes ?? []).map((id) => ({
      id,
    }));
    if (selected === null) {
      setAgentId(value);
      setMode(defaultAgentMode(targetModes));
      return;
    }
    if (client === null) return;
    try {
      // Resolve the target catalog first so the fallback model can travel in
      // the same request. The local agent switch waits for the atomic response,
      // which keeps the catalog auto-fallback from racing this write.
      const catalog = await client.listModels({ agentId: value });
      const groups = groupVisibleModelsByProvider(catalog.models);
      const currentSelectable =
        model !== null &&
        groups.some(
          (group) =>
            group.providerId === model.providerId &&
            group.models.some(
              (item) =>
                sameModelRef(item.model, model) &&
                item.state !== AvailabilityState.UNAVAILABLE,
            ),
        );
      const fallback = currentSelectable
        ? null
        : pickFallbackModel(groups, model?.providerId ?? '');
      if (!currentSelectable && fallback === null) {
        reportError(localizedErrorInfo(t.desktop.errors.noAvailableModel));
        return;
      }
      const response = await client.setSessionAgent({
        sessionId: selected,
        agentId: value,
        ...(fallback === null ? {} : { model: fallback.ref, effort }),
      });
      const session = response.session;
      if (session === undefined) return;
      setSessions((previousSessions) => upsertSession(previousSessions, session));
      setAgentId(session.agentId);
      if (session.desiredModel !== undefined) {
        setModel({
          providerId: session.desiredModel.providerId,
          modelId: session.desiredModel.modelId,
        });
        setModelProviderId(session.desiredModel.providerId);
      }
      if (session.desiredEffort !== EffortLevel.UNSPECIFIED) {
        setEffort(session.desiredEffort);
      }
      setMode(supportedAgentMode(session.desiredMode, targetModes));
    } catch (error) {
      // The session agent and model stay untouched on rejection.
      reportError(error instanceof Error ? error : 'switch agent failed');
    }
  };

  const switchMode = async (value: string): Promise<void> => {
    const request = ++modeSwitchSeq.current;
    const previous = mode;
    setMode(value);
    if (client === null || selected === null) return;
    try {
      await client.setSessionMode({ sessionId: selected, mode: value });
      if (request !== modeSwitchSeq.current) return;
    } catch (error) {
      if (request !== modeSwitchSeq.current) return;
      setMode(previous);
      reportError(error instanceof Error ? error : 'switch mode failed');
    }
  };

  return { switchAgent, switchMode };
}
