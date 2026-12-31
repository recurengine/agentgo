import { act, renderHook } from '@testing-library/react-native';
import { useAppBarSync } from '../use-app-bar-sync';

describe('[mobile-workspace/appbar-sync-overlap] 页面网络刷新状态', () => {
  it('并发请求全部结束后才清除，卸载时上报 false', async () => {
    const report = jest.fn();
    const { result, unmount } = await renderHook(() => useAppBarSync(report));
    expect(result.current.syncing).toBe(false);
    expect(report).toHaveBeenLastCalledWith(false);

    let endFirst!: () => void;
    let endSecond!: () => void;
    await act(async () => {
      endFirst = result.current.begin();
      endSecond = result.current.begin();
    });
    expect(result.current.syncing).toBe(true);
    expect(report).toHaveBeenLastCalledWith(true);

    await act(async () => {
      endFirst();
    });
    expect(result.current.syncing).toBe(true);

    await act(async () => {
      endSecond();
      endSecond();
    });
    expect(result.current.syncing).toBe(false);
    expect(report).toHaveBeenLastCalledWith(false);

    await act(async () => {
      result.current.begin();
    });
    expect(result.current.syncing).toBe(true);
    await act(async () => {
      unmount();
    });
    expect(report).toHaveBeenLastCalledWith(false);
  });
});
