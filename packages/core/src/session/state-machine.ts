import type {
  SessionAction,
  SessionState,
  StartTurnResolution,
  TransitionResult,
} from './types.js';

export function createSessionState(id: string, agentId: string): SessionState {
  return { id, agentId, status: 'completed', activeTurnId: null };
}

export function canStartTurn(state: SessionState): boolean {
  return state.status === 'completed' && state.activeTurnId === null;
}

export function canSwitchAgent(state: SessionState): boolean {
  return state.status === 'completed' && state.activeTurnId === null;
}

export function resolveStartTurn(
  state: SessionState,
  clientTurnId: string,
  existingTurnId: string | undefined,
): StartTurnResolution {
  if (state.status === 'ended') {
    return { ok: false, reason: 'session_ended' };
  }
  if (existingTurnId !== undefined) {
    return { ok: true, existingTurnId };
  }
  if (!canStartTurn(state)) {
    return { ok: false, reason: 'turn_in_progress' };
  }
  if (clientTurnId.length === 0) {
    return { ok: false, reason: 'turn_in_progress' };
  }
  return { ok: true };
}

export function transition(state: SessionState, action: SessionAction): TransitionResult {
  switch (action.type) {
    case 'startTurn': {
      if (state.status === 'ended') {
        return { ok: false, reason: 'session_ended', state };
      }
      if (!canStartTurn(state)) {
        return { ok: false, reason: 'turn_in_progress', state };
      }
      return {
        ok: true,
        state: { ...state, status: 'running', activeTurnId: action.turnId },
      };
    }
    case 'permissionRequested': {
      if (state.status !== 'running') {
        return { ok: false, reason: 'permission_not_expected', state };
      }
      return { ok: true, state: { ...state, status: 'pending' } };
    }
    case 'permissionResolved': {
      if (state.status !== 'pending') {
        return { ok: false, reason: 'permission_not_expected', state };
      }
      return { ok: true, state: { ...state, status: 'running' } };
    }
    case 'turnCompleted':
    case 'turnFailed':
    case 'turnCanceled':
    case 'interrupt': {
      if (state.status === 'ended') {
        return { ok: false, reason: 'session_ended', state };
      }
      if (state.status !== 'running' && state.status !== 'pending') {
        return { ok: false, reason: 'no_active_turn', state };
      }
      return { ok: true, state: { ...state, status: 'completed', activeTurnId: null } };
    }
    case 'switchAgent': {
      if (state.status === 'ended') {
        return { ok: false, reason: 'session_ended', state };
      }
      if (!canSwitchAgent(state)) {
        return { ok: false, reason: 'turn_in_progress', state };
      }
      if (action.agentId === state.agentId) {
        return { ok: true, state };
      }
      return { ok: true, state: { ...state, agentId: action.agentId } };
    }
    case 'end': {
      if (state.status === 'ended') {
        return { ok: false, reason: 'session_ended', state };
      }
      if (state.status !== 'completed') {
        return { ok: false, reason: 'session_not_completed', state };
      }
      return { ok: true, state: { ...state, status: 'ended', activeTurnId: null } };
    }
    /* c8 ignore next 3 */
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}
