/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-packages-to-apps',
      comment: 'packages/* must never depend on apps/*',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'core-is-pure',
      comment: 'core must not depend on proto, node builtins, or provider schemas',
      severity: 'error',
      from: { path: '^packages/core/' },
      to: { path: '^(packages/proto|node:(fs|path|child_process|net|http))' },
    },
    {
      name: 'llm-domain-is-pure',
      comment: 'llm model and presets subpaths must not depend on Node builtins',
      severity: 'error',
      from: { path: '^packages/llm/src/(model|presets)/' },
      to: { path: '^node:(fs|path|child_process|net|http|https|tls|dns|crypto)' },
    },
    {
      name: 'llm-domain-does-not-import-gateway',
      comment: 'llm model and presets subpaths must stay browser-safe and not import the gateway',
      severity: 'error',
      from: { path: '^packages/llm/src/(model|presets)/' },
      to: { path: '^packages/llm/src/gateway/' },
    },
    {
      name: 'connect-web-only-in-client',
      comment: 'Only @agentgo/client may import @connectrpc/connect-web',
      severity: 'error',
      from: { pathNot: '^packages/client/' },
      to: { path: 'node_modules/@connectrpc/connect-web' },
    },
    {
      name: 'connect-node-only-in-daemon-rpc',
      comment: 'connect-node is a Node server adapter limited to daemon rpc (and conformance)',
      severity: 'error',
      from: { pathNot: '^(apps/daemon/src/rpc/|packages/client/conformance/)' },
      to: { path: 'node_modules/@connectrpc/connect-node' },
    },
    {
      name: 'mobile-platform-no-ui-or-features',
      comment: 'mobile platform (transport/storage) must not depend on UI or feature modules',
      severity: 'error',
      from: { path: '^apps/mobile/src/platform/' },
      to: { path: '^apps/mobile/src/(ui|features)/' },
    },
    {
      name: 'mobile-state-no-platform-ui-features',
      comment: 'mobile state helpers must stay independent of platform services, UI and features',
      severity: 'error',
      from: { path: '^apps/mobile/src/state/' },
      to: { path: '^apps/mobile/src/(platform|ui|features)/' },
    },
    {
      name: 'desktop-controllers-no-tsx',
      comment: 'desktop hooks/lib controllers must not depend on React component files',
      severity: 'error',
      from: { path: '^apps/desktop/src/renderer/src/(hooks|lib)/' },
      to: {
        path: '^apps/desktop/src/renderer/src/(chat|sessions|projects|providers|settings|stats|agents|imports|shell|toast)/.*\.tsx$',
      },
    },
    {
      name: 'no-circular',
      comment: 'No circular dependencies',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    exclude: {
      path: '(^|/)(node_modules|dist|coverage|test-results|gen)/',
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};
