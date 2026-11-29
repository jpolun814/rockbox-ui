/** Streams one audio file to the player, including the part-file requests that seeking needs. */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';

export async function serveAudio(file: string, range: string | null): Promise<Response> {
  const { size } = await stat(file);
  const headers = new Headers({
    'Content-Type': extname(file).toLowerCase() === '.mp3' ? 'audio/mpeg' : 'audio/flac',
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
  });
  let start = 0;
  let end = size - 1;
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (match && (match[1] || match[2])) {
    if (match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else {
      start = Math.max(0, size - Number(match[2]));
    }
    if (start > end) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('Content-Length', String(end - start + 1));
  const body = Readable.toWeb(createReadStream(file, { start, end }));
  return new Response(body as ReadableStream, {
    status: headers.has('Content-Range') ? 206 : 200,
    headers,
  });
}
