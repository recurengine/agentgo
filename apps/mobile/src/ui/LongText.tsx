import { memo, useMemo } from 'react';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import { splitTextChunks } from '@agentgo/core/text';

/**
 * A Text whose content is split into nested Text children. Nested Text keeps
 * inline layout and newlines unchanged while capping the size of each shaped
 * text node. Chunks concatenate back to the original string.
 */
export const LongText = memo(function LongText({
  text,
  style,
  testID,
}: {
  text: string;
  style?: StyleProp<TextStyle>;
  testID?: string;
}) {
  const chunks = useMemo(() => splitTextChunks(text), [text]);
  return (
    <Text style={style} testID={testID}>
      {chunks.length === 1
        ? text
        : chunks.map((chunk, index) => <Text key={index}>{chunk}</Text>)}
    </Text>
  );
});
