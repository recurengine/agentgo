/* global require, module, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const { withFinalizedMod, withXcodeProject } = require('@expo/config-plugins');

const mimeTypes = [
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif',
  'text/plain', 'text/markdown', 'text/x-markdown', 'text/csv', 'application/csv',
  'text/html', 'text/css', 'text/javascript', 'application/javascript', 'text/x-javascript',
  'application/json', 'text/json', 'text/xml', 'application/xml', 'image/svg+xml',
  'application/typescript', 'text/typescript', 'text/jsx', 'text/tsx', 'application/yaml',
  'application/x-yaml', 'text/yaml', 'text/x-yaml', 'text/x-log', 'text/mdx',
  'text/tab-separated-values', 'application/sql', 'text/x-sql', 'text/x-python',
  'text/x-python-script', 'text/x-vue', 'text/x-svelte',
  'text/comma-separated-values', 'text/tsv', 'application/xhtml+xml', 'application/x-javascript',
  'text/sql', 'text/vue', 'text/svelte', 'video/mp2t',
  'application/pdf', 'application/octet-stream',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

const documentTypes = [
  'public.jpeg', 'public.png', 'com.compuserve.gif', 'org.webmproject.webp', 'public.heic',
  'public.heif', 'public.plain-text', 'net.daringfireball.markdown', 'public.comma-separated-values-text',
  'com.adobe.pdf', 'org.openxmlformats.wordprocessingml.document',
  'org.openxmlformats.spreadsheetml.sheet', 'org.openxmlformats.presentationml.presentation',
  'public.html', 'public.css', 'com.netscape.javascript-source', 'public.json', 'public.xml',
  'public.svg-image', 'com.microsoft.typescript', 'public.yaml', 'com.apple.log',
  'public.tab-separated-values-text', 'org.iso.sql', 'public.python-script',
];

module.exports = function withFileIntake(config) {
  const intakeFilters = ['SEND', 'SEND_MULTIPLE', 'VIEW'].map((action) => ({
    action,
    category: ['DEFAULT'],
    data: mimeTypes.map((mimeType) =>
      action === 'VIEW' ? { mimeType, scheme: 'content' } : { mimeType },
    ),
  }));
  config.android.intentFilters = [...(config.android.intentFilters ?? []), ...intakeFilters];
  config.ios.infoPlist.CFBundleDocumentTypes = [{
    CFBundleTypeName: 'AgentGo',
    CFBundleTypeRole: 'Viewer',
    LSHandlerRank: 'Alternate',
    LSItemContentTypes: documentTypes,
  }];
  config.ios.infoPlist.LSSupportsOpeningDocumentsInPlace = false;

  // Register before expo-sharing. Expo's Xcode mods run in reverse registration order.
  config = withXcodeProject(config, (cfg) => {
    const appId = cfg.ios.bundleIdentifier;
    for (const { buildSettings } of Object.values(cfg.modResults.pbxXCBuildConfigurationSection())) {
      const id = buildSettings?.PRODUCT_BUNDLE_IDENTIFIER?.replaceAll('"', '');
      if (id === appId) {
        buildSettings.PROVISIONING_PROFILE_SPECIFIER = '"$(AGENTGO_APP_PROFILE)"';
      } else if (id === appId + '.ShareExtension') {
        buildSettings.PROVISIONING_PROFILE_SPECIFIER = '"$(AGENTGO_SHARE_PROFILE)"';
        buildSettings.APPLICATION_EXTENSION_API_ONLY = 'YES';
        buildSettings.MARKETING_VERSION = cfg.version;
        buildSettings.CURRENT_PROJECT_VERSION = cfg.ios.buildNumber ?? '1';
      }
    }
    return cfg;
  });

  // Use Expo's target, entitlements and embed phase. Replace its experimental
  // redirect with a local, atomic hand-off that never tries to open the parent.
  return withFinalizedMod(config, ['ios', (cfg) => {
    const target = path.join(cfg.modRequest.platformProjectRoot, 'expo-sharing-extension');
    const swift = path.join(target, 'ShareIntoViewController.swift');
    if (!fs.existsSync(swift)) throw new Error('Missing expo-sharing extension template');
    const sources = ['../modules/file-intake/ios/IncomingBatch.swift', 'ShareIntoViewController.swift'];
    fs.writeFileSync(swift, sources.map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n'));
    const plist = path.join(target, 'Info.plist');
    let xml = fs.readFileSync(plist, 'utf8').replace(
      /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*/,
      '$1AgentGo',
    );
    // A share extension has its own bundle. Its default language is otherwise
    // English even when the containing app advertises Chinese localizations.
    if (!xml.includes('<key>CFBundleLocalizations</key>')) {
      xml = xml.replace('<key>CFBundleDisplayName</key>', [
        '<key>CFBundleLocalizations</key>',
        '<array><string>en</string><string>zh-Hans</string></array>',
        '<key>CFBundleDisplayName</key>',
      ].join('\n    '));
    }
    fs.writeFileSync(plist, xml);
    return cfg;
  }]);
};
