import { describe, expect, it } from 'vitest';
import {
  buildFileTree,
  collectFolderPaths,
  decodeLocalFileHref,
  splitLocalFilePaths,
  toWorkspaceRelativePath,
  formatFileSize,
  isHtmlPath,
  isMarkdownPath,
  resolveChatImageSource,
  resolveChatLocalFileHref,
  resolveWorkspaceImageSource,
  workspaceFileAddress,
  workspaceImageMimeType,
  workspaceMediaType,
  workspaceVideoMimeType,
  WORKSPACE_IMAGE_MAX_BYTES,
  type FileTreeNode,
} from './index.js';

describe('[mobile-workspace/preview-copy-path] 电脑文件地址', () => {
  it('遵循电脑的路径格式，保留原始文件名', () => {
    expect(workspaceFileAddress('/', 'a?#%20.md')).toBe('/a?#%20.md');
    expect(workspaceFileAddress('C:\\Workspace\\', 'docs/a.txt')).toBe('C:\\Workspace\\docs\\a.txt');
    expect(workspaceFileAddress('D:/', 'a.txt')).toBe('D:\\a.txt');
    expect(workspaceFileAddress('\\\\host\\share', 'docs/a.txt')).toBe('\\\\host\\share\\docs\\a.txt');
    expect(workspaceFileAddress(undefined, 'a.txt')).toBe('a.txt');
  });

  it('不生成目录越界、内部目录或外部地址', () => {
    for (const path of ['../a', '/a', '', 'a//b', 'd/.git/c', '.AGENTGO/x', 'a\\b', 'file:///x', 'a\0b']) {
      expect(workspaceFileAddress('/project', path)).toBeNull();
    }
  });
});

interface Entry {
  path: string;
}

function file(path: string): Entry {
  return { path };
}

function shape(nodes: Array<FileTreeNode<Entry>>): unknown {
  return nodes.map((node) =>
    node.kind === 'folder'
      ? { folder: node.name, path: node.path, children: shape(node.children) }
      : { file: node.name, path: node.path },
  );
}

describe('file tree', () => {
  it('按 / 分组，目录在前、文件在后', () => {
    const tree = buildFileTree([
      file('src/lib/b.ts'),
      file('README.md'),
      file('src/a.ts'),
      file('src/z/last.ts'),
    ]);

    expect(shape(tree)).toEqual([
      {
        folder: 'src',
        path: 'src',
        children: [
          {
            folder: 'lib',
            path: 'src/lib',
            children: [{ file: 'b.ts', path: 'src/lib/b.ts' }],
          },
          {
            folder: 'z',
            path: 'src/z',
            children: [{ file: 'last.ts', path: 'src/z/last.ts' }],
          },
          { file: 'a.ts', path: 'src/a.ts' },
        ],
      },
      { file: 'README.md', path: 'README.md' },
    ]);
  });

  it('按名称码点排序且保持确定性', () => {
    const tree = buildFileTree([file('b.ts'), file('B.ts'), file('a.ts')]);
    expect(tree.map((node) => node.name)).toEqual(['B.ts', 'a.ts', 'b.ts']);
  });

  it('过滤空段并忽略重复路径', () => {
    const tree = buildFileTree([file('a//b.ts'), file('a//b.ts'), file('')]);
    expect(shape(tree)).toEqual([
      {
        folder: 'a',
        path: 'a',
        children: [{ file: 'b.ts', path: 'a//b.ts' }],
      },
    ]);
  });

  it('收集所有隐式目录路径', () => {
    expect(
      [...collectFolderPaths([file('src/lib/a.ts'), file('src/b.ts'), file('root.txt')])].sort(),
    ).toEqual(['src', 'src/lib']);
  });
});

describe('file size formatting', () => {
  it('小于 1 KB 显示真实字节数', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(3)).toBe('3 B');
    expect(formatFileSize(1023)).toBe('1023 B');
  });

  it('按 1024 进制切换单位', () => {
    expect(formatFileSize(1024)).toBe('1 KB');
    expect(formatFileSize(1024 * 1024)).toBe('1 MB');
    expect(formatFileSize(1024 ** 3)).toBe('1 GB');
    expect(formatFileSize(123107516)).toBe('117 MB');
  });

  it('小于 10 保留至多 1 位小数，其余取整', () => {
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(10239)).toBe('10 KB');
    expect(formatFileSize(10240)).toBe('10 KB');
    expect(formatFileSize(1.5 * 1024 ** 3)).toBe('1.5 GB');
  });

  it('非法或负数按 0 B 处理', () => {
    expect(formatFileSize(-1)).toBe('0 B');
    expect(formatFileSize(Number.NaN)).toBe('0 B');
  });
});

describe('markdown and workspace image sources', () => {
  it('识别 Markdown 扩展名', () => {
    expect(isMarkdownPath('README.md')).toBe(true);
    expect(isMarkdownPath('docs/Guide.MARKDOWN')).toBe(true);
    expect(isMarkdownPath('docs/Guide.mdx')).toBe(false);
    expect(isMarkdownPath('notes.txt')).toBe(false);
    expect(isMarkdownPath('md')).toBe(false);
  });

  it('识别 HTML 产物扩展名', () => {
    expect(isHtmlPath('index.html')).toBe(true);
    expect(isHtmlPath('dist/report.HTML')).toBe(true);
    expect(isHtmlPath('page.htm')).toBe(true);
    expect(isHtmlPath('page.HTM')).toBe(true);
    expect(isHtmlPath('page.xhtml')).toBe(false);
    expect(isHtmlPath('html')).toBe(false);
  });

  it('只映射内嵌支持的图片格式', () => {
    expect(workspaceImageMimeType('a.PNG')).toBe('image/png');
    expect(workspaceImageMimeType('a.jpeg')).toBe('image/jpeg');
    expect(workspaceImageMimeType('a.webp')).toBe('image/webp');
    expect(workspaceImageMimeType('a.bmp')).toBe('image/bmp');
    expect(workspaceImageMimeType('a.svg')).toBeNull();
    expect(workspaceImageMimeType('a.heic')).toBeNull();
  });

  it('只映射支持的视频格式并区分媒体类型', () => {
    expect(workspaceVideoMimeType('clip.MP4')).toBe('video/mp4');
    expect(workspaceVideoMimeType('clip.m4v')).toBe('video/x-m4v');
    expect(workspaceVideoMimeType('clip.mov')).toBe('video/quicktime');
    expect(workspaceVideoMimeType('clip.webm')).toBeNull();
    expect(workspaceMediaType('a.png')).toEqual({
      kind: 'image',
      mimeType: 'image/png',
    });
    expect(workspaceMediaType('clip.mp4')).toEqual({
      kind: 'video',
      mimeType: 'video/mp4',
    });
    expect(workspaceMediaType('a.pdf')).toBeNull();
  });

  it('按 Markdown 文件目录解析相对图片', () => {
    expect(resolveWorkspaceImageSource('README.md', './img/a.png')).toEqual({
      path: 'img/a.png',
      mimeType: 'image/png',
    });
    expect(resolveWorkspaceImageSource('docs/README.md', 'img/a.png')).toEqual({
      path: 'docs/img/a.png',
      mimeType: 'image/png',
    });
    expect(resolveWorkspaceImageSource('docs/README.md', '../img/a.webp')).toEqual({
      path: 'img/a.webp',
      mimeType: 'image/webp',
    });
    expect(resolveWorkspaceImageSource('docs/README.md', '/assets/a.png')).toEqual({
      path: 'assets/a.png',
      mimeType: 'image/png',
    });
    expect(resolveWorkspaceImageSource('README.md', 'img/a.png?raw=1#frag')).toEqual({
      path: 'img/a.png',
      mimeType: 'image/png',
    });
    expect(resolveWorkspaceImageSource('README.md', 'img/a%20b.png')).toEqual({
      path: 'img/a b.png',
      mimeType: 'image/png',
    });
  });

  it('拒绝越界、远程与不安全来源', () => {
    for (const src of [
      '',
      'https://example.com/a.png',
      '//example.com/a.png',
      'data:image/png;base64,abc',
      'file:///tmp/a.png',
      'javascript:alert(1)',
      '../../a.png',
      '..%2F..%2Fa.png',
      'a%5Cb.png',
      '\\\\host\\share\\a.png',
      '.git/a.png',
      'docs/.agentgo/a.png',
      'a.svg',
      'a.txt',
      '%zz',
      '?raw=1',
      '#frag',
    ]) {
      expect(resolveWorkspaceImageSource('docs/README.md', src)).toBeNull();
    }
  });

  it('解码后再校验目录穿越', () => {
    expect(resolveWorkspaceImageSource('docs/README.md', '%2e%2e/a.png')).toEqual({
      path: 'a.png',
      mimeType: 'image/png',
    });
    expect(resolveWorkspaceImageSource('README.md', '%2e%2e/a.png')).toBeNull();
  });

  it('暴露 20 MiB 单图上限', () => {
    expect(WORKSPACE_IMAGE_MAX_BYTES).toBe(20 * 1024 * 1024);
  });
});

describe('chat markdown image sources', () => {
  it('把工作区内的绝对路径与 file:// 映射为相对路径', () => {
    expect(
      resolveChatImageSource('/Users/a/proj', '/Users/a/proj/stadium-x/stride.jpg'),
    ).toEqual({ path: 'stadium-x/stride.jpg', mimeType: 'image/jpeg' });
    expect(
      resolveChatImageSource('/Users/a/proj/', 'file:///Users/a/proj/img/a.png'),
    ).toEqual({ path: 'img/a.png', mimeType: 'image/png' });
    expect(
      resolveChatImageSource(
        '/Users/a/proj',
        'file:///Users/a/proj/img/%E6%88%90.png',
      ),
    ).toEqual({ path: 'img/成.png', mimeType: 'image/png' });
  });

  it('相对与 / 开头路径按工作区根解析', () => {
    expect(resolveChatImageSource('/Users/a/proj', 'img/a.webp')).toEqual({
      path: 'img/a.webp',
      mimeType: 'image/webp',
    });
    expect(resolveChatImageSource('/Users/a/proj', './img/a.png?raw=1')).toEqual({
      path: 'img/a.png',
      mimeType: 'image/png',
    });
    expect(resolveChatImageSource('/Users/a/proj', '/assets/a.png')).toEqual({
      path: 'assets/a.png',
      mimeType: 'image/png',
    });
    expect(resolveChatImageSource(undefined, 'img/a.png')).toEqual({
      path: 'img/a.png',
      mimeType: 'image/png',
    });
  });

  it('拒绝远程、越界与不安全来源', () => {
    const project = '/Users/a/proj';
    for (const src of [
      '',
      'https://example.com/a.png',
      '//example.com/a.png',
      'data:image/png;base64,abc',
      'file:///tmp/a.png',
      'javascript:alert(1)',
      '../a.png',
      '.git/a.png',
      'docs/.agentgo/a.png',
      'a.svg',
      'a.txt',
      '%zz',
    ]) {
      expect(resolveChatImageSource(project, src)).toBeNull();
    }
  });
});

describe('local file links', () => {
  it('[chat-local-file-links/relative-resolve] resolves workspace-relative and absolute references', () => {
    const project = '/Users/a/proj';
    expect(resolveChatLocalFileHref(project, '/Users/a/proj/videos/out.mp4')).toBe(
      'videos/out.mp4',
    );
    expect(
      resolveChatLocalFileHref(project, 'file:///Users/a/proj/%E6%88%90%E7%89%87.mp4'),
    ).toBe('成片.mp4');
    expect(resolveChatLocalFileHref(project, 'videos/out.mp4')).toBe('videos/out.mp4');
    expect(
      resolveChatLocalFileHref(
        project,
        'videos/%E9%98%BF%E5%88%87%E5%B0%94%E6%AF%94/%E6%88%90%E7%89%87.mp4?raw=1#t=10',
      ),
    ).toBe('videos/阿切尔比/成片.mp4');
    expect(resolveChatLocalFileHref(project, './videos/../videos/out.mp4')).toBe(
      'videos/out.mp4',
    );
  });

  it('[chat-local-file-links/relative-resolve-reject] rejects unsafe or escaping paths', () => {
    const project = '/Users/a/proj';
    for (const href of [
      '',
      '/tmp/secret.mp4',
      'file:///tmp/secret.mp4',
      '../secret.mp4',
      'videos/../../secret.mp4',
      '//example.com/out.mp4',
      'https://example.com/out.mp4',
      'mailto:a@example.com',
      'javascript:alert(1)',
      'data:text/plain,hello',
      'videos\\out.mp4',
      '%zz',
      '.git/config',
      'videos/.agentgo/secret',
      '#section',
      '?raw=1',
    ]) {
      expect(resolveChatLocalFileHref(project, href)).toBeNull();
    }
    expect(resolveChatLocalFileHref(undefined, 'videos/out.mp4')).toBeNull();
  });

  it('[chat-local-file-links/decode] decodes absolute and file:// references', () => {
    expect(decodeLocalFileHref('/Users/a/x.mp4')).toBe('/Users/a/x.mp4');
    expect(decodeLocalFileHref('file:///Users/a/%E6%88%90%E7%89%87.mp4')).toBe('/Users/a/成片.mp4');
    expect(decodeLocalFileHref('file://localhost/Users/a/x.mp4')).toBe('/Users/a/x.mp4');
    expect(decodeLocalFileHref('/Users/a/%E8%93%9D%E9%BB%91/x.mp4')).toBe(
      '/Users/a/蓝黑/x.mp4',
    );
    expect(decodeLocalFileHref('https://example.com/x.mp4')).toBeNull();
    expect(decodeLocalFileHref('//example.com/x')).toBeNull();
  });

  it('[chat-local-file-links/relative] converts workspace paths and rejects escapes', () => {
    expect(
      toWorkspaceRelativePath('/Users/a/proj', '/Users/a/proj/videos/x.mp4'),
    ).toBe('videos/x.mp4');
    expect(
      toWorkspaceRelativePath('/Users/a/proj/', '/Users/a/proj/a/../b.mp4'),
    ).toBe('b.mp4');
    expect(toWorkspaceRelativePath('/Users/a/proj', '/Users/a/proj2/x.mp4')).toBeNull();
    expect(toWorkspaceRelativePath('/Users/a/proj', '/Users/a/proj')).toBeNull();
    expect(toWorkspaceRelativePath(undefined, '/Users/a/proj/x.mp4')).toBeNull();
  });

  it('[chat-local-file-links/plain-text] splits absolute paths conservatively', () => {
    for (const ext of ['docx', 'xlsx', 'pptx']) {
      const path = '/Users/a/proj/output/结果.' + ext;
      expect(splitLocalFilePaths(path)).toEqual([{ kind: 'path', path }]);
    }
    expect(splitLocalFilePaths('成片路径：/Users/a/proj/成片.mp4，请查看')).toEqual([
      { kind: 'text', text: '成片路径：' },
      { kind: 'path', path: '/Users/a/proj/成片.mp4' },
      { kind: 'text', text: '，请查看' },
    ]);
    expect(splitLocalFilePaths('见 https://x/y.png')).toEqual([
      { kind: 'text', text: '见 https://x/y.png' },
    ]);
    expect(splitLocalFilePaths('普通 /not-a-file 文本')).toEqual([
      { kind: 'text', text: '普通 /not-a-file 文本' },
    ]);
    expect(splitLocalFilePaths('代码 `/Users/a/x.mp4`')).toEqual([
      { kind: 'text', text: '代码 `/Users/a/x.mp4`' },
    ]);
  });
});
