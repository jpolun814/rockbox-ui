/**
 * Themes on a card. Writes only inside .rockbox/themes and .rockbox/wps, and
 * never over a theme that was not made here.
 */
import { mkdir, open, readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fontHeight } from '../shared/rbfont.js';
import type { CardTheme, SavedTheme } from '../shared/types.js';
import {
  cfg, KINDS, MARKER, nameProblem, sbs, SCREEN, usableFont, wps,
  type Design, type FontHeights,
} from '../shared/theme.js';

const themes = (root: string) => join(root, '.rockbox', 'themes');
const skins = (root: string) => join(root, '.rockbox', 'wps');
const fontFolder = (root: string) => join(root, '.rockbox', 'fonts');

const list = (folder: string): Promise<string[]> => readdir(folder).catch(() => []);

/** Every usable font on the card, with its height in pixels. */
export async function cardFonts(root: string): Promise<FontHeights> {
  const heights: Record<string, number> = {};
  for (const file of (await list(fontFolder(root))).filter(usableFont).sort()) {
    const handle = await open(join(fontFolder(root), file), 'r').catch(() => null);
    if (!handle) continue;
    try {
      const head = new Uint8Array(36);
      await handle.read(head, 0, 36, 0);
      const height = fontHeight(head);
      if (height) heights[file] = height;
    } finally {
      await handle.close();
    }
  }
  return heights;
}

export async function fontBytes(root: string, file: string): Promise<Uint8Array> {
  // Only a font that is really in the folder, so a name cannot reach anywhere else.
  if (!(await list(fontFolder(root))).includes(file) || !usableFont(file)) throw new Error('No such font.');
  return readFile(join(fontFolder(root), file));
}

const designFile = (root: string, name: string) => join(skins(root), name, 'design.json');

export async function cardThemes(root: string): Promise<CardTheme[]> {
  const names = (await list(themes(root))).filter((f) => /\.cfg$/i.test(f)).map((f) => f.slice(0, -4));
  const found: CardTheme[] = [];
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    const editable = !!(await readFile(designFile(root, name)).catch(() => null));
    found.push({ name, editable });
  }
  return found;
}

export async function openTheme(root: string, name: string): Promise<SavedTheme> {
  if (nameProblem(name)) throw new Error('That theme was not made here.');
  const design = JSON.parse(await readFile(designFile(root, name), 'utf8')) as Design;
  const picture = design.picture ? await readFile(join(skins(root), name, 'background.bmp')).catch(() => null) : null;
  return { design: { ...design, name, picture: !!picture }, picture };
}

/** Why a theme cannot be saved under this name, or null. "replace" means one made here has it. */
export async function nameState(root: string, name: string): Promise<'free' | 'replace' | 'taken'> {
  const wanted = name.toLowerCase();
  const files = [
    ...(await list(themes(root))).map((f) => join(themes(root), f)),
    ...(await list(skins(root))).map((f) => join(skins(root), f)),
  ].filter((path) => {
    const file = path.slice(path.lastIndexOf(path.includes('\\') ? '\\' : '/') + 1).toLowerCase();
    return file === wanted || [`${wanted}.cfg`, `${wanted}.wps`, `${wanted}.sbs`, `${wanted}.fms`].includes(file);
  });
  if (!files.length) return 'free';
  // Made here means every file with the name says so, and the design is there to prove it.
  // The card ignores the case of names; not every disk does, so use the folder's own spelling.
  const own = (await list(skins(root))).find((f) => f.toLowerCase() === wanted) ?? name;
  if (!(await readFile(designFile(root, own)).catch(() => null))) return 'taken';
  for (const path of files) {
    if (!/\.(cfg|wps|sbs|fms)$/i.test(path)) continue;
    if (!(await readFile(path, 'utf8')).startsWith(MARKER)) return 'taken';
  }
  return 'replace';
}

/** A 24-bit bitmap from screen-sized RGBA pixels, the kind Rockbox reads. */
export function bitmap(rgba: Uint8Array, width = SCREEN.width, height = SCREEN.height): Uint8Array {
  if (rgba.length !== width * height * 4) throw new Error('The picture is not the size of the screen.');
  const row = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * height);
  out.write('BM');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(row * height, 34);
  for (let y = 0; y < height; y++) {
    // Bitmaps are stored bottom row first, blue before red.
    const line = 54 + (height - 1 - y) * row;
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      out[line + x * 3] = rgba[from + 2]!;
      out[line + x * 3 + 1] = rgba[from + 1]!;
      out[line + x * 3 + 2] = rgba[from]!;
    }
  }
  return out;
}

/** Writes beside the file and then renames, so a pulled card never holds half a file. */
async function write(path: string, data: string | Uint8Array): Promise<void> {
  const temporary = `${path}.rockbox-ui-saving`;
  const handle = await open(temporary, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
}

function checkShape(design: Design, fonts: FontHeights): void {
  const problem = nameProblem(design.name);
  if (problem) throw new Error(problem);
  for (const file of Object.values(design.fonts)) {
    if (!(file in fonts)) throw new Error(`The font ${file} is not on the card.`);
  }
  for (const part of design.parts) {
    if (!KINDS.includes(part.kind) || ![part.x, part.y, part.width, part.height].every(Number.isFinite)) {
      throw new Error('The design is damaged.');
    }
  }
}

/**
 * Saves a theme. `picture` is a ready-made bitmap, needed when the design uses one.
 * The settings file is written last, so a theme is only offered once it is whole.
 */
export async function saveTheme(root: string, design: Design, picture: Uint8Array | null): Promise<void> {
  const fonts = await cardFonts(root);
  checkShape(design, fonts);
  if (design.picture && !picture) throw new Error('Choose the background picture again.');
  if ((await nameState(root, design.name)) === 'taken') {
    throw new Error(`The card already has a theme called "${design.name}". Choose another name.`);
  }
  // Worked out first, so that a bad colour stops everything before anything is written.
  const files = { wps: wps(design, fonts), sbs: sbs(design, fonts), cfg: cfg(design) };
  const folder = join(skins(root), design.name);
  await mkdir(folder, { recursive: true });
  await mkdir(themes(root), { recursive: true });
  if (design.picture) await write(join(folder, 'background.bmp'), picture!);
  await write(designFile(root, design.name), `${JSON.stringify(design, null, 2)}\n`);
  await write(join(skins(root), `${design.name}.wps`), files.wps);
  await write(join(skins(root), `${design.name}.sbs`), files.sbs);
  await write(join(themes(root), `${design.name}.cfg`), files.cfg);
}
