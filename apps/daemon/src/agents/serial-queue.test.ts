import { describe, expect, it } from 'vitest';
import { SerialQueue } from './serial-queue.js';

describe('SerialQueue', () => {
  it('按调用顺序串行执行，任意时刻最多一个任务', async () => {
    const queue = new SerialQueue();
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;
    const task = (name: string, delay: number) => async (): Promise<string> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      events.push(`start:${name}`);
      await new Promise((resolve) => setTimeout(resolve, delay));
      events.push(`end:${name}`);
      active -= 1;
      return name;
    };

    const results = await Promise.all([
      queue.run(task('a', 20)),
      queue.run(task('b', 1)),
      queue.run(task('c', 1)),
    ]);

    expect(results).toEqual(['a', 'b', 'c']);
    expect(maxActive).toBe(1);
    expect(events).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
  });

  it('任务失败不阻塞后续任务', async () => {
    const queue = new SerialQueue();
    const failed = queue.run(async () => {
      throw new Error('boom');
    });
    const next = queue.run(async () => 'ok');

    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });
});
