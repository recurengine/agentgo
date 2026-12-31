import type { ReactNode } from 'react';
import { AppBar } from '../../ui/AppBar.js';

export interface TabAppBarProps {
  title: string;
  right?: ReactNode;
  loading?: boolean;
}

/** 一级页面共享 AppBar：左标题、右页面操作，网络刷新指示居中显示。 */
export function TabAppBar({
  title,
  right,
  loading = false,
}: TabAppBarProps): React.ReactElement {
  return (
    <AppBar
      title={title}
      loading={loading}
      {...(right === undefined ? {} : { right })}
      testID="tab-app-bar"
    />
  );
}
