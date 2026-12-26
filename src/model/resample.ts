/**
 * 音を**少しずつ流し込みながら**、モノラルの低いレート（文字起こしの 16kHz）へ縮める。
 *
 * 以前は、使う範囲を元のまま（48kHz・ステレオ）全部展開してから `OfflineAudioContext` で縮めていた。
 * 20 分で 450MB、つなぎ合わせる間はその 2 倍。こちらが持つのは、縮めたあとの列（20 分で 77MB）と、
 * フィルタの幅ぶんの手前だけ。
 *
 * 縮め方は、窓付き sinc の多相フィルタ。新しいレートで表せない高い音を先に落とす
 * （落とさないと、折り返して声の帯域に混ざり、聞き取りを悪くする）。
 */

/** 片側に見る零交差の数。多いほど切れがよく、重い。 */
const ZERO_CROSSINGS = 16;
/** 通す帯域（新しいナイキストに対する割合）。残りは、落ちきるまでの坂。 */
const PASS = 0.92;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

export interface MonoResampler {
  /** 続きの標本を渡す（チャンネルの並び。`length` 標本だけ使う）。渡した列は、返ったあと使い回してよい。 */
  push(channels: Float32Array[], length: number): void;
  finish(): Float32Array;
}

/** Web Audio と同じ重みで 1 本に混ぜる（2ch は平均、5.1 は中央を中心に）。 */
export function downmix(channels: Float32Array[], length: number, out: Float32Array): void {
  const n = channels.length;
  if (n === 1) {
    out.set(channels[0].subarray(0, length));
    return;
  }
  if (n === 6) {
    const [l, r, c, , sl, sr] = channels;
    for (let i = 0; i < length; i += 1) out[i] = Math.SQRT1_2 * (l[i] + r[i]) + c[i] + 0.5 * (sl[i] + sr[i]);
    return;
  }
  for (let i = 0; i < length; i += 1) {
    let sum = 0;
    for (let c = 0; c < n; c += 1) sum += channels[c][i];
    out[i] = sum / n;
  }
}

/** @param seconds だいたいの長さ。入れ物を先に取る（足りなければ伸ばす）。 */
export function createMonoResampler(inputRate: number, outputRate: number, seconds: number): MonoResampler {
  const inRate = Math.round(inputRate);
  const outRate = Math.round(outputRate);
  const g = gcd(inRate, outRate);
  const up = outRate / g;
  const down = inRate / g;
  // 入力のナイキストに対する、通す上限。
  const cut = Math.min(1, outRate / inRate) * (inRate === outRate ? 1 : PASS);
  const half = inRate === outRate ? 0 : Math.ceil(ZERO_CROSSINGS / cut);
  const taps = 2 * half + 1;
  // 位相ごとの係数。位相 p は、入力の標本の p / up だけ後ろを求める。
  const table: Float32Array[] = [];
  for (let p = 0; p < up; p += 1) {
    const row = new Float64Array(taps);
    let sum = 0;
    for (let k = 0; k < taps; k += 1) {
      const x = k - half - p / up;
      const s = x === 0 ? 1 : Math.sin(Math.PI * cut * x) / (Math.PI * cut * x);
      // Blackman 窓。
      const w = half === 0 ? 1 : Math.abs(x) > half ? 0 : 0.42 + 0.5 * Math.cos((Math.PI * x) / half) + 0.08 * Math.cos((2 * Math.PI * x) / half);
      row[k] = s * w;
      sum += row[k];
    }
    table.push(Float32Array.from(row, (v) => v / sum));
  }

  let out = new Float32Array(Math.max(16, Math.ceil(seconds * outRate) + 16));
  let made = 0;
  let total = 0;
  // 手前の標本を残した入れ物。buf[0] の、入力での位置が bufFrom（頭の手前は 0 とみなすので、負から始まる）。
  let buf = new Float32Array(half);
  let bufFrom = -half;
  let mono = new Float32Array(0);

  const run = (limit: number) => {
    // limit = いま持っている標本の終わり（入力での位置）
    for (;;) {
      const pos = made * down;
      const center = Math.floor(pos / up);
      if (center + half >= limit) break;
      if (made >= out.length) {
        const wider = new Float32Array(Math.ceil(out.length * 1.5));
        wider.set(out);
        out = wider;
      }
      const row = table[pos % up];
      const at = center - half - bufFrom;
      let sum = 0;
      for (let k = 0; k < taps; k += 1) sum += buf[at + k] * row[k];
      out[made] = sum;
      made += 1;
    }
  };

  const append = (samples: Float32Array, length: number) => {
    const keep = Math.max(bufFrom, Math.floor((made * down) / up) - half);
    const held = buf.subarray(keep - bufFrom);
    const next = new Float32Array(held.length + length);
    next.set(held);
    next.set(samples.subarray(0, length), held.length);
    buf = next;
    bufFrom = keep;
    run(bufFrom + buf.length);
  };

  return {
    push(channels, length) {
      if (length <= 0) return;
      if (mono.length < length) mono = new Float32Array(length);
      downmix(channels, length, mono);
      total += length;
      append(mono, length);
    },
    finish() {
      const want = Math.ceil((total * up) / down);
      if (half > 0) append(new Float32Array(half + 1), half + 1);
      // 写さずに渡す（余りは数標本。写すと、その間だけ 2 倍になる）。
      return out.subarray(0, Math.min(made, want));
    },
  };
}
