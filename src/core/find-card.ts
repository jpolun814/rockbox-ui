/** The one place that knows where each system puts removable drives. */
import { readdir, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';

async function mountPoints(): Promise<string[]> {
  if (process.platform === 'win32') {
    // A: and B: are floppy letters; C: is the system drive.
    return Array.from({ length: 23 }, (_, i) => `${String.fromCharCode(68 + i)}:\\`);
  }
  const user = userInfo().username;
  const parents =
    process.platform === 'darwin' ? ['/Volumes'] : [`/media/${user}`, `/run/media/${user}`];
  const found: string[] = [];
  for (const parent of parents) {
    const names = await readdir(parent).catch(() => []);
    found.push(...names.map((name) => join(parent, name)));
  }
  return found;
}

export async function isCard(root: string): Promise<boolean> {
  return stat(join(root, '.rockbox')).then((s) => s.isDirectory(), () => false);
}

export async function findCard(): Promise<string | null> {
  for (const root of await mountPoints()) {
    if (await isCard(root)) return root;
  }
  return null;
}
