/* eslint-disable @typescript-eslint/no-require-imports */
const { withAppBuildGradle } = require('@expo/config-plugins');

// 正式发布签名通过环境变量注入，公共仓库不保存任何 keystore/密码：
//   AGENTGO_ANDROID_KEYSTORE_FILE（绝对路径）
//   AGENTGO_ANDROID_KEYSTORE_PASSWORD
//   AGENTGO_ANDROID_KEY_ALIAS
//   AGENTGO_ANDROID_KEY_PASSWORD
// 四个变量齐全时 release 构建使用 release 签名；否则保持 Expo 模板的 debug 回退
// （仅用于本地构建/内部分发）。
const RELEASE_SIGNING_CONDITION = [
  "System.getenv('AGENTGO_ANDROID_KEYSTORE_FILE')",
  "System.getenv('AGENTGO_ANDROID_KEYSTORE_PASSWORD')",
  "System.getenv('AGENTGO_ANDROID_KEY_ALIAS')",
  "System.getenv('AGENTGO_ANDROID_KEY_PASSWORD')",
].join(' && ');

const MARKER = '// agentgo:release-signing';

const RELEASE_SIGNING_CONFIG = `        ${MARKER}
        if (${RELEASE_SIGNING_CONDITION}) {
            release {
                storeFile file(System.getenv('AGENTGO_ANDROID_KEYSTORE_FILE'))
                storePassword System.getenv('AGENTGO_ANDROID_KEYSTORE_PASSWORD')
                keyAlias System.getenv('AGENTGO_ANDROID_KEY_ALIAS')
                keyPassword System.getenv('AGENTGO_ANDROID_KEY_PASSWORD')
            }
        }
`;

const RELEASE_SIGNING_ASSIGNMENT = `(${RELEASE_SIGNING_CONDITION}) ? signingConfigs.release : signingConfigs.debug`;

function findMatchingBrace(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function applyReleaseSigning(contents) {
  if (contents.includes(MARKER)) return contents;

  // buildTypes.release 的 signingConfig 改为按环境变量选择 release/debug。
  const buildTypesIndex = contents.indexOf('buildTypes');
  if (buildTypesIndex === -1) return contents;
  const releaseSigningPattern = /(release\s*\{[^}]*?signingConfig\s*)(?:=\s*)?signingConfigs\.debug/;
  const tail = contents
    .slice(buildTypesIndex)
    .replace(releaseSigningPattern, `$1= ${RELEASE_SIGNING_ASSIGNMENT}`);
  if (tail === contents.slice(buildTypesIndex)) return contents;
  const withAssignment = contents.slice(0, buildTypesIndex) + tail;

  // 在 signingConfigs 块末尾追加 release 签名配置（仅当环境变量齐全时定义）。
  const signingConfigsMatch = /signingConfigs\s*\{/.exec(withAssignment);
  if (!signingConfigsMatch) return withAssignment;
  const openIndex = signingConfigsMatch.index + signingConfigsMatch[0].lastIndexOf('{');
  const closeIndex = findMatchingBrace(withAssignment, openIndex);
  if (closeIndex === -1) return withAssignment;
  const before = withAssignment.slice(0, closeIndex);
  const lineStart = before.lastIndexOf('\n') + 1;
  const closingIndent = before.slice(lineStart);
  const head = before.slice(0, lineStart);
  return `${head}${RELEASE_SIGNING_CONFIG}${closingIndent}${withAssignment.slice(closeIndex)}`;
}

module.exports = function withAndroidReleaseSigning(config) {
  config = withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language === 'groovy') {
      cfg.modResults.contents = applyReleaseSigning(cfg.modResults.contents);
    }
    return cfg;
  });
  return config;
};

module.exports.applyReleaseSigning = applyReleaseSigning;
