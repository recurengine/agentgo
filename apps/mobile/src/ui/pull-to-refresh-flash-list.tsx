import { Animated, Platform, View } from 'react-native';
import { FlashList, type FlashListProps } from '@shopify/flash-list';
import { AndroidRefreshControl, useIosPullToRefresh } from './pull-to-refresh.js';

export interface PullToRefreshFlashListProps<TItem>
  extends Omit<FlashListProps<TItem>, 'refreshControl'> {
  refreshing: boolean;
  /** 拉过阈值后触发；列表会停留在刷新位置，直到 `refreshing` 变回 false。 */
  onRefresh(): void;
  /** 下拉指示器 testID；同时作为无障碍“刷新”动作入口。 */
  refreshTestID?: string;
}

/**
 * FlashList 版本的下拉刷新容器。Android 使用原生 RefreshControl 处理
 * 可滚动列表的手势；iOS 沿用与 ScrollView 一致的原生回弹 + 自绘指示器。
 */
export function PullToRefreshFlashList<TItem>(
  props: PullToRefreshFlashListProps<TItem>,
): React.ReactElement {
  return Platform.OS === 'ios' ? (
    <IosPullToRefreshFlashList {...props} />
  ) : (
    <AndroidPullToRefreshFlashList {...props} />
  );
}

function IosPullToRefreshFlashList<TItem>({
  refreshing,
  onRefresh,
  refreshTestID,
  onScroll,
  onScrollEndDrag,
  ...listProps
}: PullToRefreshFlashListProps<TItem>): React.ReactElement {
  const controller = useIosPullToRefresh({
    refreshing,
    onRefresh,
    ...(refreshTestID === undefined ? {} : { refreshTestID }),
    ...(onScroll === undefined ? {} : { onScroll }),
    ...(onScrollEndDrag === undefined ? {} : { onScrollEndDrag }),
  });
  return (
    <View style={{ flex: 1, overflow: 'hidden' }}>
      {controller.indicator}
      <Animated.View style={{ flex: 1, transform: [{ translateY: controller.translateY }] }}>
        <FlashList
          {...listProps}
          style={[{ flex: 1 }, listProps.style]}
          onScroll={controller.onScroll}
          onScrollEndDrag={controller.onScrollEndDrag}
          scrollEventThrottle={16}
        />
      </Animated.View>
    </View>
  );
}

function AndroidPullToRefreshFlashList<TItem>({
  refreshing,
  onRefresh,
  refreshTestID,
  onScroll,
  onScrollEndDrag,
  style,
  ...listProps
}: PullToRefreshFlashListProps<TItem>): React.ReactElement {
  return (
    <FlashList
      {...listProps}
      style={[{ flex: 1 }, style]}
      onScroll={onScroll}
      onScrollEndDrag={onScrollEndDrag}
      scrollEventThrottle={16}
      refreshControl={
        <AndroidRefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          {...(refreshTestID === undefined ? {} : { refreshTestID })}
        />
      }
    />
  );
}
