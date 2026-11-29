/**
 * Reads Rockbox's own font files (.fnt, "RB12"), so that a preview can show text
 * exactly as the player draws it. Follows firmware/font.c in Rockbox 4.0.
 */

export interface Glyph {
  width: number;
  /** How much of each pixel the letter covers, 0 to 255, row by row. */
  coverage: Uint8Array;
}

export interface RbFont {
  height: number;
  glyph(code: number): Glyph;
}

const HEADER = 36;
/** Larger fonts than this use 32-bit offsets into the bitmaps. */
const LONG_FROM = 0xffdb;

/** Height in pixels from the start of a font file, or null if it is not one. */
export function fontHeight(bytes: Uint8Array): number | null {
  if (bytes.length < HEADER || String.fromCharCode(...bytes.subarray(0, 4)) !== 'RB12') return null;
  return bytes[6]! | (bytes[7]! << 8);
}

export function readFont(bytes: Uint8Array): RbFont {
  const height = fontHeight(bytes);
  if (height === null) throw new Error('Not a Rockbox font.');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const maxWidth = data.getUint16(4, true);
  const antialiased = data.getUint16(10, true) !== 0;
  const first = data.getUint32(12, true);
  const fallback = data.getUint32(16, true);
  const size = data.getUint32(20, true);
  const bitsSize = data.getUint32(24, true);
  const offsets = data.getUint32(28, true);
  const widths = data.getUint32(32, true);
  const long = bitsSize >= LONG_FROM;
  const align = long ? 4 : 2;
  const offsetsAt = Math.ceil((HEADER + bitsSize) / align) * align;
  const widthsAt = offsetsAt + offsets * align;
  if (widthsAt + widths > bytes.length) throw new Error('The font file is cut short.');

  const glyphBytes = (width: number) => {
    const exact = antialiased ? Math.floor((height * width + 1) / 2) : width * Math.floor((height + 7) / 8);
    return (exact + 1) & ~1;
  };
  const cache = new Map<number, Glyph>();

  return {
    height,
    glyph(code) {
      const cached = cache.get(code);
      if (cached) return cached;
      let index = code - first;
      if (index < 0 || index >= size) index = Math.max(0, fallback - first);
      const width = widths ? bytes[widthsAt + index]! : maxWidth;
      const at = HEADER + (!offsets ? index * glyphBytes(maxWidth)
        : long ? data.getUint32(offsetsAt + index * 4, true)
        : data.getUint16(offsetsAt + index * 2, true));
      const coverage = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pixel = y * width + x;
          if (antialiased) {
            // Two pixels to a byte, low half first; 0 is solid and 15 is empty.
            const value = (bytes[at + (pixel >> 1)]! >> ((pixel & 1) * 4)) & 15;
            coverage[pixel] = (15 - value) * 17;
          } else {
            // Each byte is eight pixels downwards.
            coverage[pixel] = (bytes[at + (y >> 3) * width + x]! >> (y & 7)) & 1 ? 255 : 0;
          }
        }
      }
      const glyph = { width, coverage };
      cache.set(code, glyph);
      return glyph;
    },
  };
}

export function textWidth(font: RbFont, text: string): number {
  let width = 0;
  for (const letter of text) width += font.glyph(letter.codePointAt(0)!).width;
  return width;
}
