export type SessionStatus = 'completed' | 'running' | 'pending' | 'ended';

export type TurnStatus = 'running' | 'completed' | 'failed' | 'canceled';

export interface SessionState {
  id: string;
  agentId: string;
  status: SessionStatus;
  activeTurnId: string | null;
}

export interface TurnState {
  id: string;
  sessionId: string;
  clientTurnId: string;
  status: TurnStatus;
}

export type SessionAction =
  | { type: 'startTurn'; turnId: string; clientTurnId: string }
  | { type: 'permissionRequested' }
  | { type: 'permissionResolved' }
  | { type: 'turnCompleted' }
  | { type: 'turnFailed' }
  | { type: 'turnCanceled' }
  | { type: 'interrupt' }
  | { type: 'switchAgent'; agentId: string }
  | { type: 'end' };

export type TransitionError =
  | 'session_ended'
  | 'session_not_completed'
  | 'turn_in_progress'
  | 'no_active_turn'
  | 'permission_not_expected';

export type TransitionResult =
  | { ok: true; state: SessionState }
  | { ok: false; reason: TransitionError; state: SessionState };

export interface StartTurnResolution {
  ok: boolean;
  existingTurnId?: string;
  reason?: 'turn_in_progress' | 'session_ended';
}
