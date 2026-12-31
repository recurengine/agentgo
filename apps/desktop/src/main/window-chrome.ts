export interface WindowChromeConfig {
  titleBarStyle: 'default' | 'hidden' | 'hiddenInset';
  autoHideMenuBar: boolean;
  /** Windows/Linux: hide the native menu bar row without enabling Alt reveal. */
  hideMenuBar: boolean;
  /** macOS: hide native traffic lights; the renderer draws WeChat-style dots. */
  hideNativeWindowButtons: boolean;
}

export function windowChromeForPlatform(platform: NodeJS.Platform): WindowChromeConfig {
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      autoHideMenuBar: false,
      hideMenuBar: false,
      hideNativeWindowButtons: true,
    };
  }
  if (platform === 'win32') {
    return {
      titleBarStyle: 'hidden',
      autoHideMenuBar: false,
      hideMenuBar: true,
      hideNativeWindowButtons: false,
    };
  }
  return {
    titleBarStyle: 'default',
    autoHideMenuBar: false,
    hideMenuBar: false,
    hideNativeWindowButtons: false,
  };
}
