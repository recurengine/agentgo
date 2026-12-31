import {
  Menu,
  Tray,
  nativeImage,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron';
import type { TrayBackend, TrayImageLike, TrayLike, TrayMenuTemplateItem } from './tray.js';

export const electronTrayBackend: TrayBackend = {
  loadImage(path: string): TrayImageLike {
    return nativeImage.createFromPath(path);
  },
  loadIcon(representations): TrayImageLike {
    const image = nativeImage.createEmpty();
    for (const representation of representations) {
      const decoded = nativeImage.createFromDataURL(representation.dataUrl);
      image.addRepresentation({
        scaleFactor: representation.scale,
        width: representation.size,
        height: representation.size,
        buffer: decoded.toPNG(),
      });
    }
    return image;
  },
  createTray(image: TrayImageLike): TrayLike {
    return new Tray(image as NativeImage) as unknown as TrayLike;
  },
  buildMenu(template: TrayMenuTemplateItem[]): unknown {
    return Menu.buildFromTemplate(template as MenuItemConstructorOptions[]);
  },
};
