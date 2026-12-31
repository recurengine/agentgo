import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import withFileIntake from '../apps/mobile/plugins/withFileIntake.js';
import {
  DOCUMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_TURN,
} from '../packages/core/src/attachments/index.ts';

const config = () => withFileIntake(JSON.parse(
  readFileSync(new URL('../apps/mobile/app.json', import.meta.url), 'utf8'),
).expo);

describe('[file-inbox/intake] generated native entry points', () => {
  it('handles shared and opened files without treating web links as documents', () => {
    const { android, ios } = config();
    expect(android.intentFilters.map(filter => filter.action)).toEqual(['SEND', 'SEND_MULTIPLE', 'VIEW']);
    for (const { action, data } of android.intentFilters) {
      const types = data.map(item => item.mimeType);
      expect(types).toEqual(expect.arrayContaining(Object.values(DOCUMENT_MIME_TYPES)));
      expect(types).toContain('application/octet-stream');
      expect(types).not.toContain('*/*');
      if (action === 'VIEW') expect(data.every(item => item.scheme === 'content')).toBe(true);
    }
    const documentTypes = ios.infoPlist.CFBundleDocumentTypes[0].LSItemContentTypes;
    expect(documentTypes).toEqual(expect.arrayContaining([
      'com.adobe.pdf', 'public.html', 'public.css', 'public.json', 'public.svg-image',
    ]));
    expect(documentTypes).not.toContain('public.url');
    expect(ios.infoPlist.LSSupportsOpeningDocumentsInPlace).toBe(false);
  });

  it('keeps both native size limits and the extension allowlist in sync with the daemon', () => {
    const source = path => readFileSync(
      new URL('../apps/mobile/modules/file-intake/' + path, import.meta.url), 'utf8',
    );
    const swift = source('ios/IncomingBatch.swift');
    const kotlin = source('android/src/main/java/expo/modules/fileintake/FileIntakeModule.kt');
    const mib = MAX_ATTACHMENT_BYTES / (1024 * 1024);
    expect(swift).toContain('static let maxMiB = ' + mib);
    expect(swift).toContain('static let maxCount = ' + MAX_ATTACHMENTS_PER_TURN);
    expect(kotlin).toContain('const val MAX_BYTES = ' + mib + ' * 1024 * 1024');
    expect(kotlin).toContain('const val MAX_FILES = ' + MAX_ATTACHMENTS_PER_TURN);
    const extensions = JSON.parse(swift.match(/static let extensions = (\[[^\]]+\])/)[1]);
    expect(extensions).toEqual(expect.arrayContaining(Object.keys(DOCUMENT_MIME_TYPES)));
    const { activationRule } = config().plugins.find(plugin => plugin[0] === 'expo-sharing')[1].ios;
    for (const count of Object.values(activationRule)) expect(count).toBe(MAX_ATTACHMENTS_PER_TURN);
  });

  it('applies different signing profiles to the app and its extension', async () => {
    const cfg = config();
    const sharing = cfg.plugins.find(plugin => plugin[0] === 'expo-sharing')[1];
    expect(sharing.ios.enabled).toBe(true);
    expect(sharing.ios.appGroupId).toBe('group.' + cfg.ios.bundleIdentifier);
    const settings = [cfg.ios.bundleIdentifier, sharing.ios.extensionBundleIdentifier].map(id => ({
      buildSettings: { PRODUCT_BUNDLE_IDENTIFIER: id },
    }));
    await cfg.mods.ios.xcodeproj({
      ...cfg, modRequest: {}, modResults: { pbxXCBuildConfigurationSection: () => settings },
    });
    expect(settings[0].buildSettings.PROVISIONING_PROFILE_SPECIFIER).toContain('AGENTGO_APP_PROFILE');
    expect(settings[1].buildSettings.PROVISIONING_PROFILE_SPECIFIER).toContain('AGENTGO_SHARE_PROFILE');
    expect(settings[1].buildSettings.APPLICATION_EXTENSION_API_ONLY).toBe('YES');
  });

  it('replaces the Expo redirect template on every prebuild', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agentgo-file-intake-'));
    try {
      const target = join(root, 'expo-sharing-extension');
      const swift = join(target, 'ShareIntoViewController.swift');
      const plist = join(target, 'Info.plist');
      mkdirSync(target);
      writeFileSync(swift, 'openParentApp()');
      writeFileSync(plist, '<key>CFBundleDisplayName</key><string>$(PRODUCT_NAME)</string>');
      const cfg = config();
      for (let i = 0; i < 2; i++) {
        await cfg.mods.ios.finalized({ ...cfg, modRequest: { platformProjectRoot: root } });
        const contents = readFileSync(swift, 'utf8');
        expect(contents).not.toContain('openParentApp()');
        expect(contents).toContain('batch.publish(files)');
        expect(contents).toContain('UTType.url.identifier');
        expect(contents).toContain('$0 == .data');
        for (const code of ['too_large', 'limit', 'unsupported', 'link', 'no_group', 'read_failed']) {
          expect(contents).toContain('case .' + code);
        }
        const xml = readFileSync(plist, 'utf8');
        expect(xml).toContain('<string>AgentGo</string>');
        expect(xml.match(/<key>CFBundleLocalizations<\/key>/g)).toHaveLength(1);
        expect(xml).toContain('<string>zh-Hans</string>');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
