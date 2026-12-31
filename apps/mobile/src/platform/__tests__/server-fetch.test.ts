import { createTimeoutFetch } from '../server';

function abortableHangingBody(
  signal: AbortSignal | null | undefined,
  initial?: Uint8Array,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (initial !== undefined) controller.enqueue(initial);
      signal?.addEventListener('abort', () => {
        controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    },
  });
}

describe('[mobile-remote-access/relay-connect-timeout] 服务端请求超时', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('底层请求挂起时按超时中止', async () => {
    jest.useFakeTimers();
    const inner = jest.fn(
      (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const wrapped = createTimeoutFetch(inner as unknown as typeof fetch, 100);
    const pending = wrapped('http://example.test/refresh');
    jest.advanceTimersByTime(100);
    await expect(pending).rejects.toThrow('aborted');
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('正常响应不受影响，并透传原始 signal', async () => {
    const response = { ok: true } as Response;
    const inner = jest.fn(async () => response);
    const wrapped = createTimeoutFetch(inner as unknown as typeof fetch, 100);
    await expect(wrapped('http://example.test/')).resolves.toBe(response);
    const init = (inner.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('响应头到达后响应体挂起仍按原总期限中止', async () => {
    const inner = jest.fn(
      async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        new Response(abortableHangingBody(init?.signal, new Uint8Array([1, 2]))),
    );
    const wrapped = createTimeoutFetch(inner as unknown as typeof fetch, 30);
    const response = await wrapped('http://example.test/stream');
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    const pending = reader.read();
    await expect(pending).rejects.toThrow();
  });

  it('响应头到达后外部取消仍中止读取并清理资源', async () => {
    const external = new AbortController();
    const seen: { signal: AbortSignal | null } = { signal: null };
    const inner = jest.fn(
      async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        seen.signal = init?.signal ?? null;
        return new Response(abortableHangingBody(init?.signal));
      },
    );
    const wrapped = createTimeoutFetch(inner as unknown as typeof fetch, 1000);
    const response = await wrapped('http://example.test/stream', {
      signal: external.signal,
    });
    const reader = response.body!.getReader();
    const pending = reader.read();
    external.abort();
    await expect(pending).rejects.toThrow();
    expect(seen.signal?.aborted).toBe(true);
  });

  it('响应体正常读完或消费方取消时清理计时器与监听', async () => {
    const clearSpy = jest.spyOn(globalThis, 'clearTimeout');
    try {
      const external = new AbortController();
      const removeSpy = jest.spyOn(external.signal, 'removeEventListener');
      const normal = createTimeoutFetch(
        (async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array([1]));
                controller.close();
              },
            }),
          )) as unknown as typeof fetch,
        200,
      );
      const response = await normal('http://example.test/body', {
        signal: external.signal,
      });
      const reader = response.body!.getReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
      }
      expect(clearSpy).toHaveBeenCalled();
      expect(removeSpy).toHaveBeenCalled();

      const cancelSeen: { signal: AbortSignal | null } = { signal: null };
      const cancellable = createTimeoutFetch(
        (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          cancelSeen.signal = init?.signal ?? null;
          return new Response(abortableHangingBody(init?.signal));
        }) as unknown as typeof fetch,
        200,
      );
      const cancelResponse = await cancellable('http://example.test/cancel');
      const cancelReader = cancelResponse.body!.getReader();
      await cancelReader.cancel('stop');
      expect(cancelSeen.signal?.aborted).toBe(true);
    } finally {
      clearSpy.mockRestore();
    }
  });
});
