/** The app's few remembered choices, kept on the computer. */
import { app } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface Settings {
  /** Where imports are also saved; unset means the system's Music folder. */
  musicFolder?: string;
}

const file = () => join(app.getPath('userData'), 'settings.json');

export async function readSettings(): Promise<Settings> {
  try {
    return JSON.parse(await readFile(file(), 'utf8')) as Settings;
  } catch {
    return {};
  }
}

export async function saveSettings(changes: Settings): Promise<void> {
  await writeFile(file(), JSON.stringify({ ...(await readSettings()), ...changes }, null, 2));
}

export const musicFolder = async (): Promise<string> =>
  (await readSettings()).musicFolder ?? app.getPath('music');
