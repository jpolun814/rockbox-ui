// tsc only emits TypeScript output; the page and its styles are copied alongside it.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist/renderer', { recursive: true });
for (const file of ['index.html', 'styles.css', 'default-cover.svg']) {
  copyFileSync(`src/renderer/${file}`, `dist/renderer/${file}`);
}
