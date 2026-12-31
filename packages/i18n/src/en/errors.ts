import type { Messages } from '../zh-CN/index.js';

export const errors = {
  titles: {
    connection: 'Cannot connect to the server',
    desktop: 'Desktop offline',
    timeout: 'Connection timed out',
    auth: 'Sign-in expired',
    pairing: 'Computer pairing expired',
    permission: 'You do not have permission to do this',
    notFound: 'This item no longer exists',
    workspace: 'Project working directory is unavailable: {path}',
    server: 'The server could not complete the request',
    unknown: 'Something went wrong; try again',
  },
  hints: {
    connection:
      'Check your phone network or the server address. The relay works across networks; the app reconnects automatically.',
    desktop:
      'The desktop app has quit or lost its server connection. Start it and keep mobile access enabled; the app reconnects automatically.',
    timeout: 'The server is not responding; try again shortly.',
    auth: 'Sign in again and retry.',
    pairing: 'Generate a new sign-in credential on the desktop and scan it again.',
    permission: 'Check the permissions of the current account or computer.',
    workspace: 'The project folder may have been moved, deleted, or is not accessible. Restore it to its original location and try again.',
    server: 'Try again shortly.',
    unknown: 'If this keeps happening, expand the details and copy the diagnostics.',
  },
  validation: {
    invalidArgument: 'The request is invalid; check your input and retry',
    failedPrecondition: 'This action is not available in the current state',
    fallback: 'The request could not be completed',
    canceled: 'The operation was canceled',
    rawUnavailable: 'The request could not be completed; expand details for the original message',
  },
  detail: {
    server: 'Server: {value}',
    code: 'Error code: {value}',
    kind: 'Kind: {value}',
  },
  retry: 'Retry',
  retrying: 'Reconnecting…',
  reconnecting: 'Reconnecting automatically…',
  connecting: 'Connecting…',
  connectionLost: 'Temporarily unable to reach the server',
  details: 'Show details',
  hideDetails: 'Hide details',
  copyDiagnostics: 'Copy diagnostics',
  copied: 'Copied',
} satisfies Messages['errors'];
