import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Walk Codex rollout JSONL files under a sessions root, bounded in depth. */
export function* walkCodexRollouts(root: string, depth = 0): Generator<string> {
  if (depth > 5) return;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      yield* walkCodexRollouts(path, depth + 1);
    } else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
      yield path;
    }
  }
}
