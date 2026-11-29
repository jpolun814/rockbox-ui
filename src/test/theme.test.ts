import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bitmap, cardFonts, cardThemes, nameState, openTheme, saveTheme } from '../core/theme.js';
import { readFont } from '../shared/rbfont.js';
import { cfg, fit, layout, nameProblem, newDesign, overlaps, sbs, wps, type Layout } from '../shared/theme.js';
import { fontFile } from './font-file.js';

const heights = { 'big.fnt': 20, 'small.fnt': 12 };
const design = () => ({
  ...newDesign(heights),
  name: 'Test theme',
  fonts: { large: 'big.fnt', normal: 'big.fnt', small: 'small.fnt', menu: 'small.fnt' },
});

test('reads a font file, solid and antialiased', () => {
  const mono = readFont(fontFile(10, false));
  assert.equal(mono.height, 10);
  const a = mono.glyph(65);
  assert.equal(a.width, 4);
  assert.equal(a.coverage[0], 255);
  assert.equal(a.coverage[1], 0);
  const smooth = readFont(fontFile(10, true)).glyph(65);
  assert.deepEqual([...smooth.coverage.slice(0, 3)], [255, 0, 136]);
});

test('ready-made layouts stay on the screen without overlapping', () => {
  for (const which of ['classic', 'cover', 'text'] as Layout[]) {
    const made = { ...design(), parts: layout(which) };
    assert.deepEqual(overlaps(made, heights), [], which);
    for (const part of made.parts.filter((p) => p.on)) assert.deepEqual(fit(made, part, heights), part, `${which} ${part.kind}`);
  }
});

test('writes theme files', () => {
  const text = wps(design(), heights);
  assert.match(text, /^# Made with Rockbox UI\n/);
  // Fonts are numbered from 2, in the order the pieces first use them.
  assert.match(text, /\n%wd\n%Fl\(2,big\.fnt\)\n%Fl\(3,small\.fnt\)\n/);
  assert.match(text, /\n%V\(12,40,130,130,-\)\n%Vf\(F2F2F2\)\n%Cl\(0,0,130,130,c,c\)\n%\?C<%Cd\|%dr\(0,0,130,130,8C8C96\)>\n/);
  assert.match(text, /\n%V\(154,52,156,20,2\)\n%Vf\(F2F2F2\)\n%s%al%\?it<%it\|%fn>\n/);
  assert.doesNotMatch(text, /%X\(/);
  assert.match(sbs(design(), heights), /%Vi\(m,0,16,320,224,1\)\n%VI\(m\)\n/);
  assert.match(cfg(design()), /\nwps: \/\.rockbox\/wps\/Test theme\.wps\n.*\nline selector text color: 000000\n/s);
  assert.equal(nameProblem('Test theme'), null);
  for (const bad of ['', '../x', 'a.b', ' x', 'x'.repeat(25)]) assert.ok(nameProblem(bad), bad);
});

test('saves to the card, reopens, and leaves other themes alone', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'theme-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const rockbox = join(root, '.rockbox');
  for (const folder of ['fonts', 'themes', 'wps']) await mkdir(join(rockbox, folder), { recursive: true });
  await writeFile(join(rockbox, 'fonts', 'big.fnt'), fontFile(20, false));
  await writeFile(join(rockbox, 'fonts', 'small.fnt'), fontFile(12, false));
  await writeFile(join(rockbox, 'themes', 'Theirs.cfg'), 'wps: -\n');
  assert.deepEqual(await cardFonts(root), heights);

  const picture = bitmap(new Uint8Array(320 * 240 * 4).fill(200));
  assert.equal(picture.length, 54 + 320 * 240 * 3);
  await saveTheme(root, { ...design(), picture: true }, picture);
  assert.deepEqual((await readdir(join(rockbox, 'wps'))).sort(), ['Test theme', 'Test theme.sbs', 'Test theme.wps']);
  assert.deepEqual((await readdir(join(rockbox, 'wps', 'Test theme'))).sort(), ['background.bmp', 'design.json']);
  assert.deepEqual(await cardThemes(root), [{ name: 'Test theme', editable: true }, { name: 'Theirs', editable: false }]);
  const opened = await openTheme(root, 'Test theme');
  assert.equal(opened.design.picture, true);
  assert.equal(opened.picture?.length, picture.length);

  assert.equal(await nameState(root, 'test THEME'), 'replace');
  assert.equal(await nameState(root, 'Theirs'), 'taken');
  assert.equal(await nameState(root, 'New one'), 'free');
  await assert.rejects(saveTheme(root, { ...design(), name: 'theirs' }, null), /already has a theme/);
  assert.equal(await readFile(join(rockbox, 'themes', 'Theirs.cfg'), 'utf8'), 'wps: -\n');
  await assert.rejects(saveTheme(root, { ...design(), name: '..' }, null));
  await assert.rejects(saveTheme(root, { ...design(), fonts: { ...design().fonts, menu: 'gone.fnt' } }, null), /not on the card/);
  // A theme with the name that someone has since rewritten is theirs now.
  await writeFile(join(rockbox, 'wps', 'Test theme.wps'), '%wd\n');
  assert.equal(await nameState(root, 'Test theme'), 'taken');
});
