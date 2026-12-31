import { importSessionDisplay } from '../session-display';

const session = (
  title: string,
  preview: string,
  id = 'session-1',
) => ({ id, title, preview });

describe('[mobile-workspace/import-session-display] 导入会话行展示', () => {
  it('uses the basename and compact path for path titles', () => {
    expect(
      importSessionDisplay(
        session(
          '/Users/alex/Downloads/videoplayback.mp4',
          '/Users/alex/Downloads/videoplayback.mp4',
        ),
      ),
    ).toEqual({
      title: 'videoplayback.mp4',
      detail: '…/Downloads/videoplayback.mp4',
      detailIsPath: true,
    });
  });

  it('shortens UUID titles and keeps the compact path', () => {
    expect(
      importSessionDisplay(
        session(
          '01a23449-c9bb-7f12-aad3-5af9b9bf7b79',
          '/Users/alex/projects/acme/demo-app',
        ),
      ),
    ).toEqual({
      title: '#01a23449',
      detail: '…/projects/acme/demo-app',
      detailIsPath: true,
    });
  });

  it('keeps normal titles and previews', () => {
    expect(
      importSessionDisplay(session('Fix login bug', 'The login page crashes')),
    ).toEqual({
      title: 'Fix login bug',
      detail: 'The login page crashes',
      detailIsPath: false,
    });
  });

  it('does not repeat an identical title and preview', () => {
    expect(importSessionDisplay(session('Fix login bug', 'Fix login bug'))).toEqual({
      title: 'Fix login bug',
      detail: '',
      detailIsPath: false,
    });
  });

  it('falls back to a short id when the title is empty', () => {
    expect(importSessionDisplay(session('', ''))).toEqual({
      title: '#session-',
      detail: '',
      detailIsPath: false,
    });
  });
});
