import { mkdirSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import electron, {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  powerSaveBlocker,
  protocol,
  shell,
} from 'electron';
import { isLanguage } from '@agentgo/i18n';
import {
  APP_LANGUAGE_CHANNEL,
  APP_NAVIGATE_CHANNEL,
  WINDOW_MAXIMIZED_CHANNEL,
} from '../shared/app-channels.js';
import { isTrayReport, TRAY_STATUS_CHANNEL } from '../shared/tray-status.js';
import { applyAppMenu } from './app-menu.js';
import {
  ensureDaemon as ensureDaemonProcess,
  probeDaemonEndpoint,
  stopDaemonProcess,
  type DaemonEndpoint,
} from './daemon-bootstrap.js';
import { contentType, resolveRendererFile, windowUrl } from './renderer-path.js';
import { createTray, type TrayHandle } from './tray.js';
import { electronTrayBackend } from './tray-electron.js';
import { resolveUserPath } from './user-path.js';
import { isolatedDesktopPaths, resolveDesktopHome } from './state-paths.js';
import { cleanupDesktopLogs, desktopLogDirectory, desktopLogFile, mainLog } from './logging.js';
import { KeepAwakeController } from './keep-awake.js';
import { powerSettingsTargets } from './power-settings.js';
import { SUPPORT_EMAIL } from '../shared/diagnostics.js';
import { windowChromeForPlatform } from './window-chrome.js';
import { parseBuildInfo } from '@agentgo/core/build-info';
import { createDesktopUpdater, type DesktopUpdater } from './updater.js';
import { checkForcedUpdateViaDaemon, checkUpdateViaDaemon } from './daemon-update.js';
import { UPDATE_STATE_CHANNEL } from '../shared/updates.js';
import {
  FILE_CONTEXT_MENU_ACTION_CHANNEL,
  isWorkspaceChild,
} from '../shared/file-context-menu.js';
import { SHARE_WORKSPACE_FILE } from '../shared/file-share.js';
import { createFileShare, sessionWorkspace } from './file-share.js';
import { buildFileContextMenuTemplate, resolveFileContextMenu } from './file-context-menu.js';

declare const __AGENTGO_BUILD_INFO__: unknown;

const rendererRoot = join(app.getAppPath(), 'out', 'renderer');
const appScheme = 'app';
const windowChrome = windowChromeForPlatform(process.platform);

let mainWindow: BrowserWindow | null = null;
let tray: TrayHandle | null = null;
let isQuitting = false;
let desktopUpdater: DesktopUpdater | null = null;
const keepAwake = new KeepAwakeController({
  start: (type) => powerSaveBlocker.start(type),
  stop: (id) => powerSaveBlocker.stop(id),
});

function brandDirectory(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'brand')
    : join(app.getAppPath(), 'resources', 'brand');
}

function brandAsset(name: string): string {
  return join(brandDirectory(), name);
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: appScheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

const desktopPathOptions = { isPackaged: app.isPackaged, homeDir: homedir() };
const desktopHome = resolveDesktopHome(process.env, desktopPathOptions);

// Dev builds and E2E runs must not read or mutate the packaged app's desktop
// state (preferences, localStorage, cookies, logs); keep them under their own
// AGENTGO_HOME. Packaged normal runs keep Electron's default paths.
function isolateDesktopState(): void {
  const paths = isolatedDesktopPaths(process.env, desktopPathOptions);
  if (paths === null) return;
  mkdirSync(paths.userData, { recursive: true });
  mkdirSync(paths.logs, { recursive: true });
  app.setPath('userData', paths.userData);
  app.setPath('sessionData', paths.userData);
  app.setAppLogsPath(paths.logs);
}

isolateDesktopState();

async function resolveBundledCliPath(): Promise<string> {
  const configured = process.env.AGENTGO_CLI_PATH ?? '';
  if (configured.length > 0) return configured;
  const { access } = await import('node:fs/promises');
  const candidates = [
    join(process.resourcesPath, 'cli.js'),
    join(app.getAppPath(), 'resources', 'cli.js'),
    join(app.getAppPath(), '..', 'cli', 'dist', 'cli.js'),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try next packaged or repository location
    }
  }
  throw new Error('agentgo CLI not found in packaged resources or repository');
}

async function ensureDaemon(): Promise<DaemonEndpoint> {
  const cliPath = await resolveBundledCliPath();
  return ensureDaemonProcess({
    home: desktopHome,
    cliPath,
    node: process.env.AGENTGO_NODE ?? process.execPath,
    probeEndpoint: probeDaemonEndpoint,
  });
}

async function stopDesktopDaemon(): Promise<void> {
  const cliPath = await resolveBundledCliPath();
  await stopDaemonProcess({
    home: desktopHome,
    cliPath,
    node: process.env.AGENTGO_NODE ?? process.execPath,
  });
}

function registerAppProtocol(): void {
  protocol.handle(appScheme, async (request) => {
    const file = resolveRendererFile(rendererRoot, request.url);
    if (file === null) return new Response('forbidden', { status: 403 });
    try {
      const data = await readFile(file);
      return new Response(data, { headers: { 'content-type': contentType(file) } });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1007,
    height: 682,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#181818' : '#ffffff',
    titleBarStyle: windowChrome.titleBarStyle,
    autoHideMenuBar: windowChrome.autoHideMenuBar,
    ...(process.platform === 'darwin' ? {} : { icon: brandAsset('icon.png') }),
    webPreferences: {
      preload: join(app.getAppPath(), 'out', 'preload', 'index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  mainWindow = window;
  if (windowChrome.hideMenuBar) window.setMenuBarVisibility(false);
  const sendMaximized = (): void => {
    if (window.isDestroyed()) return;
    window.webContents.send(WINDOW_MAXIMIZED_CHANNEL, window.isMaximized());
  };
  window.on('maximize', sendMaximized);
  window.on('unmaximize', sendMaximized);
  window.on('close', (event) => {
    if (isQuitting || tray === null) return;
    event.preventDefault();
    window.hide();
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  if (windowChrome.hideNativeWindowButtons) {
    // 使用渲染层自绘的红黄绿按钮，隐藏原生按钮以保证与微信一致的尺寸和间距。
    window.setWindowButtonVisibility(false);
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  void window.loadURL(
    windowUrl(app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL),
  );
  return window;
}

function showMainWindow(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openAppSettings(): void {
  showMainWindow();
  const window = mainWindow;
  if (window === null) return;
  const send = (): void => {
    window.webContents.send(APP_NAVIGATE_CHANNEL, 'settings');
  };
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function systemLanguage(locale: string): 'zh-CN' | 'en' {
  return locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

const appMenuHandlers = {
  showWindow: showMainWindow,
  openSettings: openAppSettings,
};

const userPath = resolveUserPath(process.env);

app.on('before-quit', () => {
  isQuitting = true;
});

app.whenReady().then(() => {
  mainLog.info('app_ready', {
    version: app.getVersion(),
    platform: process.platform,
    packaged: app.isPackaged,
  });
  void cleanupDesktopLogs().catch(() => undefined);
  registerAppProtocol();
  desktopUpdater = createDesktopUpdater({
    buildInfo:
      typeof __AGENTGO_BUILD_INFO__ === 'undefined'
        ? null
        : parseBuildInfo(__AGENTGO_BUILD_INFO__),
    checkForced: async (options) => checkForcedUpdateViaDaemon(await ensureDaemon(), options),
    checkUpdate: async (options) => checkUpdateViaDaemon(await ensureDaemon(), options),
    quit: () => app.quit(),
    relaunch: () => app.relaunch(),
    stopDaemon: async () => {
      try {
        await stopDesktopDaemon();
      } catch (error) {
        mainLog.warn('daemon_stop_before_update_failed', { error });
        throw error;
      }
    },
    onSnapshot: (snapshot) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(UPDATE_STATE_CHANNEL, snapshot);
      }
    },
  });
  ipcMain.handle('update:get-state', () => desktopUpdater?.snapshot());
  ipcMain.handle('update:check', () => desktopUpdater?.checkNow());
  ipcMain.handle('update:start', () => desktopUpdater?.startUpdate());
  ipcMain.on('update:quit', () => app.quit());
  ipcMain.on('update:server-ready', () => desktopUpdater?.start());
  ipcMain.handle('daemon:endpoint', async () => {
    process.env.PATH = await userPath;
    try {
      return await ensureDaemon();
    } catch (error) {
      mainLog.error('daemon_endpoint_failed', { error });
      throw error;
    }
  });
  ipcMain.on('file:context-menu', async (event, payload: unknown) => {
    if (mainWindow === null || event.sender !== mainWindow.webContents) return;
    const window = mainWindow;
    const options = resolveFileContextMenu(payload);
    if (options === null) return;
    const paths = await Promise.all([
      realpath(options.projectPath),
      realpath(options.resolvedPath),
    ]).catch(() => null);
    if (paths === null || !isWorkspaceChild(paths[0], paths[1])) return;
    const info = await stat(options.resolvedPath).catch(() => null);
    if (info === null || window.isDestroyed()) return;
    if (options.kind === 'folder' ? !info.isDirectory() : !info.isFile()) return;
    const template = buildFileContextMenuTemplate(options, {
      reveal: (path) => {
        if (info.isDirectory()) void shell.openPath(path);
        else shell.showItemInFolder(path);
      },
      openInBrowser: (path) => void shell.openPath(path),
      copyAddress: (path) => clipboard.writeText(path),
      onAction: (action) => {
        if (!window.isDestroyed()) window.webContents.send(FILE_CONTEXT_MENU_ACTION_CHANNEL, action);
      },
    });
    Menu.buildFromTemplate(template).popup({ window });
  });
  const shareFile = createFileShare({
    workspace: (id) => sessionWorkspace(desktopHome, id),
    ...(process.platform === 'darwin' ? {
      openMenu: (file: string) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        new electron.ShareMenu({ filePaths: [file] }).popup({ window: mainWindow });
      },
    } : {}),
    startDrag: (file) => {
      const icon = electron.nativeImage.createFromPath(brandAsset('icon.png')).resize({ width: 32 });
      mainWindow?.webContents.startDrag({ file, icon });
    },
  });
  ipcMain.handle(SHARE_WORKSPACE_FILE, (event, target, mode) => {
    if (mainWindow === null || event.sender !== mainWindow.webContents) return 'failed';
    return shareFile(target, mode);
  });
  ipcMain.handle('clipboard:write-text', (event, text: unknown) => {
    if (mainWindow === null || event.sender !== mainWindow.webContents) return false;
    if (typeof text !== 'string' || text.length === 0 || text.length > 4096) return false;
    clipboard.writeText(text);
    return true;
  });
  ipcMain.handle('file:open-external', async (event, target: unknown) => {
    if (mainWindow === null || event.sender !== mainWindow.webContents) return false;
    if (typeof target !== 'string') return false;
    const extension = extname(target).toLowerCase();
    if (extension !== '.html' && extension !== '.htm') return false;
    const info = await stat(target).catch(() => null);
    if (info === null || !info.isFile()) return false;
    return (await shell.openPath(target)) === '';
  });
  ipcMain.handle('file:reveal', async (event, root: unknown, target: unknown) => {
    if (mainWindow === null || event.sender !== mainWindow.webContents) return false;
    if (
      typeof root !== 'string' ||
      root.length === 0 ||
      root.length > 4096 ||
      typeof target !== 'string' ||
      target.length === 0 ||
      target.length > 4096
    ) {
      return false;
    }
    if (!isAbsolute(root) || !isAbsolute(target)) return false;
    const resolvedRoot = resolvePath(root);
    const resolvedTarget = resolvePath(target);
    if (!isWorkspaceChild(resolvedRoot, resolvedTarget)) return false;
    const info = await stat(resolvedTarget).catch(() => null);
    if (info === null || !info.isFile()) return false;
    shell.showItemInFolder(resolvedTarget);
    return true;
  });
  ipcMain.handle('dialog:pick-directory', async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const result =
      window === null
        ? await dialog.showOpenDialog({ properties: ['openDirectory'] })
        : await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
    if (result.canceled) return null;
    return result.filePaths[0] ?? null;
  });
  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.on('window:toggle-maximize', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window === null) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  ipcMain.handle('window:is-maximized', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return window?.isMaximized() ?? false;
  });
  ipcMain.on(TRAY_STATUS_CHANNEL, (event, report: unknown) => {
    if (mainWindow === null || event.sender !== mainWindow.webContents) return;
    if (isTrayReport(report)) tray?.setStatus(report.status, report.icon);
  });
  ipcMain.on(APP_LANGUAGE_CHANNEL, (event, language: unknown) => {
    if (mainWindow === null || event.sender !== mainWindow.webContents) return;
    if (isLanguage(language)) {
      applyAppMenu(language, appMenuHandlers);
      if (windowChrome.hideMenuBar) mainWindow.setMenuBarVisibility(false);
    }
  });
  ipcMain.handle('power:set-keep-awake', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return keepAwake.active;
    return keepAwake.setEnabled(enabled);
  });
  ipcMain.handle('power:open-settings', async () => {
    for (const target of powerSettingsTargets(process.platform)) {
      try {
        await shell.openExternal(target);
        return true;
      } catch {
        // 尝试下一个固定目标；绝不使用渲染进程传入的地址。
      }
    }
    return false;
  });
  ipcMain.handle('diagnostics:log-info', () => ({
    directory: desktopLogDirectory(),
    file: desktopLogFile(),
  }));
  ipcMain.handle('diagnostics:open-log-directory', async () => {
    const directory = desktopLogDirectory();
    const error = await shell.openPath(directory);
    return { directory, opened: error === '' };
  });
  ipcMain.handle('shell:open-directory', async (_event, target: unknown) => {
    if (typeof target !== 'string' || target.length === 0 || target.length > 4096) {
      return { opened: false, path: '' };
    }
    if (!isAbsolute(target)) return { opened: false, path: target };
    const info = await stat(target).catch(() => null);
    if (info === null || !info.isDirectory()) {
      return { opened: false, path: target };
    }
    const error = await shell.openPath(target);
    return { opened: error === '', path: target };
  });
  ipcMain.handle('diagnostics:compose-mail', async (_event, payload: unknown) => {
    if (typeof payload !== 'object' || payload === null) return false;
    const subject = (payload as { subject?: unknown }).subject;
    const body = (payload as { body?: unknown }).body;
    if (typeof subject !== 'string' || typeof body !== 'string') return false;
    try {
      await shell.openExternal(
        `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
      );
      return true;
    } catch (error) {
      mainLog.warn('feedback_mail_failed', { error });
      return false;
    }
  });
  applyAppMenu(systemLanguage(app.getLocale()), appMenuHandlers);
  if (process.platform === 'darwin' && !app.isPackaged) {
    app.dock?.setIcon(join(app.getAppPath(), 'build', 'icon.png'));
  }
  try {
    tray = createTray({
      assetsDir: join(brandDirectory(), 'tray'),
      backend: electronTrayBackend,
      onShow: showMainWindow,
      onQuit: () => {
        isQuitting = true;
        app.quit();
      },
    });
  } catch (error) {
    // Without a tray there is no way back from a hidden window; keep normal close behavior.
    mainLog.error('tray_create_failed', { error });
    tray = null;
  }
  if (process.env.AGENTGO_E2E === '1') {
    (globalThis as Record<string, unknown>).__agentgoTraySnapshot = () =>
      tray?.snapshot() ?? null;
  }
  createWindow();
  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('will-quit', () => {
  keepAwake.stop();
  tray?.destroy();
  tray = null;
});

app.on('window-all-closed', () => {
  if (process.env.AGENTGO_E2E === '1') {
    app.quit();
    return;
  }
  if (tray === null && process.platform !== 'darwin') app.quit();
});
