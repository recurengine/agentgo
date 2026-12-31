import type { ReactElement, ReactNode } from 'react';
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native';
import { useMessages } from './i18n.js';
import { NavIcon } from './icons.js';
import { Spinner } from './spinner.js';
import { useTheme } from './theme.js';

export interface AppBarProps {
  title: string;
  /** 标题下方的一行附加信息（如文件状态、大小与增删行数）。 */
  subtitle?: ReactNode;
  /** 项目名；传入即启用紧凑两行布局，空字符串时保留项目行占位。 */
  project?: string | undefined;
  /** 中间槽位；存在时启用左/中/右三栏等分布局。 */
  center?: ReactNode;
  right?: ReactNode;
  /** 页面网络刷新进行中；在右侧操作前显示不可交互指示。 */
  loading?: boolean;
  onBack?: (() => void) | undefined;
  onLayout?: ((event: LayoutChangeEvent) => void) | undefined;
  /** 长标题的截断方式；默认 tail。 */
  titleEllipsizeMode?: 'head' | 'middle' | 'tail' | 'clip';
  testID?: string;
}

export function AppBar({
  title,
  subtitle,
  project,
  center,
  right,
  loading = false,
  onBack,
  onLayout,
  titleEllipsizeMode,
  testID,
}: AppBarProps): ReactElement {
  const { styles, colors } = useTheme();
  const m = useMessages();
  const centerOwnsLoading = center !== undefined;
  const hasProject = project !== undefined;
  // 带项目名行时指示水平居中显示在项目名所在行，避免覆盖会话标题；否则居中覆盖在 AppBar 上。
  const projectLoading = loading && !centerOwnsLoading && hasProject;
  const centeredLoading = loading && !centerOwnsLoading && !hasProject;
  const rightLoading = loading && centerOwnsLoading;
  const showRight = centerOwnsLoading
    ? rightLoading || right !== undefined
    : right !== undefined;
  const rightContent =
    showRight ? (
      <>
        {rightLoading && (
          <Spinner
            testID="app-bar-loading"
            size={14}
            color={colors.accent}
            accessibilityLabel={m.mobile.ui.refreshing}
          />
        )}
        {right}
      </>
    ) : undefined;
  return (
    <View style={styles.mBar} onLayout={onLayout} testID={testID}>
      {onBack !== undefined && (
        <Pressable
          testID="app-bar-back"
          accessibilityRole="button"
          accessibilityLabel={m.mobile.ui.back}
          style={[styles.mBarButton, styles.mBarBack]}
          onPress={onBack}
        >
          <NavIcon name="chevron-left" size={21} color={colors.text2} />
        </Pressable>
      )}
      <View style={styles.mBarTitleWrap}>
        <View
          style={[
            styles.mBarTitleRow,
            hasProject ? styles.mBarTitleStacked : null,
          ]}
        >
          <Text
            testID="app-bar-title"
            style={[
              styles.mBarTitle,
              hasProject ? styles.mBarTitleCompact : null,
            ]}
            numberOfLines={1}
            {...(titleEllipsizeMode === undefined
              ? {}
              : { ellipsizeMode: titleEllipsizeMode })}
          >
            {title}
          </Text>
          {hasProject && (
            <Text testID="app-bar-project" style={styles.mBarProject} numberOfLines={1}>
              {project}
            </Text>
          )}
        </View>
        {subtitle !== undefined && (
          <View style={styles.mBarSubtitle} testID="app-bar-subtitle">
            {subtitle}
          </View>
        )}
      </View>
      {center !== undefined && <View style={styles.mBarCenter}>{center}</View>}
      {center === undefined ? (
        rightContent !== undefined && (
          <View style={styles.mBarRight} testID="app-bar-right">
            {rightContent}
          </View>
        )
      ) : (
        <View style={styles.mBarRightWrap} testID="app-bar-right">
          {rightContent}
        </View>
      )}
      {projectLoading && (
        <View
          testID="app-bar-loading-project"
          pointerEvents="none"
          style={styles.mBarLoadingProject}
        >
          <Spinner
            testID="app-bar-loading"
            size={12}
            color={colors.accent}
            accessibilityLabel={m.mobile.ui.refreshing}
          />
        </View>
      )}
      {centeredLoading && (
        <View
          testID="app-bar-loading-center"
          pointerEvents="none"
          style={styles.mBarLoadingCenter}
        >
          <Spinner
            testID="app-bar-loading"
            size={14}
            color={colors.accent}
            accessibilityLabel={m.mobile.ui.refreshing}
          />
        </View>
      )}
    </View>
  );
}
