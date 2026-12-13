/** What can be asked of the tag writers, in terms no file format owns. */
import type { TagChange } from '../shared/types.js';

export interface Picture { data: Buffer; width: number; height: number }

/**
 * The first picture in a file, which is the only one the player shows. `item` is how the
 * file stores it, so that it can be put back exactly.
 */
export interface Shown { data: Buffer; item: Buffer }

export interface TagEdit {
  tags?: TagChange;
  /** A new cover, or null to remove the covers; left out to keep them. */
  picture?: Picture | null;
  /** Other tags by name, each replaced by these values; none removes it. */
  other?: Record<string, string[]>;
  /**
   * Changes only the picture the player shows, leaving any others: a new picture, a
   * stored item to put back, or null to take it out.
   */
  shown?: Picture | { item: Buffer } | null;
}

export interface Meta {
  /** Every tag without a box of its own, as name and value. */
  other: [string, string][];
  shown: Shown | null;
}

export const GAIN_NAMES = [
  'REPLAYGAIN_TRACK_GAIN', 'REPLAYGAIN_TRACK_PEAK', 'REPLAYGAIN_ALBUM_GAIN', 'REPLAYGAIN_ALBUM_PEAK',
  // Older names, which the player would read first if they were left in.
  'RG_RADIO', 'RG_AUDIOPHILE', 'RG_PEAK',
];
