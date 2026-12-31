import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const desktopBuild = join(root, 'apps', 'desktop', 'build');
const desktopBrand = join(root, 'apps', 'desktop', 'resources', 'brand');
const desktopTray = join(desktopBrand, 'tray');
const mobileAssets = join(root, 'apps', 'mobile', 'assets');

const BRAND_BLUE = '#0159c3';
const WHITE = '#ffffff';
const BLACK = '#000000';
const OFFLINE = '#808080';

const logo = await readFile(join(root, 'logo.svg'), 'utf8');
const pathMatch = logo.match(/<path\b[^>]*\bfill-rule="evenodd"[^>]*\bd="([^"]+)"/s) ??
  logo.match(/<path\b[^>]*\bd="([^"]+)"[^>]*>/s);
const glyph = pathMatch?.[1];
if (glyph === undefined || glyph.length === 0) {
  throw new Error('logo.svg: no <path d="..."> found');
}

const viewBoxMatch = /viewBox="([^"]+)"/.exec(logo);
const viewBox = (viewBoxMatch?.[1] ?? '').trim().split(/[\s,]+/).map(Number);
if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) {
  throw new Error('logo.svg: no valid viewBox found');
}
const [viewX, viewY, viewWidth, viewHeight] = viewBox;

function glyphTransform(size, box) {
  const scale = Math.min((size * box) / viewWidth, (size * box) / viewHeight);
  return {
    scale,
    offsetX: (size - viewWidth * scale) / 2 - viewX * scale,
    offsetY: (size - viewHeight * scale) / 2 - viewY * scale,
  };
}

function glyphMarkup({ size, box, fill, opacity = 1 }) {
  const { scale, offsetX, offsetY } = glyphTransform(size, box);
  return `<g transform="translate(${offsetX} ${offsetY}) scale(${scale})"><path d="${glyph}" fill="${fill}" fill-rule="evenodd" opacity="${opacity}"/></g>`;
}

function svg({ size, markup }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${markup}</svg>`;
}

function tileSvg({
  size,
  glyphBox = 0.8,
  rounded = true,
  background = BRAND_BLUE,
  inset = 0,
}) {
  const tileSize = size - inset * 2;
  const radius = rounded ? Math.round(tileSize * 0.2246) : 0;
  return svg({
    size,
    markup:
      `<rect x="${inset}" y="${inset}" width="${tileSize}" height="${tileSize}" rx="${radius}" fill="${background}"/>` +
      glyphMarkup({ size, box: glyphBox, fill: WHITE }),
  });
}

function trayOfflineSvg(size) {
  return svg({
    size,
    markup: glyphMarkup({ size, box: 1, fill: OFFLINE }),
  });
}

function trayOfflineTemplateSvg(size) {
  return svg({
    size,
    markup: glyphMarkup({ size, box: 1, fill: BLACK, opacity: 0.45 }),
  });
}

async function render(svgText, size) {
  return sharp(Buffer.from(svgText)).resize(size, size).png({ compressionLevel: 9 }).toBuffer();
}

async function writePng(path, buffer) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buffer);
}

// macOS icon grid: 824x824 rounded tile centered in a 1024 canvas.
await writePng(
  join(desktopBuild, 'icon.png'),
  await render(tileSvg({ size: 1024, inset: 100, glyphBox: 0.68 }), 1024),
);
// Windows/Linux artboard: 896x896 tile centered in a 1024 canvas.
const windowsLinuxIcon = await render(
  tileSvg({ size: 1024, inset: 64, glyphBox: 0.72 }),
  1024,
);
await writePng(join(desktopBrand, 'icon.png'), windowsLinuxIcon);

for (const size of [16, 32, 48, 64, 128, 256, 512]) {
  await writePng(
    join(desktopBuild, 'icons', `${size}x${size}.png`),
    await render(
      tileSvg({ size, inset: Math.round(size * (64 / 1024)), glyphBox: 0.72 }),
      size,
    ),
  );
}

const mobileIcon = await render(
  tileSvg({ size: 1024, glyphBox: 0.72, rounded: false }),
  1024,
);
await writePng(
  join(mobileAssets, 'icon.png'),
  await sharp(mobileIcon)
    .flatten({ background: BRAND_BLUE })
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toBuffer(),
);
await writePng(
  join(mobileAssets, 'adaptive-icon.png'),
  await render(
    svg({
      size: 1024,
      markup: glyphMarkup({ size: 1024, box: 0.62, fill: WHITE }),
    }),
    1024,
  ),
);
await writePng(
  join(mobileAssets, 'monochrome-icon.png'),
  await render(
    svg({
      size: 1024,
      markup: glyphMarkup({ size: 1024, box: 0.62, fill: WHITE }),
    }),
    1024,
  ),
);
await writePng(
  join(mobileAssets, 'splash-icon.png'),
  await render(
    svg({
      size: 1024,
      markup: glyphMarkup({ size: 1024, box: 0.92, fill: WHITE }),
    }),
    1024,
  ),
);

await writePng(join(desktopTray, 'tray-offline.png'), await render(trayOfflineSvg(32), 32));
await writePng(
  join(desktopTray, 'trayOfflineTemplate.png'),
  await render(trayOfflineTemplateSvg(18), 18),
);
await writePng(
  join(desktopTray, 'trayOfflineTemplate@2x.png'),
  await render(trayOfflineTemplateSvg(36), 36),
);

console.log('generated icons from logo.svg');
