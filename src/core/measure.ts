/**
 * Measures how loud a FLAC or MP3 file is, a piece at a time, so that the longest and
 * finest recordings take no more memory than short ones. The card is only read.
 */
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { FLACDecoder } from '@wasm-audio-decoders/flac';
import { MPEGDecoder } from 'mpg123-decoder';
import { parseFile } from 'music-metadata';
import { Meter, type Loudness } from '../shared/loudness.js';
import { id3Length } from './id3.js';

const PIECE = 256 * 1024;

/** True for the formats measured here; others are left to the computer's own player. */
export const measuredHere = (path: string): boolean => /\.(flac|mp3)$/i.test(path);

export async function measureFile(path: string): Promise<Loudness> {
  const flac = extname(path).toLowerCase() === '.flac';
  // The MP3 decoder gives a mono song twice over, which would measure 3 dB louder than it is.
  const channels = (await parseFile(path, { skipCovers: true })).format.numberOfChannels ?? 2;
  const decoder = flac ? new FLACDecoder() : new MPEGDecoder();
  await decoder.ready;
  const handle = await open(path, 'r');
  try {
    let meter: Meter | null = null;
    const take = (audio: { channelData: Float32Array[]; samplesDecoded: number; sampleRate: number }) => {
      if (!audio.samplesDecoded) return;
      const heard = audio.channelData.slice(0, channels);
      meter ??= new Meter(audio.sampleRate, heard.length);
      meter.add(heard, audio.samplesDecoded);
    };
    const piece = Buffer.alloc(PIECE);
    // An ID3 tag stuck on the front, where its picture can be large, is stepped over.
    await handle.read(piece, 0, 10, 0);
    for (let at = id3Length(piece.subarray(0, 10)); ;) {
      const { bytesRead } = await handle.read(piece, 0, PIECE, at);
      if (!bytesRead) break;
      at += bytesRead;
      take(await decoder.decode(new Uint8Array(piece.subarray(0, bytesRead))));
    }
    if (decoder instanceof FLACDecoder) take(await decoder.flush());
    const heard = meter as Meter | null;
    if (!heard) throw new Error('no sound could be read from it');
    return heard.result();
  } finally {
    await handle.close();
    decoder.free();
  }
}
