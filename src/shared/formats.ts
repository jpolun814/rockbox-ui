/** The audio files the app lists. Rockbox plays all of these. */
const AUDIO = /\.(flac|mp3|mp2|m4a|m4b|mp4|aac|ogg|oga|opus|wav|aif|aiff|wv|ape|mpc|wma)$/i;

/** The files whose tags and covers the app can change. */
export const canTag = (path: string): boolean => /\.(flac|mp3|m4a|m4b|mp4)$/i.test(path);

export const isAudio = (path: string): boolean => AUDIO.test(path);

const TYPES: Record<string, string> = {
  flac: 'audio/flac',
  mp3: 'audio/mpeg',
  mp2: 'audio/mpeg',
  m4a: 'audio/mp4',
  m4b: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
};

/** For the player. Some listed formats cannot be played on the computer at all. */
export const contentType = (path: string): string =>
  TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';
