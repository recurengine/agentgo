import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Animated,
  Easing,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from './theme.js';

/** 手势可起始的左侧宽度：Android 系统返回手势占用外侧 inset，带宽取大一些。 */
export const SWIPE_BACK_EDGE_WIDTH = Platform.OS === 'android' ? 40 : 20;
/** 判定为横向滑动所需的最小位移。 */
export const SWIPE_BACK_ACTIVATE_DISTANCE = 10;
/** 直接返回所需的屏宽比例。 */
export const SWIPE_BACK_COMPLETE_RATIO = 1 / 3;
/** 快速甩动的速度阈值（dp/ms）。 */
export const SWIPE_BACK_FLICK_VELOCITY = 0.5;
/** 快速甩动的最小位移，避免轻点误触发。 */
export const SWIPE_BACK_FLICK_MIN_DISTANCE = 24;
/** 计算甩动速度时保留的最近采样窗口（ms）。 */
const VELOCITY_WINDOW_MS = 100;
/** 松手确认返回后，页面滑出到完全露出下层页面的时长（ms）。 */
const COMPLETE_DURATION_MS = 180;
/** 换页后、露出新页面前的等待时长，让新页面完成缓存渲染（ms）。 */
const COMPLETE_HOLD_MS = 120;

export interface SwipeVelocitySample {
  x: number;
  time: number;
}

/** 按下位置是否落在可起始手势的左缘窄条内（已扣除安全区偏移）。 */
export function isSwipeBackEdgeStart(
  pageX: number,
  edgeStartLimit: number,
): boolean {
  return Number.isFinite(pageX) && pageX >= 0 && pageX <= edgeStartLimit;
}

/** 页面跟手位移：只允许向右，且不超过容器宽度。 */
export function swipeBackTranslation(distance: number, width: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return 0;
  return Math.min(distance, width);
}

/** 由最近采样估算水平速度（dp/ms）。 */
export function swipeBackVelocity(
  samples: readonly SwipeVelocitySample[],
): number {
  if (samples.length < 2) return 0;
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first === undefined || last === undefined) return 0;
  const elapsed = last.time - first.time;
  if (!Number.isFinite(elapsed) || elapsed <= 0) return 0;
  return (last.x - first.x) / elapsed;
}

/** 松手时是否返回上一级：过屏宽阈值，或足够距离的快速甩动。 */
export function shouldCompleteSwipeBack(
  distance: number,
  velocity: number,
  width: number,
): boolean {
  if (!Number.isFinite(distance) || distance <= 0) return false;
  if (distance >= width * SWIPE_BACK_COMPLETE_RATIO) return true;
  return (
    distance >= SWIPE_BACK_FLICK_MIN_DISTANCE &&
    Number.isFinite(velocity) &&
    velocity >= SWIPE_BACK_FLICK_VELOCITY
  );
}

interface GestureStart {
  pageX: number;
  pageY: number;
  time: number;
}

export interface SwipeBackProps {
  enabled: boolean;
  onBack(): void;
  /** 手势进行状态变化；Android 用于在拖动期间屏蔽系统返回。 */
  onActiveChange?(active: boolean): void;
  /** 覆盖默认的左缘起始宽度。 */
  edgeWidth?: number;
  /** 是否让页面跟手位移；关闭时只按手指位移判定，不移动页面。 */
  follow?: boolean | (() => boolean);
  /** 面板下方展示的返回目标页面；拖动时随面板右移露出。 */
  underlay?: ReactNode;
  testID?: string;
  children: ReactNode;
}

/**
 * 左缘右滑返回容器：按下只记录起点，横向移动超过阈值后才接管 responder，
 * 因此左缘的点击与纵向滚动保持原行为。页面跟手右移，松手按阈值返回或回弹。
 */
export function SwipeBack({
  enabled,
  onBack,
  onActiveChange,
  edgeWidth = SWIPE_BACK_EDGE_WIDTH,
  follow = true,
  underlay,
  testID = 'swipe-back',
  children,
}: SwipeBackProps): ReactElement {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [offset] = useState(() => new Animated.Value(0));
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const followRef = useRef(follow);
  followRef.current = follow;
  const shouldFollow = (): boolean =>
    typeof followRef.current === 'function' ? followRef.current() : followRef.current;
  const edgeWidthRef = useRef(edgeWidth);
  edgeWidthRef.current = edgeWidth;
  const insetsRef = useRef(insets);
  insetsRef.current = insets;
  const callbacksRef = useRef({ onBack, onActiveChange });
  callbacksRef.current = { onBack, onActiveChange };
  const widthRef = useRef(0);
  widthRef.current =
    measuredWidth ?? Math.max(0, window.width - insets.left - insets.right);

  const startRef = useRef<GestureStart | null>(null);
  const trackingRef = useRef(false);
  const animatingRef = useRef(false);
  const activeRef = useRef(false);
  const gestureSeqRef = useRef(0);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const samplesRef = useRef<SwipeVelocitySample[]>([]);

  const notifyActive = useCallback((active: boolean): void => {
    activeRef.current = active;
    callbacksRef.current.onActiveChange?.(active);
  }, []);

  const clearHoldTimer = useCallback((): void => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  /**
   * 回弹到原位；`notifyOnSettle` 为真时在动画自然结束后才结束手势状态，
   * 保证回弹过程中下方页面仍然可见（否则会露出空白背景）。
   */
  const springBack = useCallback(
    (notifyOnSettle: boolean): void => {
      const seq = gestureSeqRef.current;
      Animated.spring(offset, {
        toValue: 0,
        useNativeDriver: false,
        stiffness: 300,
        damping: 32,
        mass: 0.6,
        overshootClamping: true,
      }).start(() => {
        if (notifyOnSettle && gestureSeqRef.current === seq) {
          notifyActive(false);
        }
      });
    },
    [notifyActive, offset],
  );

  const stopTracking = useCallback((): void => {
    trackingRef.current = false;
    startRef.current = null;
    samplesRef.current = [];
  }, []);

  const handleStartCapture = (event: GestureResponderEvent): boolean => {
    const touches = event.nativeEvent.touches;
    if (!enabledRef.current || animatingRef.current || touches.length !== 1) {
      startRef.current = null;
      return false;
    }
    const pageX = event.nativeEvent.pageX - insetsRef.current.left;
    if (!isSwipeBackEdgeStart(pageX, edgeWidthRef.current)) {
      startRef.current = null;
      return false;
    }
    startRef.current = {
      pageX,
      pageY: event.nativeEvent.pageY - insetsRef.current.top,
      time: event.nativeEvent.timestamp,
    };
    return false;
  };

  const handleMoveCapture = (event: GestureResponderEvent): boolean => {
    const start = startRef.current;
    if (!enabledRef.current || start === null) return false;
    if (event.nativeEvent.touches.length !== 1) {
      startRef.current = null;
      return false;
    }
    const dx = event.nativeEvent.pageX - insetsRef.current.left - start.pageX;
    const dy = event.nativeEvent.pageY - insetsRef.current.top - start.pageY;
    return dx > SWIPE_BACK_ACTIVATE_DISTANCE && dx > Math.abs(dy);
  };

  const handleGrant = (event: GestureResponderEvent): void => {
    const start = startRef.current;
    if (start === null) return;
    gestureSeqRef.current += 1;
    trackingRef.current = true;
    const pageX = event.nativeEvent.pageX - insetsRef.current.left;
    const time = event.nativeEvent.timestamp;
    samplesRef.current = [{ x: pageX, time }];
    notifyActive(true);
  };

  const handleMove = (event: GestureResponderEvent): void => {
    if (!trackingRef.current) return;
    const start = startRef.current;
    if (start === null) return;
    if (event.nativeEvent.touches.length !== 1) {
      stopTracking();
      springBack(true);
      return;
    }
    const pageX = event.nativeEvent.pageX - insetsRef.current.left;
    const time = event.nativeEvent.timestamp;
    const samples = samplesRef.current;
    samples.push({ x: pageX, time });
    while (samples.length > 2) {
      const first = samples[0];
      if (first === undefined || !(time - first.time > VELOCITY_WINDOW_MS)) break;
      samples.shift();
    }
    offset.setValue(
      shouldFollow()
        ? swipeBackTranslation(pageX - start.pageX, widthRef.current)
        : 0,
    );
  };

  const handleRelease = (event: GestureResponderEvent): void => {
    if (!trackingRef.current) return;
    const start = startRef.current;
    const pageX = event.nativeEvent.pageX - insetsRef.current.left;
    const distance = start === null ? 0 : pageX - start.pageX;
    const velocity = swipeBackVelocity(samplesRef.current);
    const complete =
      enabledRef.current &&
      shouldCompleteSwipeBack(distance, velocity, widthRef.current);
    trackingRef.current = false;
    startRef.current = null;
    samplesRef.current = [];
    if (!complete) {
      springBack(true);
      return;
    }
    if (!shouldFollow()) {
      // 内层返回不位移页面，直接关闭，避免露出空白背景。
      notifyActive(false);
      callbacksRef.current.onBack();
      return;
    }
    // 先把页面滑出、完整露出下层页面，再在屏幕外换页并等待新页面从缓存渲染，
    // 最后才复位露出新页面。这样松手瞬间不会出现「回位 + 换页」同时发生的闪动。
    animatingRef.current = true;
    Animated.timing(offset, {
      toValue: widthRef.current,
      duration: COMPLETE_DURATION_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (!finished) {
        animatingRef.current = false;
        return;
      }
      callbacksRef.current.onBack();
      clearHoldTimer();
      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null;
        animatingRef.current = false;
        offset.setValue(0);
        notifyActive(false);
      }, COMPLETE_HOLD_MS);
    });
  };

  const handleTerminate = (): void => {
    if (!trackingRef.current) return;
    stopTracking();
    springBack(true);
  };

  const handleReject = (): void => {
    startRef.current = null;
  };

  const handleTerminationRequest = (): boolean => false;

  const handleLayout = (event: LayoutChangeEvent): void => {
    const width = event.nativeEvent.layout.width;
    if (width > 0) setMeasuredWidth(width);
  };

  useEffect(() => {
    return () => {
      offset.stopAnimation();
      animatingRef.current = false;
      clearHoldTimer();
      if (activeRef.current) {
        activeRef.current = false;
        trackingRef.current = false;
        callbacksRef.current.onActiveChange?.(false);
      }
    };
  }, [clearHoldTimer, offset]);

  return (
    <View
      style={[styles.root, { backgroundColor: colors.bg }]}
      testID={testID}
      onLayout={handleLayout}
      onStartShouldSetResponderCapture={handleStartCapture}
      onMoveShouldSetResponderCapture={handleMoveCapture}
      onResponderGrant={handleGrant}
      onResponderMove={handleMove}
      onResponderRelease={handleRelease}
      onResponderTerminate={handleTerminate}
      onResponderReject={handleReject}
      onResponderTerminationRequest={handleTerminationRequest}
    >
      {underlay !== undefined && (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {underlay}
        </View>
      )}
      <Animated.View
        testID={`${testID}-panel`}
        style={[
          styles.panel,
          panelShadow,
          { backgroundColor: colors.bg, transform: [{ translateX: offset }] },
        ]}
      >
        {children}
      </Animated.View>
    </View>
  );
}

const panelShadow: ViewStyle | null =
  Platform.OS === 'ios'
    ? {
        shadowColor: '#000000',
        shadowOpacity: 0.12,
        shadowRadius: 10,
        shadowOffset: { width: -3, height: 0 },
      }
    : null;

const styles = StyleSheet.create({
  root: { flex: 1, overflow: 'hidden' },
  panel: { flex: 1 },
});
