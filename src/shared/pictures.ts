/** What kind of picture this is, as far as the player cares. */
export interface PictureInfo {
  format: 'jpeg' | 'png' | 'other';
  /** A "progressive" JPEG, which the player cannot show. */
  progressive: boolean;
  /** A JPEG that starts the JFIF way, the only kind the player finds in an M4A file. */
  jfif: boolean;
  /** 0 when not known. */
  width: number;
  height: number;
}

export function pictureInfo(data: Uint8Array): PictureInfo {
  const info: PictureInfo = { format: 'other', progressive: false, jfif: false, width: 0, height: 0 };
  const two = (at: number) => ((data[at] ?? 0) << 8) | (data[at + 1] ?? 0);
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return { ...info, format: 'png', width: two(16) * 65536 + two(18), height: two(20) * 65536 + two(22) };
  }
  if (data[0] !== 0xff || data[1] !== 0xd8) return info;
  info.format = 'jpeg';
  info.jfif = data[2] === 0xff && data[3] === 0xe0;
  // Marker by marker, as a small preview picture inside has markers of its own.
  for (let at = 2; at + 4 <= data.length && data[at] === 0xff;) {
    const marker = data[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Start of frame: every C0 to CF but the three that mean something else.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      info.progressive = marker !== 0xc0 && marker !== 0xc1;
      info.height = two(at + 5);
      info.width = two(at + 7);
      break;
    }
    if (marker === 0xda || marker === 0xd9) break;
    at += 2 + two(at + 2);
  }
  return info;
}

/** The longest side the app gives a cover. */
export const LARGEST_COVER = 1000;
