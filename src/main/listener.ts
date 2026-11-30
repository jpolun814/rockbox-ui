/**
 * The sound model, in a process of its own so that the app never stutters while it
 * listens. It answers one message at a time. The model is fetched from Hugging Face the
 * first time, and runs on this computer.
 */
import { availableParallelism, constants, setPriority } from 'node:os';
import { clips } from '../core/clips.js';
import { ANYTHING, asMusic, lookFor, sum, unit } from '../shared/smart.js';

export type Ask =
  /** Fetches what is missing and gets ready. */
  | { id: number; kind: 'load'; cache: string }
  | { id: number; kind: 'listen'; file: string; places: readonly number[]; before: Float32Array | null }
  | { id: number; kind: 'describe'; text: string };

export type Answer =
  | { id: number; ok: true; vector?: Float32Array }
  | { id: number; ok: false; message: string }
  | { id: number; download: number };

const MODEL = 'Xenova/larger_clap_music_and_speech';
/** One exact version, so what is downloaded cannot change under us. */
const REVISION = 'e9fd5ac1dbf3280936a7fc3ec8a020453ff184db';

type Library = typeof import('@huggingface/transformers');
type Model = (input: unknown) => Promise<Record<string, { data: Float32Array }>>;

let processor: ((samples: Float32Array) => Promise<unknown>) | null = null;
let audio: Model | null = null;
let tokenizer: ((text: string[], options: object) => unknown) | null = null;
let words: Model | null = null;

const port = process.parentPort;
const reply = (answer: Answer) => port.postMessage(answer);

async function load(id: number, cache: string): Promise<void> {
  if (audio && words) return;
  try {
    // What is already on this computer needs no network, and is not a download.
    await open(cache, { local_files_only: true });
  } catch {
    await open(cache, { progress_callback: report(id) });
  }
}

/** Tells how much of the model has arrived. */
function report(id: number) {
  const sizes = new Map<string, [number, number]>();
  let told = 0;
  return (event: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (event.status !== 'progress' || !event.file?.endsWith('.onnx') || !event.total) return;
    sizes.set(event.file, [event.loaded ?? 0, event.total]);
    // The two models are about this size together.
    const percent = Math.min(99, Math.round(([...sizes.values()].reduce((s, [l]) => s + l, 0) / 205e6) * 100));
    if (percent > told) reply({ id, download: (told = percent) });
  };
}

async function open(cache: string, how: object): Promise<void> {
  const library: Library = await import('@huggingface/transformers');
  library.env.cacheDir = cache;
  const options = {
    revision: REVISION,
    dtype: 'q8' as const,
    ...how,
    // Half the processor, so the computer stays comfortable to use.
    session_options: { intraOpNumThreads: Math.max(1, Math.floor(availableParallelism() / 2)) },
  };
  processor = (await library.AutoProcessor.from_pretrained(MODEL, options)) as unknown as typeof processor;
  tokenizer = (await library.AutoTokenizer.from_pretrained(MODEL, options)) as unknown as typeof tokenizer;
  audio = (await library.ClapAudioModelWithProjection.from_pretrained(MODEL, options)) as unknown as Model;
  words = (await library.ClapTextModelWithProjection.from_pretrained(MODEL, options)) as unknown as Model;
}

let anything: Float32Array[] | null = null;

async function embed(text: string): Promise<Float32Array> {
  const { text_embeds } = await words!(tokenizer!([text], { padding: true, truncation: true }));
  return unit(text_embeds!.data);
}

async function answer(ask: Ask): Promise<void> {
  if (ask.kind === 'load') {
    await load(ask.id, ask.cache);
    return reply({ id: ask.id, ok: true });
  }
  if (ask.kind === 'describe') {
    anything ??= await Promise.all(ANYTHING.map(embed));
    return reply({ id: ask.id, ok: true, vector: lookFor(await embed(asMusic(ask.text)), anything) });
  }
  const heard: Float32Array[] = ask.before ? [ask.before] : [];
  for (const clip of await clips(ask.file, ask.places)) {
    const { audio_embeds } = await audio!(await processor!(clip));
    heard.push(unit(audio_embeds!.data));
  }
  reply({ id: ask.id, ok: true, vector: unit(sum(heard)) });
}

try {
  setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // Only a courtesy to the rest of the computer.
}

let queue = Promise.resolve();
port.on('message', ({ data }: { data: Ask }) => {
  queue = queue.then(() => answer(data)).catch((error: Error) => reply({ id: data.id, ok: false, message: error.message }));
});
