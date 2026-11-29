/**
 * A theme as it is designed here, and the Rockbox files written from it. Only
 * a small, checked part of Rockbox's theme language is written (Rockbox 4.0).
 */

export const SCREEN = { width: 320, height: 240 };

export type FontRole = 'large' | 'normal' | 'small';
export type ColorRole = 'text' | 'accent' | 'muted';
export type Align = 'left' | 'center' | 'right';

export const KINDS = [
  'cover', 'title', 'artist', 'album', 'year', 'progress', 'elapsed', 'remaining', 'length',
  'count', 'volume', 'battery', 'clock', 'status', 'modes', 'next',
] as const;
export type Kind = (typeof KINDS)[number];

export const LABELS: Record<Kind, string> = {
  cover: 'Album cover', title: 'Song title', artist: 'Artist', album: 'Album', year: 'Year',
  progress: 'Progress bar', elapsed: 'Time played', remaining: 'Time left', length: 'Song length',
  count: 'Position in list', volume: 'Volume bar', battery: 'Battery', clock: 'Clock',
  status: 'Playing or paused', modes: 'Shuffle and repeat', next: 'Next song',
};

/** Pictures and bars have a height of their own; text is as tall as its font. */
export const isText = (kind: Kind): boolean => kind !== 'cover' && kind !== 'progress' && kind !== 'volume';

export interface Part {
  kind: Kind;
  on: boolean;
  x: number;
  y: number;
  width: number;
  /** Used by the cover and the bars; text takes its font's height. */
  height: number;
  font: FontRole;
  color: ColorRole;
  align: Align;
}

export interface Design {
  name: string;
  colors: { background: string; text: string; accent: string; muted: string };
  /** Font file names in the card's .rockbox/fonts folder. */
  fonts: { large: string; normal: string; small: string; menu: string };
  /** Whether a background picture is used. */
  picture: boolean;
  /** Whether the menus show the picture too. */
  pictureInMenus: boolean;
  parts: Part[];
}

export type FontHeights = Readonly<Record<string, number>>;

export const MARKER = '# Made with Rockbox UI';

export function nameProblem(name: string): string | null {
  if (!name.trim()) return 'Type a name for the theme.';
  if (!/^[A-Za-z0-9 _-]+$/.test(name)) return 'Use only letters, numbers, spaces, - and _.';
  if (name !== name.trim()) return 'The name cannot start or end with a space.';
  if (name.length > 24) return 'Use at most 24 characters.';
  return null;
}

/** Fonts whose names would be read as theme code are not offered. */
export const usableFont = (file: string): boolean => /\.fnt$/i.test(file) && !/[%|<>(),;#]/.test(file);

export const partHeight = (design: Design, part: Part, heights: FontHeights): number =>
  isText(part.kind) ? (heights[design.fonts[part.font]] ?? 16) : part.height;

/** Keeps a part wholly on the screen; Rockbox rejects a theme with one hanging off it. */
export function fit(design: Design, part: Part, heights: FontHeights): Part {
  const limit = (n: number, low: number, high: number) => Math.round(Math.min(high, Math.max(low, n || 0)));
  const width = limit(part.width, 8, SCREEN.width);
  const height = isText(part.kind) ? part.height : limit(part.height, 2, SCREEN.height);
  const tall = Math.min(SCREEN.height, partHeight(design, { ...part, height }, heights));
  return { ...part, width, height, x: limit(part.x, 0, SCREEN.width - width), y: limit(part.y, 0, SCREEN.height - tall) };
}

/** Pairs of parts that share screen space. Rockbox draws one over the other, wiping it out. */
export function overlaps(design: Design, heights: FontHeights): [Kind, Kind][] {
  const shown = design.parts.filter((p) => p.on);
  const found: [Kind, Kind][] = [];
  for (const [i, a] of shown.entries()) {
    for (const b of shown.slice(i + 1)) {
      if (a.x < b.x + b.width && b.x < a.x + a.width &&
          a.y < b.y + partHeight(design, b, heights) && b.y < a.y + partHeight(design, a, heights)) {
        found.push([a.kind, b.kind]);
      }
    }
  }
  return found;
}

const hex = (color: string): string => {
  const found = /^#?([0-9a-f]{6})$/i.exec(color);
  if (!found) throw new Error(`Not a colour: ${color}`);
  return found[1]!.toUpperCase();
};

/** Black or white, whichever reads better on the colour. */
export function onColor(color: string): string {
  const value = parseInt(hex(color), 16);
  const light = 0.299 * (value >> 16) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255);
  return light > 140 ? '#000000' : '#FFFFFF';
}

const ALIGN: Record<Align, string> = { left: '%al', center: '%ac', right: '%ar' };

/** The line that shows each kind of text. */
const TEXT: Record<Exclude<Kind, 'cover' | 'progress' | 'volume'>, (align: string) => string> = {
  title: (a) => `%s${a}%?it<%it|%fn>`,
  artist: (a) => `%s${a}%ia`,
  album: (a) => `%s${a}%id`,
  year: (a) => `${a}%iy`,
  elapsed: (a) => `${a}%pc`,
  remaining: (a) => `${a}-%pr`,
  length: (a) => `${a}%pt`,
  count: (a) => `${a}%pp of %pe`,
  battery: (a) => `${a}%bl%%`,
  clock: (a) => `${a}%cH:%cM`,
  status: (a) => `${a}%?mp<Stopped|Playing|Paused|Forward|Rewind>`,
  modes: (a) => `${a}%?ps<Shuffle |>%?mm<|Repeat|Repeat one|Shuffle|A-B>`,
  next: (a) => `%s${a}Next: %?It<%It|%Fn>`,
};

function fontLoader(design: Design): { lines: string[]; id: (role: FontRole) => number } {
  const files: string[] = [];
  const id = (role: FontRole) => {
    const file = design.fonts[role];
    if (!usableFont(file)) throw new Error(`Not a usable font: ${file}`);
    if (!files.includes(file)) files.push(file);
    // 0 and 1 belong to Rockbox.
    return files.indexOf(file) + 2;
  };
  return { id, get lines() { return files.map((file, i) => `%Fl(${i + 2},${file})`); } };
}

/** The playing screen. */
export function wps(design: Design, heights: FontHeights): string {
  const fonts = fontLoader(design);
  const body: string[] = [];
  for (const raw of design.parts) {
    if (!raw.on) continue;
    const part = fit(design, raw, heights);
    const height = partHeight(design, part, heights);
    const color = hex(design.colors[part.color]);
    const font = isText(part.kind) ? String(fonts.id(part.font)) : '-';
    body.push('', `# ${LABELS[part.kind]}`, `%V(${part.x},${part.y},${part.width},${height},${font})`, `%Vf(${color})`);
    if (part.kind === 'cover') {
      // A plain square stands in when a song has no picture.
      body.push(
        `%Cl(0,0,${part.width},${height},c,c)`,
        `%?C<%Cd|%dr(0,0,${part.width},${height},${hex(design.colors.muted)})>`,
      );
    } else if (part.kind === 'progress') {
      body.push(`%pb(0,0,${part.width},${height},-)`);
    } else if (part.kind === 'volume') {
      body.push(`%pv(0,0,${part.width},${height},-)`);
    } else {
      body.push(TEXT[part.kind as keyof typeof TEXT](ALIGN[part.align]));
    }
  }
  return [
    MARKER,
    '# Turn off the status bar',
    '%wd',
    ...(design.picture ? ['%X(background.bmp)'] : []),
    ...fonts.lines,
    ...body,
    '',
  ].join('\n');
}

/** The frame around the menus: a heading with the battery, and the list below it. */
export function sbs(design: Design, heights: FontHeights): string {
  const fonts = fontLoader(design);
  const font = fonts.id('small');
  const bar = (heights[design.fonts.small] ?? 16) + 4;
  return [
    MARKER,
    '%wd',
    ...(design.picture && design.pictureInMenus ? ['%X(background.bmp)'] : []),
    ...fonts.lines,
    `%Vi(m,0,${bar},${SCREEN.width},${SCREEN.height - bar},1)`,
    '%VI(m)',
    '',
    `%V(6,2,${SCREEN.width - 86},${bar - 4},${font})`,
    `%Vf(${hex(design.colors.accent)})`,
    '%s%al%?Lt<%Lt|Rockbox>',
    '',
    `%V(${SCREEN.width - 76},2,70,${bar - 4},${font})`,
    `%Vf(${hex(design.colors.accent)})`,
    '%ar%bl%%',
    '',
  ].join('\n');
}

/** The settings file chosen on the player to turn the theme on. */
export function cfg(design: Design): string {
  const accent = hex(design.colors.accent);
  if (!usableFont(design.fonts.menu)) throw new Error(`Not a usable font: ${design.fonts.menu}`);
  return [
    MARKER,
    `wps: /.rockbox/wps/${design.name}.wps`,
    `sbs: /.rockbox/wps/${design.name}.sbs`,
    'fms: -',
    `font: /.rockbox/fonts/${design.fonts.menu}`,
    `foreground color: ${hex(design.colors.text)}`,
    `background color: ${hex(design.colors.background)}`,
    'selector type: bar (color)',
    `line selector start color: ${accent}`,
    `line selector end color: ${accent}`,
    `line selector text color: ${hex(onColor(design.colors.accent))}`,
    'statusbar: off',
    'backdrop: -',
    'iconset: -',
    'viewers iconset: -',
    'show icons: off',
    'ui viewport: -',
    '',
  ].join('\n');
}

/* ---------- Starting points ---------- */

export type Layout = 'classic' | 'cover' | 'text';
export const LAYOUTS: Record<Layout, string> = {
  classic: 'Cover on the left', cover: 'Big cover', text: 'Words only',
};

type Placed = Partial<Record<Kind, [x: number, y: number, width: number, height?: number, font?: FontRole, align?: Align, color?: ColorRole]>>;

const PLACES: Record<Layout, Placed> = {
  classic: {
    battery: [262, 6, 50, 0, 'small', 'right', 'muted'],
    clock: [8, 6, 60, 0, 'small', 'left', 'muted'],
    cover: [12, 40, 130, 130],
    title: [154, 52, 156, 0, 'large'],
    artist: [154, 82, 156, 0, 'normal', 'left', 'accent'],
    album: [154, 106, 156, 0, 'normal', 'left', 'muted'],
    count: [154, 144, 156, 0, 'small', 'left', 'muted'],
    progress: [12, 190, 296, 8, 'small', 'left', 'accent'],
    elapsed: [12, 204, 70, 0, 'small'],
    remaining: [238, 204, 70, 0, 'small', 'right'],
    modes: [90, 204, 140, 0, 'small', 'center', 'muted'],
  },
  cover: {
    battery: [262, 4, 52, 0, 'small', 'right', 'muted'],
    clock: [6, 4, 52, 0, 'small', 'left', 'muted'],
    cover: [90, 6, 140, 140],
    title: [10, 152, 300, 0, 'large', 'center'],
    artist: [10, 180, 300, 0, 'normal', 'center', 'accent'],
    progress: [40, 210, 240, 6, 'small', 'left', 'accent'],
    elapsed: [4, 220, 60, 0, 'small'],
    remaining: [256, 220, 60, 0, 'small', 'right'],
  },
  text: {
    clock: [10, 8, 70, 0, 'small', 'left', 'muted'],
    battery: [250, 8, 60, 0, 'small', 'right', 'muted'],
    title: [10, 56, 300, 0, 'large', 'center'],
    artist: [10, 90, 300, 0, 'normal', 'center', 'accent'],
    album: [10, 116, 300, 0, 'normal', 'center', 'muted'],
    progress: [20, 160, 280, 8, 'small', 'left', 'accent'],
    elapsed: [20, 174, 80, 0, 'small'],
    remaining: [220, 174, 80, 0, 'small', 'right'],
    next: [10, 214, 300, 0, 'small', 'center', 'muted'],
  },
};

/** The parts of a starting layout; those it does not use are present but off. */
export function layout(which: Layout): Part[] {
  return KINDS.map((kind, i) => {
    const place = PLACES[which][kind];
    const bar = kind === 'progress' || kind === 'volume';
    const [x, y, width, height, font, align, color] = place ??
      [10 + (i % 3) * 8, 100 + (i % 5) * 8, kind === 'cover' ? 80 : 120, kind === 'cover' ? 80 : 0];
    return {
      kind, on: !!place, x, y, width,
      height: height || (bar ? 8 : kind === 'cover' ? 80 : 0),
      font: font ?? 'small', align: align ?? 'left', color: color ?? (bar ? 'accent' : 'text'),
    };
  });
}

/** A first design, using fonts the card has. */
export function newDesign(fonts: FontHeights): Design {
  const names = Object.keys(fonts);
  // The wanted size in a clear typeface if there is one, otherwise whatever comes closest.
  const pick = (height: number, preferred: string[]) =>
    preferred.find((p) => names.includes(p)) ??
    [...names].sort((a, b) => Math.abs(fonts[a]! - height) - Math.abs(fonts[b]! - height) || a.localeCompare(b))[0] ?? '';
  return {
    name: 'My theme',
    colors: { background: '#101014', text: '#F2F2F2', accent: '#F08A52', muted: '#8C8C96' },
    fonts: {
      large: pick(23, ['20-Cantarell-Bold.fnt', '18-Cantarell-Bold.fnt', '18-Adobe-Helvetica-Bold.fnt']),
      normal: pick(19, ['18-Cantarell-Regular.fnt', '16-Cantarell-Regular.fnt', '16-Adobe-Helvetica.fnt']),
      small: pick(15, ['14-SFCompactText-Regular.fnt', '14-Adobe-Helvetica-Bold.fnt', '12-Adobe-Helvetica.fnt']),
      menu: pick(21, ['18-Cantarell-Regular.fnt', '16-Cantarell-Regular.fnt', '18-Adobe-Helvetica.fnt']),
    },
    picture: false,
    pictureInMenus: false,
    parts: layout('classic'),
  };
}
