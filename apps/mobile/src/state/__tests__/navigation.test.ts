import type { NavigationState } from '../navigation';
import { selectComputerState, selectSessionState } from '../navigation';

describe('[mobile-remote-access/multi-computer] 电脑切换隔离', () => {
  it('切换电脑清除当前会话但保留电脑选择', () => {
    let state: NavigationState = {};
    state = selectComputerState(state, 'c1');
    state = selectSessionState(state, 's1');
    expect(state.activeComputerId).toBe('c1');
    expect(state.activeSessionId).toBe('s1');

    state = selectComputerState(state, 'c2');
    expect(state.activeComputerId).toBe('c2');
    expect(state.activeSessionId).toBeUndefined();
  });
});
