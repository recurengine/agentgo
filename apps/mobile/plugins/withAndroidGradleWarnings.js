/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
const {
  withAppBuildGradle,
  withProjectBuildGradle,
  withSettingsGradle,
} = require('@expo/config-plugins');

// Gradle 9 弃用 Groovy 空格赋值语法（Gradle 10 移除），Expo prebuild 模板里仍在使用。
const SPACE_ASSIGNMENT_KEYS = [
  'ndkVersion',
  'namespace',
  'signingConfig',
  'shrinkResources',
  'crunchPngs',
  'useLegacyPackaging',
  'ignoreAssetsPattern',
];

const FOOJAY_PLUGIN_ID = 'org.gradle.toolchains.foojay-resolver-convention';
const FOOJAY_PLUGIN_VERSION = '1.0.0';

function normalizeSpaceAssignments(contents, keys) {
  const keySet = new Set(keys);
  return contents
    .split('\n')
    .map((line) => {
      const match = line.match(/^(\s*)([A-Za-z_][A-Za-z0-9_]*)[ \t]+(\S.*)$/);
      if (!match) return line;
      const [, indent, key, rest] = match;
      if (!keySet.has(key) || rest.startsWith('=')) return line;
      return `${indent}${key} = ${rest}`;
    })
    .join('\n');
}

function normalizeRepositoryUrls(contents) {
  return contents.replace(
    /^(\s*)maven \{ url '([^']+)' \}$/gm,
    (_line, indent, url) => `${indent}maven { url = uri('${url}') }`,
  );
}

function withToolchainRepositories(contents) {
  if (contents.includes(FOOJAY_PLUGIN_ID)) return contents;
  return contents.replace(
    /(^|\n)plugins\s*\{/,
    (block) => `${block}\n  id("${FOOJAY_PLUGIN_ID}") version "${FOOJAY_PLUGIN_VERSION}"`,
  );
}

module.exports = function withAndroidGradleWarnings(config) {
  config = withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language === 'groovy') {
      cfg.modResults.contents = normalizeSpaceAssignments(
        cfg.modResults.contents,
        SPACE_ASSIGNMENT_KEYS,
      );
    }
    return cfg;
  });

  config = withProjectBuildGradle(config, (cfg) => {
    if (cfg.modResults.language === 'groovy') {
      cfg.modResults.contents = normalizeRepositoryUrls(cfg.modResults.contents);
    }
    return cfg;
  });

  config = withSettingsGradle(config, (cfg) => {
    cfg.modResults.contents = withToolchainRepositories(cfg.modResults.contents);
    return cfg;
  });

  return config;
};
