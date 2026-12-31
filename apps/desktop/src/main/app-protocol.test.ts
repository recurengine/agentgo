import { describe, expect, it } from 'vitest';
import { contentType, resolveRendererFile, windowUrl } from './renderer-path.js';

const root = '/tmp/agentgo-desktop-renderer';

describe('[desktop-shell/app-protocol] app:// 资源路径', () => {
  it('根路径回退 index.html 并解析资源', () => {
    expect(resolveRendererFile(root, 'app://agentgo/')).toBe(`${root}/index.html`);
    expect(resolveRendererFile(root, 'app://agentgo/index.html')).toBe(`${root}/index.html`);
    expect(resolveRendererFile(root, 'app://agentgo/assets/app.js')).toBe(
      `${root}/assets/app.js`,
    );
  });

  it('拒绝目录逃逸与非法 URL', () => {
    expect(resolveRendererFile(root, 'app://agentgo/assets%2f..%2f..%2fsecret')).toBeNull();
    expect(resolveRendererFile(root, 'app://agentgo/..%2fsecret')).toBeNull();
    expect(resolveRendererFile(root, 'not a url')).toBeNull();
  });

  it('按扩展名返回 content-type', () => {
    expect(contentType('/x/index.html')).toBe('text/html');
    expect(contentType('/x/app.js')).toBe('text/javascript');
    expect(contentType('/x/app.mjs')).toBe('text/javascript');
    expect(contentType('/x/app.css')).toBe('text/css');
    expect(contentType('/x/app.bin')).toBe('application/octet-stream');
  });

  it('开发模式加载 Vite 地址，否则回退 app://', () => {
    expect(windowUrl('http://localhost:5173')).toBe('http://localhost:5173');
    expect(windowUrl(undefined)).toBe('app://agentgo/index.html');
    expect(windowUrl('')).toBe('app://agentgo/index.html');
  });
});
