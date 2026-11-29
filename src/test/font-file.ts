/**
 * A tiny Rockbox font file for tests: one letter, "A", four pixels wide, whose
 * top left pixel is solid, the next empty and, when antialiased, the third partly covered.
 */
export function fontFile(height: number, antialiased: boolean): Uint8Array {
  const width = 4;
  const exact = antialiased ? Math.floor((height * width + 1) / 2) : width * Math.floor((height + 7) / 8);
  const bits = Buffer.alloc((exact + 1) & ~1, antialiased ? 0xff : 0);
  if (antialiased) {
    bits[0] = 0xf0; // pixel 0 solid, pixel 1 empty
    bits[1] = 0xf7; // pixel 2 partly covered
  } else {
    bits[0] = 1;
  }
  const header = Buffer.alloc(36);
  header.write('RB12');
  header.writeUInt16LE(width, 4);
  header.writeUInt16LE(height, 6);
  header.writeUInt16LE(height - 2, 8);
  header.writeUInt16LE(antialiased ? 1 : 0, 10);
  header.writeUInt32LE(65, 12);
  header.writeUInt32LE(65, 16);
  header.writeUInt32LE(1, 20);
  header.writeUInt32LE(bits.length, 24);
  header.writeUInt32LE(1, 28);
  header.writeUInt32LE(1, 32);
  return new Uint8Array(Buffer.concat([header, bits, Buffer.from([0, 0]), Buffer.from([width])]));
}
