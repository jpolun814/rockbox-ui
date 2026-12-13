/** The theme page: arrange the pieces of the player's screen, then save them as a theme. */
import { readFont, textWidth, type RbFont } from '../shared/rbfont.js';
import {
  fit, isText, KINDS, LABELS, layout, LAYOUTS, nameProblem, newDesign, onColor, overlaps, partHeight, SCREEN,
  type Align, type ColorRole, type Design, type FontHeights, type FontRole, type Kind, type Layout, type Part,
} from '../shared/theme.js';
import type { CardTheme, Library, Track } from '../shared/types.js';
import { artUrl, clock } from './player.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => byId<HTMLInputElement>(id);
const select = (id: string) => byId<HTMLSelectElement>(id);

/** The design being worked on survives closing the app. */
const DRAFT = 'themeDraft';
const COLORS = ['background', 'text', 'accent', 'muted'] as const;
const FONTS = ['large', 'normal', 'small', 'menu'] as const;
const MENU = ['Files', 'Database', 'Resume Playback', 'Settings', 'Recording', 'Playlists', 'Plugins', 'System', 'Shortcuts'];

export interface Host {
  library(): Library | null;
  sample(): Track | undefined;
}

const toBase64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export class Designer {
  private readonly canvas = byId<HTMLCanvasElement>('theme-canvas');
  private readonly pen = this.canvas.getContext('2d')!;
  private heights: FontHeights = {};
  private themes: CardTheme[] = [];
  private design: Design | null = null;
  /** The background's pixels, screen-sized RGBA. */
  private picture: Uint8Array | null = null;
  private backdrop: HTMLCanvasElement | null = null;
  private readonly fonts = new Map<string, RbFont | null>();
  private cover: { path: string; image: HTMLImageElement | null } | null = null;
  private history: string[] = [];
  private chosen: Kind | null = null;
  private menus = false;
  /** The card the lists were read from. */
  private root = '';

  constructor(private readonly host: Host) {
    this.wire();
  }

  /** Called whenever the page is on screen; reads the card the first time. */
  async show(): Promise<void> {
    const root = this.host.library()?.root;
    if (!root) return;
    if (root !== this.root) {
      this.root = root;
      this.fonts.clear();
      this.cover = null;
      try {
        ({ themes: this.themes, fonts: this.heights } = await window.card.themes());
      } catch (error) {
        this.root = '';
        return this.say(`Could not read the card's fonts: ${(error as Error).message}`);
      }
      this.restore();
      this.fillLists();
    }
    this.refresh();
  }

  key(event: KeyboardEvent): void {
    const target = event.target as Element;
    if (target.closest('input, select, dialog, #menu')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') return this.undo();
    const step = event.shiftKey ? 10 : 1;
    const by: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const move = by[event.key];
    const part = this.part();
    if (!move || !part || this.menus) return;
    event.preventDefault();
    this.remember();
    this.place(part.kind, { x: part.x + move[0], y: part.y + move[1] });
  }

  /* ---------- The design ---------- */

  private part(): Part | undefined {
    return this.design?.parts.find((p) => p.kind === this.chosen && p.on);
  }

  private restore(): void {
    let design: Design | null = null;
    let picture: Uint8Array | null = null;
    try {
      const saved = JSON.parse(localStorage.getItem(DRAFT) ?? 'null') as { design: Design; picture: string | null } | null;
      design = saved?.design ?? null;
      picture = saved?.picture ? fromBase64(saved.picture) : null;
    } catch {
      design = null;
    }
    this.history = [];
    this.setPicture(picture);
    this.design = this.complete(design ?? newDesign(this.heights));
    this.chosen = 'title';
  }

  /** Makes a design from elsewhere usable on this card: every piece present, every font here. */
  private complete(design: Design): Design {
    const standard = newDesign(this.heights);
    const fonts = { ...standard.fonts, ...design.fonts };
    for (const role of FONTS) if (!(fonts[role] in this.heights)) fonts[role] = standard.fonts[role];
    const parts = KINDS.map((kind) => design.parts?.find((p) => p.kind === kind) ?? { ...standard.parts.find((p) => p.kind === kind)!, on: false });
    return { ...standard, ...design, colors: { ...standard.colors, ...design.colors }, fonts, parts, picture: !!this.picture };
  }

  private keep(): void {
    if (!this.design) return;
    try {
      localStorage.setItem(DRAFT, JSON.stringify({ design: this.design, picture: this.picture && toBase64(this.picture) }));
    } catch {
      // Out of room: the design still works until the app closes.
    }
  }

  /** Notes the design as it is, before changing it. */
  private remember(): void {
    const now = JSON.stringify(this.design);
    if (this.history.at(-1) !== now) this.history.push(now);
    if (this.history.length > 100) this.history.shift();
  }

  private undo(): void {
    const last = this.history.pop();
    if (!last) return;
    this.design = { ...(JSON.parse(last) as Design), picture: !!this.picture };
    this.refresh();
  }

  private change(changes: Partial<Design>): void {
    if (!this.design) return;
    this.design = { ...this.design, ...changes };
    this.refresh();
  }

  private place(kind: Kind, changes: Partial<Part>): void {
    const design = this.design;
    if (!design) return;
    this.change({
      parts: design.parts.map((p) => (p.kind === kind ? fit(design, { ...p, ...changes }, this.heights) : p)),
    });
  }

  private setPicture(pixels: Uint8Array | null): void {
    this.picture = pixels?.length === SCREEN.width * SCREEN.height * 4 ? pixels : null;
    this.backdrop = null;
    if (!this.picture) return;
    const canvas = document.createElement('canvas');
    canvas.width = SCREEN.width;
    canvas.height = SCREEN.height;
    canvas.getContext('2d')!.putImageData(
      new ImageData(new Uint8ClampedArray(this.picture), SCREEN.width, SCREEN.height), 0, 0);
    this.backdrop = canvas;
  }

  /** Fills the screen with a picture, trimming what does not fit. */
  private async pictureFrom(blob: Blob): Promise<Uint8Array> {
    const image = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = SCREEN.width;
    canvas.height = SCREEN.height;
    const pen = canvas.getContext('2d')!;
    const scale = Math.max(SCREEN.width / image.width, SCREEN.height / image.height);
    const [width, height] = [image.width * scale, image.height * scale];
    pen.fillStyle = '#000';
    pen.fillRect(0, 0, SCREEN.width, SCREEN.height);
    pen.drawImage(image, (SCREEN.width - width) / 2, (SCREEN.height - height) / 2, width, height);
    return new Uint8Array(pen.getImageData(0, 0, SCREEN.width, SCREEN.height).data);
  }

  /* ---------- The panel ---------- */

  private wire(): void {
    byId('theme-playing').onclick = () => this.setScreen(false);
    byId('theme-menus').onclick = () => this.setScreen(true);
    byId('theme-undo').onclick = () => this.undo();
    byId('theme-save').onclick = () => void this.save();

    input('theme-name').addEventListener('input', () => this.change({ name: input('theme-name').value }));
    for (const role of COLORS) {
      const field = input(`color-${role}`);
      field.addEventListener('pointerdown', () => this.remember());
      field.addEventListener('input', () => this.change({ colors: { ...this.design!.colors, [role]: field.value } }));
    }
    for (const role of FONTS) {
      const field = select(`font-${role}`);
      field.addEventListener('change', () => {
        this.remember();
        this.change({ fonts: { ...this.design!.fonts, [role]: field.value } });
        // Taller letters may push a piece off the screen.
        for (const p of this.design!.parts) this.place(p.kind, {});
      });
    }

    const layouts = select('theme-layout');
    layouts.append(new Option('Choose a layout…', ''), ...Object.entries(LAYOUTS).map(([value, label]) => new Option(label, value)));
    layouts.addEventListener('change', () => {
      if (!layouts.value || !this.design) return;
      this.remember();
      this.change({ parts: layout(layouts.value as Layout) });
      layouts.value = '';
    });
    select('theme-open').addEventListener('change', () => void this.openSaved(select('theme-open').value));

    byId('theme-picture').onclick = () => input('theme-picture-file').click();
    input('theme-picture-file').addEventListener('change', async () => {
      const file = input('theme-picture-file').files?.[0];
      input('theme-picture-file').value = '';
      if (!file) return;
      try {
        this.setPicture(await this.pictureFrom(file));
        this.change({ picture: true });
      } catch {
        this.say('That picture could not be read.');
      }
    });
    byId('theme-picture-remove').onclick = () => {
      this.setPicture(null);
      this.change({ picture: false });
    };
    input('theme-picture-menus').addEventListener('change', () => {
      this.remember();
      this.change({ pictureInMenus: input('theme-picture-menus').checked });
    });

    const number = (id: string, key: 'x' | 'y' | 'width' | 'height') =>
      input(id).addEventListener('change', () => {
        if (!this.chosen) return;
        this.remember();
        this.place(this.chosen, { [key]: Number(input(id).value) });
      });
    number('part-x', 'x');
    number('part-y', 'y');
    number('part-width', 'width');
    number('part-height', 'height');
    const option = <K extends 'font' | 'color' | 'align'>(id: string, key: K) =>
      select(id).addEventListener('change', () => {
        if (!this.chosen) return;
        this.remember();
        this.place(this.chosen, { [key]: select(id).value as FontRole & ColorRole & Align });
      });
    option('part-font', 'font');
    option('part-color', 'color');
    option('part-align', 'align');

    byId('theme-boxes').addEventListener('pointerdown', (event) => this.drag(event));
  }

  private setScreen(menus: boolean): void {
    this.menus = menus;
    this.refresh();
  }

  private fillLists(): void {
    const names = Object.keys(this.heights);
    for (const role of FONTS) {
      select(`font-${role}`).replaceChildren(...names.map((n) => new Option(`${n.replace(/\.fnt$/i, '')} (${this.heights[n]} px)`, n)));
    }
    const mine = this.themes.filter((t) => t.editable);
    const open = select('theme-open');
    open.replaceChildren(new Option('Open one of your themes…', ''), ...mine.map((t) => new Option(t.name, t.name)));
    open.hidden = !mine.length;
  }

  private async openSaved(name: string): Promise<void> {
    select('theme-open').value = '';
    if (!name) return;
    try {
      const saved = await window.card.openTheme(name);
      this.remember();
      const picture = saved.picture
        ? await this.pictureFrom(new Blob([new Uint8Array(saved.picture)], { type: 'image/bmp' }))
        : null;
      this.setPicture(picture);
      this.design = this.complete(saved.design);
      this.say('');
      this.refresh();
    } catch (error) {
      this.say(`Could not open it: ${(error as Error).message}`);
    }
  }

  private say(message: string): void {
    byId('theme-result').textContent = message;
  }

  private async save(): Promise<void> {
    const design = this.design;
    if (!design || nameProblem(design.name)) return;
    const button = byId<HTMLButtonElement>('theme-save');
    button.disabled = true;
    this.say('Saving…');
    const result = await window.card.saveTheme(design, design.picture ? this.picture : null);
    button.disabled = false;
    if (result.kind === 'saved') {
      ({ themes: this.themes } = await window.card.themes());
      this.fillLists();
      this.refresh();
      this.say(`Saved. On the player, choose Settings, Theme Settings, Browse Theme Files, then "${design.name}".`);
    } else {
      this.say(result.kind === 'failed' ? `Not saved: ${result.message}` : '');
    }
  }

  private refresh(): void {
    const design = this.design;
    if (!design) return;
    this.keep();

    const name = input('theme-name');
    if (name.value !== design.name) name.value = design.name;
    const known = this.themes.find((t) => t.name.toLowerCase() === design.name.toLowerCase());
    const problem = nameProblem(design.name) ??
      (known && !known.editable ? 'The card already has a theme with this name.' : '');
    byId('theme-name-problem').textContent = problem;
    byId<HTMLButtonElement>('theme-save').disabled = !!problem || !this.host.library();
    // The button says when saving will write over a theme made here.
    byId('theme-save').textContent = known?.editable ? 'Replace theme' : 'Save to card';
    byId<HTMLButtonElement>('theme-undo').disabled = !this.history.length;

    for (const role of COLORS) input(`color-${role}`).value = design.colors[role].toLowerCase();
    for (const role of FONTS) select(`font-${role}`).value = design.fonts[role];
    byId('theme-picture-remove').hidden = !design.picture;
    input('theme-picture-menus').checked = design.pictureInMenus;
    input('theme-picture-menus').disabled = !design.picture;
    byId('theme-playing').setAttribute('aria-pressed', String(!this.menus));
    byId('theme-menus').setAttribute('aria-pressed', String(this.menus));

    this.refreshParts(design);
    const clash = overlaps(design, this.heights)[0];
    byId('theme-warning').textContent = !this.menus && clash
      ? `${LABELS[clash[0]]} and ${LABELS[clash[1]].toLowerCase()} overlap, so one will hide part of the other.`
      : '';
    void this.draw();
  }

  private refreshParts(design: Design): void {
    const focused = (document.activeElement as HTMLElement | null)?.dataset.kind;
    byId('theme-parts').replaceChildren(...design.parts.map((part) => {
      const row = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = part.on;
      check.setAttribute('aria-label', `Show ${LABELS[part.kind]}`);
      check.onchange = () => {
        this.remember();
        this.chosen = part.kind;
        this.place(part.kind, { on: check.checked });
      };
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = LABELS[part.kind];
      button.setAttribute('aria-pressed', String(part.on && part.kind === this.chosen));
      button.onclick = () => {
        this.chosen = part.kind;
        this.menus = false;
        if (!part.on) {
          this.remember();
          this.place(part.kind, { on: true });
        } else {
          this.refresh();
        }
      };
      row.append(check, button);
      return row;
    }));

    const part = this.part();
    byId('theme-part').hidden = !part || this.menus;
    if (part) {
      byId('part-name').textContent = LABELS[part.kind];
      input('part-x').value = String(part.x);
      input('part-y').value = String(part.y);
      input('part-width').value = String(part.width);
      input('part-height').value = String(part.height);
      select('part-font').value = part.font;
      select('part-color').value = part.color;
      select('part-align').value = part.align;
      byId('part-height-row').hidden = isText(part.kind);
      byId('part-font-row').hidden = !isText(part.kind);
      byId('part-align-row').hidden = !isText(part.kind);
    }

    // The outlines over the preview, which can be dragged.
    byId('theme-boxes').replaceChildren(...(this.menus ? [] : design.parts.filter((p) => p.on)).map((p) => {
      const box = document.createElement('button');
      box.type = 'button';
      box.className = 'box';
      box.dataset.kind = p.kind;
      box.title = LABELS[p.kind];
      box.setAttribute('aria-label', LABELS[p.kind]);
      box.setAttribute('aria-pressed', String(p.kind === this.chosen));
      Object.assign(box.style, {
        left: `${(p.x / SCREEN.width) * 100}%`,
        top: `${(p.y / SCREEN.height) * 100}%`,
        width: `${(p.width / SCREEN.width) * 100}%`,
        height: `${(partHeight(design, p, this.heights) / SCREEN.height) * 100}%`,
      });
      box.append(document.createElement('i'));
      box.onfocus = () => {
        if (this.chosen === p.kind) return;
        this.chosen = p.kind;
        this.refresh();
      };
      return box;
    }));
    if (focused) byId('theme-boxes').querySelector<HTMLElement>(`[data-kind="${focused}"]`)?.focus();
  }

  private drag(event: PointerEvent): void {
    const target = event.target as HTMLElement;
    const kind = target.closest<HTMLElement>('.box')?.dataset.kind as Kind | undefined;
    const part = this.design?.parts.find((p) => p.kind === kind);
    if (!part || event.button !== 0) return;
    event.preventDefault();
    const resizing = target.tagName === 'I';
    this.chosen = part.kind;
    this.refresh();
    const scale = SCREEN.width / byId('theme-boxes').getBoundingClientRect().width;
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    const move = (to: PointerEvent) => {
      const across = Math.round((to.clientX - start.x) * scale);
      const down = Math.round((to.clientY - start.y) * scale);
      if (!moved && !across && !down) return;
      if (!moved) this.remember();
      moved = true;
      this.place(part.kind, resizing
        ? { width: part.width + across, ...(isText(part.kind) ? {} : { height: part.height + down }) }
        : { x: part.x + across, y: part.y + down });
    };
    const stop = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', stop);
      byId('theme-boxes').querySelector<HTMLElement>(`[data-kind="${part.kind}"]`)?.focus();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', stop);
  }

  /* ---------- The preview ---------- */

  private async font(file: string): Promise<RbFont | null> {
    if (!this.fonts.has(file)) {
      const loaded = await window.card.themeFont(file).then(readFont).catch(() => null);
      this.fonts.set(file, loaded);
    }
    return this.fonts.get(file)!;
  }

  private async coverOf(track: Track | undefined): Promise<HTMLImageElement | null> {
    const path = track?.path ?? '';
    if (this.cover?.path !== path) {
      const image = new Image();
      image.src = path ? `${artUrl(path)}?large` : '';
      const found = path ? await image.decode().then(() => image, () => null) : null;
      this.cover = { path, image: found };
    }
    return this.cover.image;
  }

  private async draw(): Promise<void> {
    const design = this.design!;
    const track = this.host.sample();
    // Everything is read first, so the drawing itself happens in one go.
    const files = [...new Set(Object.values(design.fonts))];
    await Promise.all(files.map((f) => this.font(f)));
    const cover = await this.coverOf(track);
    if (design !== this.design) return;

    this.clear(design, 0, 0, SCREEN.width, SCREEN.height, this.menus ? design.pictureInMenus : true);
    if (this.menus) this.drawMenus(design);
    else this.drawPlaying(design, track, cover);
  }

  /** What Rockbox does before drawing in an area: put the background back. */
  private clear(design: Design, x: number, y: number, width: number, height: number, withPicture: boolean): void {
    if (design.picture && withPicture && this.backdrop) {
      this.pen.drawImage(this.backdrop, x, y, width, height, x, y, width, height);
    } else {
      this.pen.fillStyle = design.colors.background;
      this.pen.fillRect(x, y, width, height);
    }
  }

  private write(font: RbFont, text: string, x: number, y: number, width: number, color: string, align: Align): void {
    const room = width - textWidth(font, text);
    // Text too long for its space starts at the left, where it would scroll from.
    let at = room <= 0 || align === 'left' ? 0 : align === 'right' ? room : Math.floor(room / 2);
    const tint = document.createElement('canvas').getContext('2d')!;
    tint.fillStyle = color;
    tint.fillRect(0, 0, 1, 1);
    const [r, g, b] = tint.getImageData(0, 0, 1, 1).data;
    this.pen.save();
    this.pen.beginPath();
    this.pen.rect(x, y, width, font.height);
    this.pen.clip();
    for (const letter of text) {
      if (at >= width) break;
      const glyph = font.glyph(letter.codePointAt(0)!);
      if (glyph.width) {
        const pixels = new ImageData(glyph.width, font.height);
        for (let i = 0; i < glyph.coverage.length; i++) pixels.data.set([r!, g!, b!, glyph.coverage[i]!], i * 4);
        const stamp = document.createElement('canvas');
        stamp.width = glyph.width;
        stamp.height = font.height;
        stamp.getContext('2d')!.putImageData(pixels, 0, 0);
        this.pen.drawImage(stamp, x + at, y);
      }
      at += glyph.width;
    }
    this.pen.restore();
  }

  private bar(x: number, y: number, width: number, height: number, full: number, color: string): void {
    this.pen.strokeStyle = this.pen.fillStyle = color;
    this.pen.lineWidth = 1;
    if (height > 4) {
      this.pen.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
      this.pen.fillRect(x + 2, y + 2, Math.round((width - 4) * full), height - 4);
    } else {
      this.pen.fillRect(x, y, Math.round(width * full), height);
    }
  }

  private drawPlaying(design: Design, track: Track | undefined, cover: HTMLImageElement | null): void {
    const seconds = track?.duration || 214;
    const played = Math.round(seconds * 0.4);
    const now = new Date();
    const shown: Record<Kind, string> = {
      title: track?.title ?? 'Song title',
      artist: track?.artist ?? 'Artist',
      album: track?.album ?? 'Album',
      year: String(track?.year ?? 2024),
      elapsed: clock(played),
      remaining: `-${clock(seconds - played)}`,
      length: clock(seconds),
      count: '3 of 12',
      battery: '85%',
      clock: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
      status: 'Playing',
      modes: 'Shuffle Repeat',
      next: 'Next: The following song',
      cover: '', progress: '', volume: '',
    };
    for (const raw of design.parts) {
      if (!raw.on) continue;
      const part = fit(design, raw, this.heights);
      const { x, y, width } = part;
      const height = partHeight(design, part, this.heights);
      const color = design.colors[part.color];
      this.clear(design, x, y, width, height, true);
      if (part.kind === 'cover') {
        if (cover) {
          const scale = Math.min(width / cover.naturalWidth, height / cover.naturalHeight);
          const [w, h] = [Math.round(cover.naturalWidth * scale), Math.round(cover.naturalHeight * scale)];
          this.pen.drawImage(cover, x + Math.floor((width - w) / 2), y + Math.floor((height - h) / 2), w, h);
        } else {
          this.pen.fillStyle = design.colors.muted;
          this.pen.fillRect(x, y, width, height);
        }
      } else if (part.kind === 'progress' || part.kind === 'volume') {
        this.bar(x, y, width, height, part.kind === 'progress' ? 0.4 : 0.7, color);
      } else {
        const font = this.fonts.get(design.fonts[part.font]);
        if (font) this.write(font, shown[part.kind], x, y, width, color, part.align);
      }
    }
  }

  private drawMenus(design: Design): void {
    const small = this.fonts.get(design.fonts.small);
    const menu = this.fonts.get(design.fonts.menu);
    const top = (this.heights[design.fonts.small] ?? 16) + 4;
    if (small) {
      this.write(small, 'Rockbox', 6, 2, SCREEN.width - 86, design.colors.accent, 'left');
      this.write(small, '85%', SCREEN.width - 76, 2, 70, design.colors.accent, 'right');
    }
    if (!menu) return;
    for (const [i, item] of MENU.entries()) {
      const y = top + i * menu.height;
      if (y + menu.height > SCREEN.height) break;
      const selected = i === 1;
      if (selected) {
        this.pen.fillStyle = design.colors.accent;
        this.pen.fillRect(0, y, SCREEN.width, menu.height);
      }
      this.write(menu, item, 2, y, SCREEN.width - 4, selected ? onColor(design.colors.accent) : design.colors.text, 'left');
    }
  }
}
