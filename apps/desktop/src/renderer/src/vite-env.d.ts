/// <reference types="vite/client" />

declare const __AGENTGO_BUILD_INFO__: import('./lib/build-info.js').BuildInfo | null;
declare const __AGENTGO_DEFAULT_SERVER_URL__: string | undefined;

interface ImportMetaEnv {
  readonly VITE_AGENTGO_SERVER_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
