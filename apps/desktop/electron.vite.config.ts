import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

function buildInfoDefine(): string {
  const raw = process.env.AGENTGO_BUILD_INFO_JSON;
  if (raw === undefined || raw.trim() === '') return 'null';
  try {
    return JSON.stringify(JSON.parse(raw));
  } catch (error) {
    throw new Error(
      `AGENTGO_BUILD_INFO_JSON 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export default defineConfig({
  main: {
    define: {
      __AGENTGO_BUILD_INFO__: buildInfoDefine(),
    },
    // Workspace packages export TypeScript sources; bundling them keeps the
    // main process free of runtime resolution of .ts entry points.
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          '@agentgo/config',
          '@agentgo/i18n',
          '@agentgo/core',
          '@agentgo/client',
          '@agentgo/proto',
        ],
      }),
    ],
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    plugins: [react()],
    define: {
      __AGENTGO_BUILD_INFO__: buildInfoDefine(),
      __AGENTGO_DEFAULT_SERVER_URL__: JSON.stringify(
        process.env.AGENTGO_DESKTOP_SERVER_URL ?? '',
      ),
    },
  },
});
