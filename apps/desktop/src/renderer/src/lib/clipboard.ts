export async function writeClipboardText(text: string): Promise<boolean> {
  const bridge = window.agentgo?.writeClipboardText;
  if (typeof bridge === 'function') {
    try {
      return await bridge(text);
    } catch {
      return false;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
