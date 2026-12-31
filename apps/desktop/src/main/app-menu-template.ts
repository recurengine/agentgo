import type { Language } from '@agentgo/i18n';
import { resolveMessages } from '@agentgo/i18n';

export interface AppMenuHandlers {
  showWindow(): void;
  openSettings(): void;
}

export interface AppMenuItem {
  label?: string;
  role?: string;
  accelerator?: string;
  type?: 'normal' | 'separator' | 'submenu';
  click?: () => void;
  submenu?: AppMenuItem[];
}

/** Pure menu description; `app-menu.ts` converts it to Electron options. */
export function buildAppMenuTemplate(
  language: Language,
  handlers: AppMenuHandlers,
  isMac: boolean,
): AppMenuItem[] {
  const m = resolveMessages(language).desktop.menu;
  const template: AppMenuItem[] = [];
  const appMenu: AppMenuItem[] = [];
  if (isMac) {
    appMenu.push(
      { role: 'about', label: m.about },
      { type: 'separator' },
      { label: m.settings, accelerator: 'CmdOrCtrl+,', click: handlers.openSettings },
      { type: 'separator' },
      { role: 'hide', label: m.hide },
      { role: 'hideOthers', label: m.hideOthers },
      { role: 'unhide', label: m.showAll },
      { type: 'separator' },
      { role: 'quit', label: m.quit },
    );
  } else {
    appMenu.push(
      { label: m.settings, accelerator: 'CmdOrCtrl+,', click: handlers.openSettings },
      { type: 'separator' },
      { role: 'quit', label: m.quit },
    );
  }
  template.push({ label: 'agentgo', submenu: appMenu });
  template.push({
    label: m.edit,
    submenu: [
      { role: 'undo', label: m.undo },
      { role: 'redo', label: m.redo },
      { type: 'separator' },
      { role: 'cut', label: m.cut },
      { role: 'copy', label: m.copy },
      { role: 'paste', label: m.paste },
      { role: 'selectAll', label: m.selectAll },
    ],
  });
  template.push({
    label: m.view,
    submenu: [
      { role: 'resetZoom', label: m.resetZoom },
      { role: 'zoomIn', label: m.zoomIn },
      { role: 'zoomOut', label: m.zoomOut },
      { type: 'separator' },
      { role: 'togglefullscreen', label: m.toggleFullscreen },
    ],
  });
  template.push({
    label: m.window,
    submenu: [
      { role: 'minimize', label: m.minimize },
      { role: 'zoom', label: m.zoom },
      ...(isMac
        ? ([{ type: 'separator' }, { role: 'front', label: m.front }] as AppMenuItem[])
        : []),
    ],
  });
  return template;
}
