/** Minimal navigation slice owned by the app state machine. */
export interface NavigationState {
  activeComputerId?: string;
  activeSessionId?: string;
}

export function selectComputerState<T extends NavigationState>(
  state: T,
  computerId: string,
): T {
  const next = { ...state, activeComputerId: computerId };
  delete next.activeSessionId;
  return next;
}

export function selectSessionState<T extends NavigationState>(state: T, sessionId: string): T {
  return { ...state, activeSessionId: sessionId };
}

export function clearSessionState<T extends NavigationState>(state: T): T {
  const next = { ...state };
  delete next.activeSessionId;
  return next;
}
