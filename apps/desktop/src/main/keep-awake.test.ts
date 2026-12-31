import { describe, expect, it, vi } from 'vitest';
import { KeepAwakeController } from './keep-awake.js';

function fakePort() {
  let nextId = 100;
  const start = vi.fn(() => nextId++);
  const stop = vi.fn();
  return { start, stop, controller: new KeepAwakeController({ start, stop }) };
}

describe('[desktop-shell/keep-awake-ipc] 保持唤醒控制器', () => {
  it('仅在状态变化时启停系统断言并保持幂等', () => {
    const { start, stop, controller } = fakePort();
    expect(controller.setEnabled(true)).toBe(true);
    expect(controller.setEnabled(true)).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith('prevent-app-suspension');
    expect(controller.active).toBe(true);
    expect(controller.setEnabled(false)).toBe(false);
    expect(controller.setEnabled(false)).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith(100);
    expect(controller.active).toBe(false);
  });

  it('stop 可重复调用且不会释放未创建的断言', () => {
    const { stop, controller } = fakePort();
    controller.stop();
    controller.stop();
    expect(stop).not.toHaveBeenCalled();
    controller.setEnabled(true);
    controller.stop();
    controller.stop();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
