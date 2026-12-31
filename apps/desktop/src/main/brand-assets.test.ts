import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const desktopRoot = join(repoRoot, 'apps', 'desktop');
const mobileRoot = join(repoRoot, 'apps', 'mobile');

interface PngInfo {
  width: number;
  height: number;
  colorType: number;
}

async function pngInfo(path: string): Promise<PngInfo> {
  const buffer = await readFile(path);
  if (buffer.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error(`${path} is not a PNG`);
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    colorType: buffer.readUInt8(25),
  };
}

async function pngSize(path: string): Promise<{ width: number; height: number }> {
  const { width, height } = await pngInfo(path);
  return { width, height };
}

async function expectPng(path: string, size: number): Promise<void> {
  expect(await pngSize(path)).toEqual({ width: size, height: size });
}

describe('[app-branding/desktop-icons] 桌面图标产物', () => {
  it('electron-builder 显式使用品牌图标并打包托盘资源', async () => {
    const config = await readFile(join(desktopRoot, 'electron-builder.yml'), 'utf8');
    expect(config).toContain('icon: build/icon.png');
    expect(config).toContain('icon: build/icons');
    expect(config).toContain('from: resources/brand');
    expect(config).toContain('to: brand');
  });

  it('安装包主图标与 Linux 多尺寸图标存在且尺寸正确', async () => {
    await expectPng(join(desktopRoot, 'build', 'icon.png'), 1024);
    for (const size of [16, 32, 48, 64, 128, 256, 512]) {
      await expectPng(join(desktopRoot, 'build', 'icons', `${size}x${size}.png`), size);
    }
  });

  it('macOS 图标保留透明留边', async () => {
    const { data, info } = await sharp(join(desktopRoot, 'build', 'icon.png'))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    expect(data[3]).toBe(0);
    const center = (512 * info.width + 512) * 4 + 3;
    expect(data[center]).toBe(255);
  });

  it('运行时品牌图标与托盘首帧离线图齐全，其余状态运行时绘制', async () => {
    await expectPng(join(desktopRoot, 'resources', 'brand', 'icon.png'), 1024);
    await expectPng(join(desktopRoot, 'resources', 'brand', 'tray', 'tray-offline.png'), 32);
    await expectPng(
      join(desktopRoot, 'resources', 'brand', 'tray', 'trayOfflineTemplate.png'),
      18,
    );
    await expectPng(
      join(desktopRoot, 'resources', 'brand', 'tray', 'trayOfflineTemplate@2x.png'),
      36,
    );
  });

  it('托盘离线图是透明底字标，不包含圆角方块背景', async () => {
    const trayDir = join(desktopRoot, 'resources', 'brand', 'tray');
    const { data, info } = await sharp(join(trayDir, 'tray-offline.png'))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number): number[] => {
      const offset = (y * info.width + x) * info.channels;
      return [...data.subarray(offset, offset + info.channels)];
    };
    expect(pixel(0, 0)[3]).toBe(0);
    expect(pixel(info.width - 1, info.height - 1)[3]).toBe(0);
    const opaque = new Set<string>();
    for (let offset = 0; offset < data.length; offset += info.channels) {
      if (data[offset + 3] === 255) {
        opaque.add(`${String(data[offset])},${String(data[offset + 1])},${String(data[offset + 2])}`);
      }
    }
    expect([...opaque]).toEqual(['128,128,128']);
  });

  it('托盘离线模板与彩色离线图同形，仅以黑色和透明度表示', async () => {
    const trayDir = join(desktopRoot, 'resources', 'brand', 'tray');
    const bounds = async (
      name: string,
    ): Promise<{ left: number; right: number; top: number; bottom: number; maxAlpha: number }> => {
      const { data, info } = await sharp(join(trayDir, name))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      let left = info.width;
      let right = -1;
      let top = info.height;
      let bottom = -1;
      let maxAlpha = 0;
      for (let y = 0; y < info.height; y += 1) {
        for (let x = 0; x < info.width; x += 1) {
          const alpha = data[(y * info.width + x) * info.channels + 3] ?? 0;
          maxAlpha = Math.max(maxAlpha, alpha);
          if (alpha > 10) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      }
      return {
        left: left / info.width,
        right: right / info.width,
        top: top / info.height,
        bottom: bottom / info.height,
        maxAlpha,
      };
    };
    const colored = await bounds('tray-offline.png');
    const template = await bounds('trayOfflineTemplate.png');
    expect(template.left).toBeCloseTo(colored.left, 1);
    expect(template.right).toBeCloseTo(colored.right, 1);
    expect(template.top).toBeCloseTo(colored.top, 1);
    expect(template.bottom).toBeCloseTo(colored.bottom, 1);
    expect(template.maxAlpha).toBeLessThanOrEqual(116);
    expect(template.maxAlpha).toBeGreaterThan(100);
  });
});

describe('[app-branding/mobile-icons] 移动端图标配置', () => {
  it('app.json 引用品牌启动图标与 Android adaptive 配置', async () => {
    const appJson = JSON.parse(await readFile(join(mobileRoot, 'app.json'), 'utf8')) as {
      expo: {
        icon?: string;
        android?: {
          adaptiveIcon?: {
            foregroundImage?: string;
            monochromeImage?: string;
            backgroundColor?: string;
          };
        };
        plugins?: unknown[];
      };
    };
    expect(appJson.expo.icon).toBe('./assets/icon.png');
    expect(appJson.expo.android?.adaptiveIcon).toEqual({
      foregroundImage: './assets/adaptive-icon.png',
      monochromeImage: './assets/monochrome-icon.png',
      backgroundColor: '#0159c3',
    });
    expect(appJson.expo.plugins).toContainEqual([
      'expo-splash-screen',
      {
        image: './assets/splash-icon.png',
        imageWidth: 200,
        resizeMode: 'contain',
        backgroundColor: '#0159c3',
      },
    ]);
  });

  it('移动端图标资源为 1024 PNG，启动图标无 alpha、adaptive/splash 变体保留 alpha', async () => {
    const icon = await pngInfo(join(mobileRoot, 'assets', 'icon.png'));
    expect(icon).toEqual({ width: 1024, height: 1024, colorType: 2 });
    for (const file of ['adaptive-icon.png', 'monochrome-icon.png', 'splash-icon.png']) {
      const info = await pngInfo(join(mobileRoot, 'assets', file));
      expect(info).toEqual({ width: 1024, height: 1024, colorType: 6 });
    }
  });
});
