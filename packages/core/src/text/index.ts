/** Splits long preformatted text into chunks without changing its content. */
export function splitTextChunks(text: string, maxChars = 64 * 1024): string[] {
  if (text.length === 0) return [''];
  const limit = Math.max(1, Math.floor(maxChars));
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(text.length, start + limit);
    if (end === text.length) {
      chunks.push(text.slice(start));
      break;
    }
    // Prefer cutting right after a newline so chunks stay line-aligned;
    // otherwise cut at the budget, which keeps concatenation exact.
    const newline = text.lastIndexOf('\n', end - 1);
    const cut = newline >= start ? newline + 1 : end;
    chunks.push(text.slice(start, cut));
    start = cut;
  }
  return chunks;
}
