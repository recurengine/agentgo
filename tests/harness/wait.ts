export interface WaitOptions {
  timeout?: number;
  interval?: number;
  description?: string;
}

export async function waitFor<T>(
  condition: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  options: WaitOptions = {},
): Promise<T> {
  const timeout = options.timeout ?? 10_000;
  const interval = options.interval ?? 20;
  const started = Date.now();
  let lastError: unknown;
  while (Date.now() - started < timeout) {
    try {
      const value = await condition();
      if (value !== null && value !== undefined && value !== false) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  const detail = lastError instanceof Error ? `: ${lastError.message}` : '';
  throw new Error(`waitFor timeout${detail}${options.description === undefined ? '' : ` (${options.description})`}`);
}
