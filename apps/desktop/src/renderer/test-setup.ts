import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom does not implement scrollIntoView, which the settings navigation uses.
if (typeof Element !== 'undefined' && Element.prototype.scrollIntoView === undefined) {
  Element.prototype.scrollIntoView = () => undefined;
}

afterEach(() => {
  cleanup();
});

// jsdom cannot measure virtualized rows; tests keep rendering the full list.
globalThis.__AGENTGO_DISABLE_VIRTUALIZATION__ = true;
