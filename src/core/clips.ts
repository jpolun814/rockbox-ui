/**
 * Ten-second stretches of songs, as the sound model wants them: mono at 48 kHz.
 * The card is only read, and for FLAC only the part that is listened to.
 */
import { open, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { FLACDecoder } from '@wasm-audio-decoders/flac';
import { MPEGDecoder } from 'mpg123-decoder';

export const RATE = 48_000;
export const SECONDS = 10;

export const canHear = (path: string): boolean => /\.(flac|mp3)$/i.test(path);

interface Decoded {
  channelData: Float32Array[];
  samplesDecoded: number;
  sampleRate: number;
}

/** Mixes to one channel and changes the rate, starting at a sample of the source. */
export function mono(audio: Decoded, start: number): Float32Array {
  const step = audio.sampleRate / RATE;
  const length = Math.max(0, Math.min(RATE * SECONDS, Math.floor((audio.samplesDecoded - start) / step)));
  const out = new Float32Array(length);
  // Averaging the span each sample covers keeps high rates from folding back.
  const span = Math.max(1, Math.round(step));
  for (let i = 0; i < length; i++) {
    const from = start + Math.floor(i * step);
    let sum = 0;
    for (let n = 0; n < span; n++) for (const channel of audio.channelData) sum += channel[from + n] ?? 0;
    out[i] = sum / (span * audio.channelData.length);
  }
  return out;
}

/**
 * A FLAC file cut down to its description and the stretch around `at` (0 to 1) of the way
 * through. Pictures and other headers are left out.
 */
export async function flacPart(path: string, at: number): Promise<Uint8Array> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const read = async (from: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, from);
      return buffer.subarray(0, bytesRead);
    };
    let start = 0;
    // Some taggers put an ID3 block in front.
    const id3 = await read(0, 10);
    if (id3.toString('latin1', 0, 3) === 'ID3') {
      start = 10 + ((id3[6]! << 21) | (id3[7]! << 14) | (id3[8]! << 7) | id3[9]!);
    }
    if ((await read(start, 4)).toString('latin1') !== 'fLaC') throw new Error('not a FLAC file');
    let position = start + 4;
    let info: Buffer | null = null;
    for (let last = false; !last;) {
      const head = await read(position, 4);
      if (head.length < 4) throw new Error('the file ends inside its headers');
      const length = head.readUIntBE(1, 3);
      last = !!(head[0]! & 0x80);
      if ((head[0]! & 0x7f) === 0) info = await read(position + 4, length);
      position += 4 + length;
    }
    if (!info || info.length < 34) throw new Error('the file does not describe itself');
    const rate = info.readUIntBE(10, 3) >> 4;
    const samples = Number(info.readBigUInt64BE(10) & 0xf_ffff_ffffn);
    const audio = size - position;
    // Without a length there is no telling how much is ten seconds, so take it all.
    const perSecond = rate && samples ? audio / (samples / rate) : audio;
    const length = Math.min(audio, Math.ceil(perSecond * SECONDS * 1.3));
    const from = position + Math.max(0, Math.min(audio - length, Math.floor(audio * at - length / 2)));
    const header = Buffer.from([0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, info.length]);
    return Buffer.concat([header, info, await read(from, length)]);
  } finally {
    await file.close();
  }
}

let flac: FLACDecoder | null = null;
let mpeg: MPEGDecoder | null = null;

/** The stretches centred on each of `places` (0 to 1 of the way through the song). */
export async function clips(path: string, places: readonly number[]): Promise<Float32Array[]> {
  const found: Float32Array[] = [];
  if (extname(path).toLowerCase() === '.mp3') {
    if (!mpeg) await (mpeg = new MPEGDecoder()).ready;
    await mpeg.reset();
    const audio = mpeg.decode(await readFile(path)) as Decoded;
    const length = audio.sampleRate * SECONDS;
    for (const at of places) {
      found.push(mono(audio, Math.max(0, Math.min(audio.samplesDecoded - length, Math.floor(audio.samplesDecoded * at - length / 2)))));
    }
  } else {
    if (!flac) await (flac = new FLACDecoder()).ready;
    for (const at of places) {
      const part = await flacPart(path, at);
      await flac.reset();
      found.push(mono((await flac.decodeFile(part)) as Decoded, 0));
    }
  }
  // Less than a second says nothing about a song.
  const heard = found.filter((c) => c.length >= RATE);
  if (!heard.length) throw new Error('no sound could be read');
  return heard;
}
