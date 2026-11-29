/** Asks the system to eject the player's drive, so that it can be unplugged safely. */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isCard } from './find-card.js';

interface Command {
  file: string;
  args: string[];
}

/** Null when the folder is not a removable drive of its own. */
export function ejectCommand(
  root: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Command | null {
  if (platform === 'win32') {
    const letter = root.match(/^([a-z]):\\?$/i)?.[1]?.toUpperCase();
    if (!letter || `${letter}:` === (env.SystemDrive ?? 'C:').toUpperCase()) return null;
    // The same "Eject" as in File Explorer. It runs in the background, hence the wait.
    const script =
      `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}:').InvokeVerb('Eject'); ` +
      'Start-Sleep -Seconds 3';
    return {
      file: join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-Command', script],
    };
  }
  if (platform === 'darwin') {
    return /^\/Volumes\/[^/]+\/?$/.test(root) ? { file: 'diskutil', args: ['eject', root] } : null;
  }
  return /^(\/run)?\/media\/[^/]+\/[^/]+\/?$/.test(root) ? { file: 'gio', args: ['mount', '-e', root] } : null;
}

export async function eject(root: string, wait = 10_000): Promise<void> {
  const command = ejectCommand(root);
  if (!command) throw new Error('This folder is not a drive that can be ejected.');
  await promisify(execFile)(command.file, command.args, { timeout: 30_000, windowsHide: true }).catch(() => {});
  // Trust what can be seen rather than what the command reports.
  for (const end = Date.now() + wait; await isCard(root); ) {
    if (Date.now() > end) {
      throw new Error('The drive is still in use. Close anything that is using it and try again.');
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
