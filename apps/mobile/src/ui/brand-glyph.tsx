import Svg, { Path } from 'react-native-svg';

import type { BrandIcon } from '@agentgo/core/presentation';

/** Render an official brand glyph from the shared 24×24 path data. */
export function BrandGlyph({
  icon,
  size,
  color,
}: {
  icon: BrandIcon;
  size: number;
  color: string;
}): React.ReactElement {
  return (
    <Svg
      width={size}
      height={size}
      viewBox={icon.viewBox}
      accessible={false}
      testID={`brand-glyph-${icon.key}`}
    >
      {icon.paths.map((path, index) => (
        <Path
          // Path order is stable in the generated data.
          key={index}
          d={path.d}
          fill={color}
          {...(path.fillRule === undefined ? {} : { fillRule: path.fillRule })}
          {...(path.clipRule === undefined ? {} : { clipRule: path.clipRule })}
          {...(path.opacity === undefined ? {} : { opacity: path.opacity })}
          {...(path.fillOpacity === undefined ? {} : { fillOpacity: path.fillOpacity })}
        />
      ))}
    </Svg>
  );
}
