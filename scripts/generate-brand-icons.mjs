import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outputPath = join(
  root,
  'packages',
  'core',
  'src',
  'presentation',
  'brand-icons',
  'glyphs.generated.ts',
);

// Official agent / provider marks. Colors are brand-derived but tuned so the
// glyph stays legible on both light and dark surfaces; `null` means "use the
// theme foreground color" (black/white logos).
const AGENT_BRAND_SPECS = {
  claude: { glyph: 'claudecode', color: '#D97757' },
  codex: { glyph: 'codex', color: '#7C5CFF' },
  gemini: { glyph: 'geminicli', color: '#3186FF' },
  opencode: { glyph: 'opencode', color: null },
  qwen: { glyph: 'qwen', color: '#615CED' },
  kimi: { glyph: 'kimi', color: '#1783FF' },
  deepseek: { glyph: 'deepseek', color: '#4D6BFE' },
};

const PROVIDER_BRAND_SPECS = {
  anthropic: { glyph: 'anthropic', color: '#D97757' },
  openai: { glyph: 'openai', color: null },
  google: { glyph: 'gemini', color: '#3186FF' },
  gemini: { glyph: 'gemini', color: '#3186FF' },
  xai: { glyph: 'xai', color: null },
  mistral: { glyph: 'mistral', color: '#FA500F' },
  deepseek: { glyph: 'deepseek', color: '#4D6BFE' },
  qwen: { glyph: 'qwen', color: '#615CED' },
  'qwen-coding-plan': { glyph: 'qwen', color: '#615CED' },
  'qwen-token-plan': { glyph: 'qwen', color: '#615CED' },
  kimi: { glyph: 'kimi', color: '#1783FF' },
  'kimi-coding': { glyph: 'kimi', color: '#1783FF' },
  glm: { glyph: 'zhipu', color: '#3859FF' },
  minimax: { glyph: 'minimax', color: '#E2167E' },
  'minimax-payg': { glyph: 'minimax', color: '#E2167E' },
  'baidu-qianfan': { glyph: 'baidu', color: '#4A6BFF' },
  'baidu-qianfan-coding-plan': { glyph: 'baidu', color: '#4A6BFF' },
  'baidu-qianfan-token-plan': { glyph: 'baidu', color: '#4A6BFF' },
  'tencent-tokenhub': { glyph: 'tencentcloud', color: '#006EFF' },
  'tencent-token-plan': { glyph: 'tencentcloud', color: '#006EFF' },
  'tencent-token-plan-intl': { glyph: 'tencentcloud', color: '#006EFF' },
  'tencent-token-plan-enterprise-lite': { glyph: 'tencentcloud', color: '#006EFF' },
  'tencent-token-plan-enterprise-lite-intl': { glyph: 'tencentcloud', color: '#006EFF' },
  'tencent-token-plan-enterprise-pro': { glyph: 'tencentcloud', color: '#006EFF' },
  'tencent-token-plan-enterprise-pro-intl': { glyph: 'tencentcloud', color: '#006EFF' },
  'volcengine-doubao': { glyph: 'doubao', color: '#006EFF' },
  'volcengine-agent-plan': { glyph: 'doubao', color: '#006EFF' },
  'volcengine-coding-plan': { glyph: 'doubao', color: '#006EFF' },
  stepfun: { glyph: 'stepfun', color: '#0190FF' },
  'stepfun-step-plan': { glyph: 'stepfun', color: '#0190FF' },
  siliconflow: { glyph: 'siliconcloud', color: '#6E29F6' },
  openrouter: { glyph: 'openrouter', color: null },
  aihubmix: { glyph: 'aihubmix', color: '#006FFB' },
  qiniu: { glyph: 'qiniu', color: '#06AEEF' },
  ppio: { glyph: 'ppio', color: '#2874FF' },
  modelscope: { glyph: 'modelscope', color: '#624AFF' },
  groq: { glyph: 'groq', color: '#F55036' },
  together: { glyph: 'together', color: '#EF2CC1' },
  fireworks: { glyph: 'fireworks', color: '#7C5CFF' },
  deepinfra: { glyph: 'deepinfra', color: '#5699DB' },
  novita: { glyph: 'novita', color: '#12A45F' },
  nebius: { glyph: 'nebius', color: '#3E66FB' },
  huggingface: { glyph: 'huggingface', color: '#F59E0B' },
  'opencode-zen': { glyph: 'opencode', color: null },
  'opencode-go': { glyph: 'opencode', color: null },
  mimo: { glyph: 'xiaomimimo', color: null },
  'mimo-token-plan': { glyph: 'xiaomimimo', color: null },
  hunyuan: { glyph: 'hunyuan', color: '#0055E9' },
  longcat: { glyph: 'longcat', color: '#29E154' },
  streamlake: { glyph: 'streamlake', color: '#1D70FF' },
  'streamlake-coding-plan': { glyph: 'streamlake', color: '#1D70FF' },
  astron: { glyph: 'iflytekcloud', color: '#2A80E2' },
  'astron-coding-plan': { glyph: 'iflytekcloud', color: '#2A80E2' },
  'astron-token-plan': { glyph: 'iflytekcloud', color: '#2A80E2' },
  bailing: { glyph: 'ling', color: '#144DFF' },
  moark: { glyph: 'giteeai', color: '#C71D23' },
  qwencloud: { glyph: 'qwen', color: '#615CED' },
  'qwencloud-coding': { glyph: 'qwen', color: '#615CED' },
  'qwencloud-token-plan': { glyph: 'qwen', color: '#615CED' },
  byteplus: { glyph: 'bytedance', color: '#3370FF' },
  'byteplus-coding-plan': { glyph: 'bytedance', color: '#3370FF' },
  'ollama-cloud': { glyph: 'ollama', color: null },
  ollama: { glyph: 'ollama', color: null },
  'lm-studio': { glyph: 'lmstudio', color: null },
  vllm: { glyph: 'vllm', color: '#30A2FF' },
  'azure-openai': { glyph: 'azure', color: '#0078D4' },
  nvidia: { glyph: 'nvidia', color: '#74B71B' },
  sambanova: { glyph: 'sambanova', color: '#EE7624' },
  digitalocean: { glyph: 'digitalocean', color: '#0080FF' },
  baseten: { glyph: 'baseten', color: null },
  'vercel-ai-gateway': { glyph: 'vercel', color: null },
  'vercel-token-pass': { glyph: 'vercel', color: null },
  'cloudflare-ai-gateway': { glyph: 'cloudflare', color: '#F38020' },
  'meta-model-api': { glyph: 'meta', color: '#0082FB' },
  'microsoft-foundry': { glyph: 'azure', color: '#0078D4' },
  'github-copilot': { glyph: 'githubcopilot', color: null },
  'xai-oauth': { glyph: 'xai', color: null },
  'aws-bedrock': { glyph: 'aws', color: '#FF9900' },
};

const require = createRequire(import.meta.url);
const packageJsonPath = require.resolve('@lobehub/icons-static-svg/package.json');
const iconsDir = join(dirname(packageJsonPath), 'icons');
const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8'));

function parseAttributes(source) {
  const attributes = {};
  for (const match of source.matchAll(/([\w-]+)="([^"]*)"/g)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) attributes[name] = value;
  }
  return attributes;
}

function parseIcon(slug) {
  return readFile(join(iconsDir, `${slug}.svg`), 'utf8').then((source) => {
    const svgAttributes = parseAttributes(/<svg\b([^>]*)>/.exec(source)?.[1] ?? '');
    const viewBox = svgAttributes.viewBox;
    if (viewBox === undefined) throw new Error(`${slug}.svg: missing viewBox`);
    const rootFillRule = svgAttributes['fill-rule'];
    const rootClipRule = svgAttributes['clip-rule'];
    const paths = [];
    for (const match of source.matchAll(/<path\b([^>]*?)\/?>/g)) {
      const attributes = parseAttributes(match[1] ?? '');
      const d = attributes.d;
      if (d === undefined || d.length === 0) continue;
      const path = { d };
      const fillRule = attributes['fill-rule'] ?? rootFillRule;
      const clipRule = attributes['clip-rule'] ?? rootClipRule;
      if (fillRule !== undefined) path.fillRule = fillRule;
      if (clipRule !== undefined) path.clipRule = clipRule;
      if (attributes.opacity !== undefined) {
        path.opacity = Number.parseFloat(attributes.opacity);
      }
      if (attributes['fill-opacity'] !== undefined) {
        path.fillOpacity = Number.parseFloat(attributes['fill-opacity']);
      }
      paths.push(path);
    }
    if (paths.length === 0) throw new Error(`${slug}.svg: no <path> found`);
    return { viewBox, paths };
  });
}

function sortedRecord(record) {
  return Object.fromEntries(
    Object.entries(record).sort(([left], [right]) => left.localeCompare(right)),
  );
}

async function render() {
  const glyphSlugs = [
    ...new Set(
      [...Object.values(AGENT_BRAND_SPECS), ...Object.values(PROVIDER_BRAND_SPECS)].map(
        (spec) => spec.glyph,
      ),
    ),
  ].sort();

  const glyphs = {};
  for (const slug of glyphSlugs) {
    glyphs[slug] = await parseIcon(slug);
  }
  return [
    '// Generated by scripts/generate-brand-icons.mjs from',
    `// @lobehub/icons-static-svg@${packageJson.version}. DO NOT EDIT.`,
    '// Icon source is MIT licensed; see ./NOTICE.md. Brand logos are',
    '// trademarks of their respective owners.',
    '',
    "import type { BrandGlyph, BrandSpec } from './types.js';",
    '',
    `export const BRAND_GLYPHS = ${JSON.stringify(
      sortedRecord(glyphs),
      null,
      2,
    )} as const satisfies Readonly<Record<string, BrandGlyph>>;`,
    '',
    `export const AGENT_BRAND_SPECS = ${JSON.stringify(
      sortedRecord(AGENT_BRAND_SPECS),
      null,
      2,
    )} as const satisfies Readonly<Record<string, BrandSpec>>;`,
    '',
    `export const PROVIDER_BRAND_SPECS = ${JSON.stringify(
      sortedRecord(PROVIDER_BRAND_SPECS),
      null,
      2,
    )} as const satisfies Readonly<Record<string, BrandSpec>>;`,
    '',
  ].join('\n');
}

const generated = await prettier.format(await render(), {
  ...(await prettier.resolveConfig(outputPath)),
  parser: 'typescript',
});
const check = process.argv.includes('--check');

if (check) {
  let current = '';
  try {
    current = await readFile(outputPath, 'utf8');
  } catch {
    current = '';
  }
  if (current !== generated) {
    console.error(
      'brand icon data is stale; run `pnpm generate:brand-icons` and commit the result',
    );
    process.exitCode = 1;
  } else {
    console.log('brand icon data is up to date');
  }
} else {
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, generated);
  console.log(`generated ${outputPath}`);
}
