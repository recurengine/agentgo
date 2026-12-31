import app from '../../app.json';
import english from '../../locales/en.json';
import chinese from '../../locales/zh-Hans.json';
import { publicPage } from '../platform/support';

it('[mobile-privacy/camera] keeps both camera uses and photo destination in each locale', () => {
  const plugins = app.expo.plugins.filter(Array.isArray) as [string, Record<string, unknown>][];
  for (const name of ['expo-camera', 'expo-image-picker']) {
    expect(plugins.find(([id]) => id === name)?.[1].cameraPermission)
      .toBe(english.ios.NSCameraUsageDescription);
  }
  expect(plugins.find(([id]) => id === 'expo-image-picker')?.[1].photosPermission)
    .toBe(english.ios.NSPhotoLibraryUsageDescription);
  expect(app.expo.locales).toMatchObject({ en: './locales/en.json', 'zh-Hans': './locales/zh-Hans.json' });
  expect(english.ios.NSCameraUsageDescription).toMatch(/QR code.+photo/);
  expect(chinese.ios.NSCameraUsageDescription).toMatch(/二维码.+拍照/);
  expect(english.ios.NSPhotoLibraryUsageDescription).toContain('paired computer');
  expect(chinese.ios.NSPhotoLibraryUsageDescription).toContain('配对电脑');
});

it('[mobile-privacy/policy] maps UI languages to public documentation', () => {
  expect(publicPage('privacy', 'en')).toMatch(/\/docs\/en\/privacy\.html$/);
  expect(publicPage('support', 'zh-CN')).toMatch(/\/docs\/support\.html$/);
});
