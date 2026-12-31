import { Menu, type MenuItemConstructorOptions } from 'electron';
import type { Language } from '@agentgo/i18n';
import { buildAppMenuTemplate, type AppMenuHandlers } from './app-menu-template.js';

export function applyAppMenu(
  language: Language,
  handlers: AppMenuHandlers,
  platform: NodeJS.Platform = process.platform,
): void {
  const template = buildAppMenuTemplate(language, handlers, platform === 'darwin');
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(template as MenuItemConstructorOptions[]),
  );
}
