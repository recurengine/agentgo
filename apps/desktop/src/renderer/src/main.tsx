import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { installRendererErrorLogging, rendererLog } from './lib/logger.js';
import { resolveDevServerUrlOverride } from './lib/settings.js';
import './styles.css';

installRendererErrorLogging();
rendererLog.info('renderer_ready');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App serverUrlOverride={resolveDevServerUrlOverride(import.meta.env)} />
  </StrictMode>,
);
