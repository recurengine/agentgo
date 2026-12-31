import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Pressable,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { fillTemplate } from '@agentgo/i18n';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import {
  DOUBLE_TAP_MEDIA_SCALE,
  MIN_MEDIA_SCALE,
  clampMediaScale,
  clampMediaTranslation,
  focalOffset,
  pinchScale,
} from './media-zoom.js';

const DOUBLE_TAP_WINDOW_MS = 280;

interface TouchPoint {
  x: number;
  y: number;
}

interface GestureState {
  mode: 'none' | 'pinch' | 'pan';
  startScale: number;
  startDistance: number;
  startX: number;
  startY: number;
  startTouchX: number;
  startTouchY: number;
}

function touchPoints(event: GestureResponderEvent): TouchPoint[] {
  return event.nativeEvent.touches.map((touch) => ({
    x: touch.locationX,
    y: touch.locationY,
  }));
}

function touchDistance(points: readonly TouchPoint[]): number {
  const [first, second] = points;
  if (first === undefined || second === undefined) return 0;
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function touchMidpoint(points: readonly TouchPoint[]): TouchPoint {
  if (points.length === 0) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (const point of points) {
    x += point.x;
    y += point.y;
  }
  return { x: x / points.length, y: y / points.length };
}

export interface ZoomableImageProps {
  uri: string;
  path: string;
  testID: string;
  onError(): void;
}

/**
 * Image preview surface with system-gallery style gestures: pinch to zoom,
 * double-tap to toggle zoom, drag to pan while zoomed.
 */
export function ZoomableImage({
  uri,
  path,
  testID,
  onError,
}: ZoomableImageProps): React.ReactElement {
  const { styles } = useTheme();
  const m = useMessages();
  const scale = useRef(new Animated.Value(1)).current;
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(0)).current;
  const scaleRef = useRef(1);
  const translateXRef = useRef(0);
  const translateYRef = useRef(0);
  const sizeRef = useRef({ width: 0, height: 0 });
  const lastTapRef = useRef(0);
  const [zoom, setZoom] = useState(1);
  const gestureRef = useRef<GestureState>({
    mode: 'none',
    startScale: 1,
    startDistance: 0,
    startX: 0,
    startY: 0,
    startTouchX: 0,
    startTouchY: 0,
  });

  const applyInline = useCallback(
    (nextScale: number, nextX: number, nextY: number): void => {
      scaleRef.current = nextScale;
      translateXRef.current = nextX;
      translateYRef.current = nextY;
      scale.setValue(nextScale);
      translateX.setValue(nextX);
      translateY.setValue(nextY);
    },
    [scale, translateX, translateY],
  );

  const animateTo = useCallback(
    (nextScale: number, nextX: number, nextY: number): void => {
      scaleRef.current = nextScale;
      translateXRef.current = nextX;
      translateYRef.current = nextY;
      setZoom(nextScale);
      const config = { useNativeDriver: true, speed: 20, bounciness: 0 };
      Animated.parallel([
        Animated.spring(scale, { toValue: nextScale, ...config }),
        Animated.spring(translateX, { toValue: nextX, ...config }),
        Animated.spring(translateY, { toValue: nextY, ...config }),
      ]).start();
    },
    [scale, translateX, translateY],
  );

  const initializeGesture = useCallback((event: GestureResponderEvent): void => {
    const points = touchPoints(event);
    if (points.length >= 2) {
      gestureRef.current = {
        mode: 'pinch',
        startScale: scaleRef.current,
        startDistance: touchDistance(points),
        startX: translateXRef.current,
        startY: translateYRef.current,
        startTouchX: 0,
        startTouchY: 0,
      };
      return;
    }
    const point = points[0];
    if (point === undefined) return;
    gestureRef.current = {
      mode: 'pan',
      startScale: scaleRef.current,
      startDistance: 0,
      startX: translateXRef.current,
      startY: translateYRef.current,
      startTouchX: point.x,
      startTouchY: point.y,
    };
  }, []);

  const settle = useCallback((): void => {
    gestureRef.current.mode = 'none';
    const currentScale = scaleRef.current;
    if (currentScale <= MIN_MEDIA_SCALE + 0.01) {
      animateTo(MIN_MEDIA_SCALE, 0, 0);
      return;
    }
    const { width, height } = sizeRef.current;
    animateTo(
      currentScale,
      clampMediaTranslation(translateXRef.current, currentScale, width),
      clampMediaTranslation(translateYRef.current, currentScale, height),
    );
  }, [animateTo]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: (event) => event.nativeEvent.touches.length >= 2,
        onStartShouldSetPanResponderCapture: (event) =>
          event.nativeEvent.touches.length >= 2,
        onMoveShouldSetPanResponder: (event) => {
          const touches = event.nativeEvent.touches;
          return (
            touches.length >= 2 ||
            (touches.length === 1 && scaleRef.current > MIN_MEDIA_SCALE + 0.01)
          );
        },
        onMoveShouldSetPanResponderCapture: (event) => {
          const touches = event.nativeEvent.touches;
          return (
            touches.length >= 2 ||
            (touches.length === 1 && scaleRef.current > MIN_MEDIA_SCALE + 0.01)
          );
        },
        onPanResponderGrant: initializeGesture,
        onPanResponderMove: (event) => {
          const points = touchPoints(event);
          if (points.length >= 2) {
            if (gestureRef.current.mode !== 'pinch') initializeGesture(event);
            const gesture = gestureRef.current;
            const nextScale = pinchScale(
              gesture.startScale,
              gesture.startDistance,
              touchDistance(points),
            );
            const midpoint = touchMidpoint(points);
            const { width, height } = sizeRef.current;
            applyInline(
              nextScale,
              clampMediaTranslation(
                focalOffset(
                  midpoint.x - width / 2,
                  gesture.startX,
                  gesture.startScale,
                  nextScale,
                ),
                nextScale,
                width,
              ),
              clampMediaTranslation(
                focalOffset(
                  midpoint.y - height / 2,
                  gesture.startY,
                  gesture.startScale,
                  nextScale,
                ),
                nextScale,
                height,
              ),
            );
            return;
          }
          const point = points[0];
          if (point === undefined || scaleRef.current <= MIN_MEDIA_SCALE + 0.01) return;
          if (gestureRef.current.mode !== 'pan') initializeGesture(event);
          const gesture = gestureRef.current;
          const { width, height } = sizeRef.current;
          applyInline(
            scaleRef.current,
            clampMediaTranslation(
              gesture.startX + point.x - gesture.startTouchX,
              scaleRef.current,
              width,
            ),
            clampMediaTranslation(
              gesture.startY + point.y - gesture.startTouchY,
              scaleRef.current,
              height,
            ),
          );
        },
        onPanResponderRelease: settle,
        onPanResponderTerminate: settle,
        onPanResponderTerminationRequest: () => false,
      }),
    [applyInline, initializeGesture, settle],
  );

  const handleLayout = useCallback((event: LayoutChangeEvent): void => {
    sizeRef.current = {
      width: event.nativeEvent.layout.width,
      height: event.nativeEvent.layout.height,
    };
  }, []);

  const handlePress = useCallback(
    (event: GestureResponderEvent): void => {
      const now = Date.now();
      if (now - lastTapRef.current > DOUBLE_TAP_WINDOW_MS) {
        lastTapRef.current = now;
        return;
      }
      lastTapRef.current = 0;
      if (scaleRef.current > MIN_MEDIA_SCALE + 0.01) {
        animateTo(MIN_MEDIA_SCALE, 0, 0);
        return;
      }
      const { width, height } = sizeRef.current;
      const locationX = event.nativeEvent.locationX;
      const locationY = event.nativeEvent.locationY;
      const nextScale = clampMediaScale(DOUBLE_TAP_MEDIA_SCALE);
      animateTo(
        nextScale,
        clampMediaTranslation(
          focalOffset(
            (Number.isFinite(locationX) ? locationX : width / 2) - width / 2,
            0,
            MIN_MEDIA_SCALE,
            nextScale,
          ),
          nextScale,
          width,
        ),
        clampMediaTranslation(
          focalOffset(
            (Number.isFinite(locationY) ? locationY : height / 2) - height / 2,
            0,
            MIN_MEDIA_SCALE,
            nextScale,
          ),
          nextScale,
          height,
        ),
      );
    },
    [animateTo],
  );

  useEffect(() => {
    scaleRef.current = 1;
    translateXRef.current = 0;
    translateYRef.current = 0;
    scale.setValue(1);
    translateX.setValue(0);
    translateY.setValue(0);
    setZoom(1);
    lastTapRef.current = 0;
  }, [uri, scale, translateX, translateY]);

  return (
    <View
      style={styles.previewImageStage}
      onLayout={handleLayout}
      {...panResponder.panHandlers}
    >
      <Pressable
        testID={`${testID}-gesture`}
        style={styles.previewImageSurface}
        accessibilityRole="imagebutton"
        accessibilityLabel={fillTemplate(m.mobile.files.imagePreviewAria, { path })}
        accessibilityHint={m.mobile.files.imagePreviewHint}
        accessibilityValue={{ min: 1, max: 4, now: Math.round(zoom * 100) / 100 }}
        onPress={handlePress}
      >
        <Animated.Image
          testID={testID}
          source={{ uri }}
          resizeMode="contain"
          onError={onError}
          style={[
            styles.previewImage,
            { transform: [{ translateX }, { translateY }, { scale }] },
          ]}
        />
      </Pressable>
    </View>
  );
}
