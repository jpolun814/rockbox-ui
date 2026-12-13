/** Measures loudness away from the screen, which would otherwise stall for each song. */
import { measure } from '../shared/loudness.js';

onmessage = ({ data }: MessageEvent<{ channels: Float32Array[]; rate: number }>) => {
  const result = measure(data.channels, data.rate);
  postMessage(result, { transfer: [result.blocks.buffer] });
};
