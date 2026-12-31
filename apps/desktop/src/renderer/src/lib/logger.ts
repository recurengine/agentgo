import log from 'electron-log/renderer';

export const rendererLog = log.scope('renderer');

let installed = false;

/** Forward renderer crashes and rejected promises into the main log file. */
export function installRendererErrorLogging(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('error', (event) => {
    rendererLog.error('uncaught_error', {
      message: event.message,
      source: event.filename,
      line: event.lineno,
      column: event.colno,
      error: event.error,
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    rendererLog.error('unhandled_rejection', { reason: event.reason });
  });
}
