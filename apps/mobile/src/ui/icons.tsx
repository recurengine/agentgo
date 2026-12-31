import type { ComponentProps } from 'react';
import { Feather } from '@expo/vector-icons';

export type IconName = ComponentProps<typeof Feather>['name'];

export function NavIcon({
  name,
  size = 18,
  color,
  testID,
}: {
  name: IconName;
  size?: number;
  color: string;
  testID?: string;
}): React.ReactElement {
  return <Feather name={name} size={size} color={color} testID={testID} />;
}
