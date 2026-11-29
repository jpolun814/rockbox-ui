// Has Rockbox's own checker (checkwps) read themes written by this app, covering every
// piece in every layout. Build the app first.
// Usage: node scripts/check-themes.mjs <path to checkwps.erosqnative> <empty folder>
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KINDS, layout, newDesign, sbs, wps } from '../dist/shared/theme.js';

const [checker, folder] = process.argv.slice(2);
if (!checker || !folder) throw new Error('Usage: node scripts/check-themes.mjs <checkwps> <folder>');

// Fonts that come with Rockbox's font pack, with their heights.
const fonts = { '18-Adobe-Helvetica-Bold.fnt': 18, '16-Adobe-Helvetica.fnt': 16, '12-Adobe-Helvetica.fnt': 12 };
const base = {
  ...newDesign(fonts),
  fonts: { large: '18-Adobe-Helvetica-Bold.fnt', normal: '16-Adobe-Helvetica.fnt', small: '12-Adobe-Helvetica.fnt', menu: '16-Adobe-Helvetica.fnt' },
};
const designs = {
  classic: base,
  cover: { ...base, parts: layout('cover') },
  words: { ...base, parts: layout('text') },
  // Every piece at once, in each alignment, with a background picture.
  everything: {
    ...base,
    picture: true,
    pictureInMenus: true,
    parts: KINDS.map((kind, i) => ({
      ...base.parts[i], kind, on: true, x: (i % 2) * 160, y: Math.floor(i / 2) * 28,
      width: 150, height: kind === 'cover' ? 24 : 8, align: ['left', 'center', 'right'][i % 3],
    })),
  },
};

mkdirSync(folder, { recursive: true });
let failed = 0;
for (const [name, design] of Object.entries(designs)) {
  for (const [kind, write] of [['wps', wps], ['sbs', sbs]]) {
    const file = join(folder, `${name}.${kind}`);
    writeFileSync(file, write({ ...design, name }, fonts));
    const result = spawnSync(checker, ['-v', file], { encoding: 'utf8' });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error?.message ?? ''}`.trim();
    const ok = result.status === 0;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}.${kind}\n${output}`);
    // Shown on the run's summary page.
    if (!ok) console.log(`::error title=${name}.${kind}::${output.slice(-900).replaceAll('%', '%25').replaceAll('\n', '%0A')}`);
  }
}

// A checker that passes anything proves nothing: this must be rejected.
const broken = join(folder, 'broken.wps');
writeFileSync(broken, '%wd\n%V(0,0,400,20,-)\n%zz\n');
if (spawnSync(checker, [broken]).status === 0) {
  console.log('::error title=checker::The checker accepted a broken theme.');
  failed++;
}
process.exit(failed ? 1 : 0);
