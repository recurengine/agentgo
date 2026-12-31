import type { Logger } from './types.js';

interface ErrorUtilsLike {
  getGlobalHandler?: () => ((error: unknown, isFatal?: boolean) => void) | undefined;
  setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
}

interface ErrorUtilsWithMarker extends ErrorUtilsLike {
  __agentgoLoggingInstalled?: boolean;
}

/**
 * Records uncaught JS errors and forwards them to the previous RN handler so
 * LogBox / crash behavior is unchanged.
 */
export function installGlobalErrorHandler(logger: Logger): void {
  const utils = (globalThis as { ErrorUtils?: ErrorUtilsWithMarker }).ErrorUtils;
  if (utils?.setGlobalHandler === undefined || utils.__agentgoLoggingInstalled === true) {
    return;
  }
  utils.__agentgoLoggingInstalled = true;
  const previous = utils.getGlobalHandler?.();
  utils.setGlobalHandler((error, isFatal) => {
    logger.error('uncaught_error', {
      fatal: isFatal === true,
      error,
    });
    previous?.(error, isFatal);
  });
}
