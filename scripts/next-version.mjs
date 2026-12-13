// The number for a new release, counted up from the newest one already tagged.
// Usage: node scripts/next-version.mjs <patch|minor|major>
import { execFileSync } from 'node:child_process';

const kind = ['major', 'minor', 'patch'].indexOf(process.argv[2]);
if (kind < 0) throw new Error('Say patch, minor or major.');

const tags = execFileSync('git', ['ls-remote', '--tags', 'origin'], { encoding: 'utf8' });
const released = [...tags.matchAll(/refs\/tags\/v(\d+)\.(\d+)\.(\d+)$/gm)]
  .map((found) => found.slice(1).map(Number))
  .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
// Never guessed: starting again from nothing could repeat a number.
if (!released.length) throw new Error('No released versions were found.');

const next = released.at(-1).map((part, at) => (at < kind ? part : at === kind ? part + 1 : 0));
console.log(next.join('.'));
