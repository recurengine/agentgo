import { useEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';
import { useMessages } from './i18n.js';
import { NavIcon } from './icons.js';

export interface SpinnerProps {
  size?: number;
  color: string;
  animating?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}

/**
 * 持续旋转的加载图标。使用 Animated 原生驱动匀速旋转，
 * 在 iOS/Android 上都有明确的“转动”效果。
 */
export function Spinner({
  size = 16,
  color,
  animating = true,
  testID,
  accessibilityLabel,
}: SpinnerProps): React.ReactElement {
  const m = useMessages();
  const label = accessibilityLabel ?? m.mobile.files.loadingAria;
  const rotation = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!animating) {
      rotation.stopAnimation();
      rotation.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(rotation, {
        toValue: 1,
        duration: 800,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      rotation.setValue(0);
    };
  }, [animating, rotation]);

  const rotate = rotation.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  return (
    <Animated.View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      style={{
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        transform: [{ rotate }],
      }}
    >
      <NavIcon name="loader" size={size} color={color} />
    </Animated.View>
  );
}
