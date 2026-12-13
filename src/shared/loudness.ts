/**
 * How loud a song sounds, measured the way ReplayGain 2 does (ITU-R BS.1770), and the
 * tags that tell the player how much to turn it up or down.
 */

/** The loudness every song is brought to, in LUFS. */
const TARGET = -18;

export interface Loudness {
  /** The weighted power of each 400 ms stretch, a new one every 100 ms. */
  blocks: Float64Array;
  /** The largest sample, where 1 is as large as can be. */
  peak: number;
}

/** The two filters that weigh sound as ears do, worked out for this sample rate. */
function filters(rate: number): number[][] {
  let k = Math.tan((Math.PI * 1681.974450955533) / rate);
  let q = 0.7071752369554196;
  const high = 10 ** (3.999843853973347 / 20);
  const middle = high ** 0.4996667741545416;
  let a0 = 1 + k / q + k * k;
  const shelf = [
    (high + (middle * k) / q + k * k) / a0, (2 * (k * k - high)) / a0, (high - (middle * k) / q + k * k) / a0,
    (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0,
  ];
  k = Math.tan((Math.PI * 38.13547087602444) / rate);
  q = 0.5003270373238773;
  a0 = 1 + k / q + k * k;
  return [shelf, [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0]];
}

/** Surround channels count for more, and the bass channel not at all. */
function weight(channel: number, count: number): number {
  if (count === 6) return [1, 1, 1, 0, 1.41, 1.41][channel]!;
  if (count === 5) return [1, 1, 1, 1.41, 1.41][channel]!;
  return 1;
}

/** Takes a song a piece at a time. */
export class Meter {
  private readonly filters: number[][];
  /** What each channel's two filters remember from the last piece. */
  private readonly state: number[][];
  private readonly step: number;
  /** The weighted power of each tenth of a second. */
  private readonly tenths: number[] = [];
  private length = 0;
  private peak = 0;

  constructor(rate: number, private readonly channels: number) {
    this.filters = filters(rate);
    this.step = Math.round(rate / 10);
    this.state = Array.from({ length: channels }, () => [0, 0, 0, 0, 0, 0]);
  }

  add(pieces: readonly Float32Array[], count = pieces[0]?.length ?? 0): void {
    const [first, second] = this.filters as [number[], number[]];
    for (let channel = 0; channel < this.channels; channel++) {
      const samples = pieces[channel]!;
      const share = weight(channel, this.channels) / (4 * this.step);
      let [x1, x2, y1, y2, z1, z2] = this.state[channel] as [number, number, number, number, number, number];
      for (let i = 0; i < count; i++) {
        const x = samples[i]!;
        if (x > this.peak) this.peak = x;
        else if (-x > this.peak) this.peak = -x;
        const y = first[0]! * x + first[1]! * x1 + first[2]! * x2 - first[3]! * y1 - first[4]! * y2;
        const z = second[0]! * y + second[1]! * y1 + second[2]! * y2 - second[3]! * z1 - second[4]! * z2;
        x2 = x1;
        x1 = x;
        y2 = y1;
        y1 = y;
        z2 = z1;
        z1 = z;
        const tenth = Math.floor((this.length + i) / this.step);
        this.tenths[tenth] = (this.tenths[tenth] ?? 0) + share * z * z;
      }
      this.state[channel] = [x1, x2, y1, y2, z1, z2];
    }
    this.length += count;
  }

  result(): Loudness {
    const whole = Math.floor(this.length / this.step);
    const blocks = new Float64Array(Math.max(0, whole - 3));
    const t = this.tenths;
    for (let i = 0; i < blocks.length; i++) blocks[i] = t[i]! + t[i + 1]! + t[i + 2]! + t[i + 3]!;
    return { blocks, peak: this.peak };
  }
}

export function measure(channels: readonly Float32Array[], rate: number): Loudness {
  const meter = new Meter(rate, channels.length);
  meter.add(channels);
  return meter.result();
}

const lufs = (power: number) => -0.691 + 10 * Math.log10(power);

/** The loudness of all these stretches together, or null when they are silent. */
export function integrated(songs: readonly Loudness[]): number | null {
  // Quiet passages are left out, so that they do not make a song count as quiet.
  const mean = (floor: number): number | null => {
    let sum = 0;
    let count = 0;
    for (const { blocks } of songs) {
      for (const power of blocks) {
        if (lufs(power) <= floor) continue;
        sum += power;
        count++;
      }
    }
    return count ? sum / count : null;
  };
  const heard = mean(-70);
  if (heard === null) return null;
  const rest = mean(Math.max(-70, lufs(heard) - 10));
  return rest === null ? null : lufs(rest);
}

/** The tags for one song, and for its album when `album` holds all of the album's songs. */
export function gainTags(song: Loudness, album: readonly Loudness[] | null): Record<string, string[]> | null {
  const own = integrated([song]);
  if (own === null) return null;
  const gain = (loudness: number) => `${(TARGET - loudness).toFixed(2)} dB`;
  const shared = album ? integrated(album) : null;
  return {
    REPLAYGAIN_TRACK_GAIN: [gain(own)],
    REPLAYGAIN_TRACK_PEAK: [song.peak.toFixed(6)],
    REPLAYGAIN_ALBUM_GAIN: shared === null ? [] : [gain(shared)],
    REPLAYGAIN_ALBUM_PEAK: shared === null ? [] : [Math.max(...album!.map((s) => s.peak)).toFixed(6)],
  };
}
