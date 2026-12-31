import { useCallback, useEffect, useRef } from 'react';
import {
  Animated,
  Platform,
  RefreshControl,
  ScrollView,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Spinner } from './spinner.js';
import { useMessages } from './i18n.js';
import { useTheme } from './theme.js';

/** 触发刷新需要拉过的距离。 */
const TRIGGER_DISTANCE = 64;
/** 单次下拉的最大位移。 */
const MAX_PULL = 112;
/** 刷新进行时列表停留的距离（与触发距离一致，保证指示器完全显示）。 */
const HOLD_DISTANCE = TRIGGER_DISTANCE;
const SPINNER_SIZE = 18;

export interface PullToRefreshOptions {
  refreshing: boolean;
  /** 拉过阈值后触发；列表会停留在刷新位置，直到 `refreshing` 变回 false。 */
  onRefresh(): void;
  /** 下拉指示器 testID；同时作为无障碍“刷新”动作入口。 */
  refreshTestID?: string;
  onScroll?(event: NativeSyntheticEvent<NativeScrollEvent>): void;
  onScrollEndDrag?(event: NativeSyntheticEvent<NativeScrollEvent>): void;
}

export interface IosPullToRefreshController {
  indicator: React.ReactElement;
  translateY: Animated.Value;
  onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void;
  onScrollEndDrag(event: NativeSyntheticEvent<NativeScrollEvent>): void;
}

/**
 * iOS 下拉刷新的状态与手势逻辑：使用 ScrollView 原生回弹，下拉距离由
 * `contentOffset` 驱动。Android 改用原生 RefreshControl，因为可滚动列表的
 * 原生 ScrollView 会先消费拖拽，JS PanResponder 收不到事件。
 */
export function useIosPullToRefresh({
  refreshing,
  onRefresh,
  refreshTestID,
  onScroll,
  onScrollEndDrag,
}: PullToRefreshOptions): IosPullToRefreshController {
  const { colors } = useTheme();
  const m = useMessages();
  /** 列表内容整体的下移距离（刷新停留时停在 HOLD_DISTANCE）。 */
  const pull = useRef(new Animated.Value(0)).current;
  /** 指示器所在的“内容下移距离”，驱动指示器位置、透明度与缩放。 */
  const indicator = useRef(new Animated.Value(0)).current;
  const pullDistance = useRef(0);
  /** 已触发刷新、等待 `refreshing` 回填期间屏蔽原生回弹带来的位移。 */
  const settling = useRef(false);
  const refreshingRef = useRef(refreshing);
  const onRefreshRef = useRef(onRefresh);
  refreshingRef.current = refreshing;
  onRefreshRef.current = onRefresh;

  const animateTo = useCallback(
    (to: number): void => {
      const config = {
        toValue: to,
        useNativeDriver: true,
        stiffness: 260,
        damping: 28,
        mass: 0.7,
      };
      Animated.spring(pull, config).start();
      Animated.spring(indicator, config).start();
    },
    [indicator, pull],
  );

  const trigger = useCallback((): void => {
    if (refreshingRef.current || settling.current) return;
    settling.current = true;
    animateTo(HOLD_DISTANCE);
    onRefreshRef.current();
  }, [animateTo]);

  useEffect(() => {
    if (refreshing) {
      animateTo(HOLD_DISTANCE);
    } else {
      settling.current = false;
      animateTo(0);
    }
  }, [animateTo, refreshing]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const offsetY = event.nativeEvent.contentOffset.y;
    if (!refreshingRef.current && !settling.current) {
      pullDistance.current = Math.min(MAX_PULL, Math.max(0, -offsetY));
      indicator.setValue(pullDistance.current);
    }
    onScroll?.(event);
  };

  const handleScrollEndDrag = (
    event: NativeSyntheticEvent<NativeScrollEvent>,
  ): void => {
    if (!refreshingRef.current && !settling.current) {
      if (event.nativeEvent.contentOffset.y <= -TRIGGER_DISTANCE) {
        trigger();
      }
    }
    onScrollEndDrag?.(event);
  };

  const progress = indicator.interpolate({
    inputRange: [0, TRIGGER_DISTANCE],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const indicatorScale = indicator.interpolate({
    inputRange: [0, TRIGGER_DISTANCE],
    outputRange: [0.6, 1],
    extrapolate: 'clamp',
  });
  const indicatorOffset = indicator.interpolate({
    inputRange: [0, MAX_PULL],
    outputRange: [-HOLD_DISTANCE, MAX_PULL - HOLD_DISTANCE],
    extrapolate: 'extend',
  });

  const element = (
    <Animated.View
      pointerEvents="none"
      style={[indicatorSlot, { transform: [{ translateY: indicatorOffset }] }]}
    >
      <Animated.View
        testID={refreshTestID}
        accessible
        accessibilityRole="button"
        accessibilityLabel={m.common.refresh}
        onAccessibilityTap={trigger}
        style={{ opacity: progress, transform: [{ scale: indicatorScale }] }}
      >
        <Spinner size={SPINNER_SIZE} color={colors.muted} animating />
      </Animated.View>
    </Animated.View>
  );

  return {
    indicator: element,
    translateY: pull,
    onScroll: handleScroll,
    onScrollEndDrag: handleScrollEndDrag,
  };
}

/**
 * Android 原生下拉刷新。SwipeRefreshLayout 在列表内部处理手势，不依赖
 * JS PanResponder，因此列表内容超过一屏时仍能正常触发。
 *
 * RN 的 Android ScrollView 会 cloneElement(refreshControl)，注入外层布局样式
 * 并把滚动容器作为 children 传入。这里必须透传 style 并继续渲染 children，
 * 否则刷新容器不会铺满视口，列表内容也会被清空。
 */
export function AndroidRefreshControl({
  refreshing,
  onRefresh,
  refreshTestID,
  style,
  children,
}: Pick<PullToRefreshOptions, 'refreshing' | 'onRefresh' | 'refreshTestID'> & {
  /** ScrollView 会把外层布局样式（含铺满视口的 flex）注入 refreshControl，必须透传。 */
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}): React.ReactElement {
  const { colors } = useTheme();
  const m = useMessages();
  return (
    <RefreshControl
      style={style}
      refreshing={refreshing}
      onRefresh={onRefresh}
      colors={[colors.muted]}
      progressBackgroundColor={colors.surface}
      tintColor={colors.muted}
      accessibilityLabel={m.common.refresh}
      {...(refreshTestID === undefined ? {} : { testID: refreshTestID })}
    >
      {children}
    </RefreshControl>
  );
}

export interface PullToRefreshScrollViewProps
  extends Omit<ScrollViewProps, 'bounces' | 'overScrollMode' | 'refreshControl'> {
  refreshing: boolean;
  /** 拉过阈值后触发；列表会停留在刷新位置，直到 `refreshing` 变回 false。 */
  onRefresh(): void;
  /** 下拉指示器 testID；同时作为无障碍“刷新”动作入口。 */
  refreshTestID?: string;
}

/**
 * 跨端下拉刷新：Android 使用原生 RefreshControl；iOS 使用原生回弹 +
 * 自绘指示器，下拉时列表内容跟手一起下移，松手后回弹。
 */
export function PullToRefreshScrollView(
  props: PullToRefreshScrollViewProps,
): React.ReactElement {
  return Platform.OS === 'ios' ? (
    <IosPullToRefreshScrollView {...props} />
  ) : (
    <AndroidPullToRefreshScrollView {...props} />
  );
}

function IosPullToRefreshScrollView({
  refreshing,
  onRefresh,
  refreshTestID,
  children,
  contentContainerStyle,
  style,
  onScroll,
  onScrollEndDrag,
  ...scrollProps
}: PullToRefreshScrollViewProps): React.ReactElement {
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
        <ScrollView
          {...scrollProps}
          style={[{ flex: 1 }, style]}
          contentContainerStyle={contentContainerStyle}
          bounces
          alwaysBounceVertical
          onScroll={controller.onScroll}
          onScrollEndDrag={controller.onScrollEndDrag}
          scrollEventThrottle={16}
        >
          {children}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

function AndroidPullToRefreshScrollView({
  refreshing,
  onRefresh,
  refreshTestID,
  children,
  style,
  ...scrollProps
}: PullToRefreshScrollViewProps): React.ReactElement {
  return (
    <ScrollView
      {...scrollProps}
      style={[{ flex: 1 }, style]}
      overScrollMode="never"
      refreshControl={
        <AndroidRefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          {...(refreshTestID === undefined ? {} : { refreshTestID })}
        />
      }
    >
      {children}
    </ScrollView>
  );
}

const indicatorSlot = {
  position: 'absolute' as const,
  left: 0,
  right: 0,
  top: 0,
  height: HOLD_DISTANCE,
  alignItems: 'center' as const,
  justifyContent: 'center' as const,
} as const;
