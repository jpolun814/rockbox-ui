/** Measures one song in a thread of its own, so that the app stays quick meanwhile. */
import { parentPort, workerData } from 'node:worker_threads';
import { measureFile } from '../core/measure.js';

const result = await measureFile(workerData as string);
parentPort!.postMessage(result, [result.blocks.buffer as ArrayBuffer]);
