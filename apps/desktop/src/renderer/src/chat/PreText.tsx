import { memo, useMemo } from 'react';
import { splitTextChunks } from '@agentgo/core/text';

/**
 * A `<pre>` whose text is split into chunk children so very large tool output
 * does not become a single giant text node. Concatenated chunks equal the
 * original text exactly (newlines stay in the chunks).
 */
export const PreText = memo(function PreText({
  text,
  className = 'transcript-pre',
  testId,
}: {
  text: string;
  className?: string;
  testId?: string;
}) {
  const chunks = useMemo(() => splitTextChunks(text), [text]);
  if (chunks.length === 1) {
    return (
      <pre className={className} data-testid={testId}>
        {text}
      </pre>
    );
  }
  return (
    <pre className={className} data-testid={testId}>
      {chunks.map((chunk, index) => (
        <span key={index}>{chunk}</span>
      ))}
    </pre>
  );
});
