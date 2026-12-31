import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { repoRoot } from './process.js';

export async function captureArtifacts(testName: string, home: string): Promise<string> {
  const safeName = testName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 120);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destination = join(repoRoot, 'test-results', safeName, stamp);
  await mkdir(destination, { recursive: true });
  try {
    await cp(home, join(destination, 'home'), {
      recursive: true,
      filter: (source) => basename(source) !== 'endpoint.json',
    });
  } catch {
    // the temp home may already be cleaned up; keep the redacted endpoint if possible
  }
  try {
    const raw = await readFile(join(home, 'endpoint.json'), 'utf8');
    const endpoint = JSON.parse(raw) as Record<string, unknown>;
    delete endpoint.token;
    await writeFile(
      join(destination, 'endpoint.redacted.json'),
      `${JSON.stringify(endpoint, null, 2)}\n`,
    );
  } catch {
    // endpoint may not exist on early failure
  }
  return destination;
}
