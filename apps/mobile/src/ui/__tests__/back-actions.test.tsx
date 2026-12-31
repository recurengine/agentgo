import { render } from '@testing-library/react-native';
import {
  BACK_ACTION_PRIORITY,
  BackActionsProvider,
  createBackActions,
  useRegisterBackAction,
} from '../back-actions.js';

function RegisterHarness({
  handler,
  enabled,
  priority = BACK_ACTION_PRIORITY.preview,
}: {
  handler: () => void;
  enabled: boolean;
  priority?: number;
}) {
  useRegisterBackAction(handler, { enabled, priority });
  return null;
}

describe('[mobile-workspace/swipe-back-inner-layer] 返回动作注册表', () => {
  it('没有注册动作时 dispatch 返回 false', () => {
    const actions = createBackActions();
    expect(actions.dispatch()).toBe(false);
  });

  it('优先级最高者先执行；同级取最新注册', () => {
    const actions = createBackActions();
    const calls: string[] = [];
    actions.register(() => calls.push('shell'), BACK_ACTION_PRIORITY.shell);
    actions.register(() => calls.push('menu'), BACK_ACTION_PRIORITY.viewMenu);
    actions.register(() => calls.push('preview'), BACK_ACTION_PRIORITY.preview);

    expect(actions.dispatch()).toBe(true);
    expect(calls).toEqual(['preview']);

    const samePriority = createBackActions();
    const same: number[] = [];
    samePriority.register(() => same.push(1), BACK_ACTION_PRIORITY.shell);
    samePriority.register(() => same.push(2), BACK_ACTION_PRIORITY.shell);
    expect(samePriority.dispatch()).toBe(true);
    expect(same).toEqual([2]);
  });

  it('注销后回退到较低优先级，且重复注销无副作用', () => {
    const actions = createBackActions();
    const calls: string[] = [];
    actions.register(() => calls.push('shell'), BACK_ACTION_PRIORITY.shell);
    const unregister = actions.register(
      () => calls.push('preview'),
      BACK_ACTION_PRIORITY.preview,
    );

    unregister();
    unregister();
    expect(actions.dispatch()).toBe(true);
    expect(calls).toEqual(['shell']);
  });

  it('enabled 控制注册，handler 更新立即生效', async () => {
    const actions = createBackActions();
    const first = jest.fn();
    const second = jest.fn();
    const view = await render(
      <BackActionsProvider value={actions}>
        <RegisterHarness handler={first} enabled={false} />
      </BackActionsProvider>,
    );
    expect(actions.dispatch()).toBe(false);

    await view.rerender(
      <BackActionsProvider value={actions}>
        <RegisterHarness handler={first} enabled />
      </BackActionsProvider>,
    );
    expect(actions.dispatch()).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);

    await view.rerender(
      <BackActionsProvider value={actions}>
        <RegisterHarness handler={second} enabled />
      </BackActionsProvider>,
    );
    expect(actions.dispatch()).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);

    await view.rerender(
      <BackActionsProvider value={actions}>
        <RegisterHarness handler={second} enabled={false} />
      </BackActionsProvider>,
    );
    expect(actions.dispatch()).toBe(false);
  });

  it('没有 Provider 时注册为 no-op', async () => {
    const view = await render(
      <RegisterHarness handler={() => undefined} enabled />,
    );
    expect(view.toJSON()).toBeNull();
  });
});
