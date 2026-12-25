/**
 * 音を**少しずつ流し込みながら**測る（間を詰める・声の大きさをそろえる、のための 2 つの列）。
 *
 * 以前は、音を丸ごと展開してから測っていた。19.5 分のステレオで +1.4GB まで膨らみ（2026-12-25 に実測）、
 * iPad ではアプリごと落とされる量だった。ここが持つのは、測った結果の列だけ
 * （20 分で 1MB に満たない）と、0.1 秒ぶんの入れ物。流し込んだ標本は、すぐ捨ててよい。
 *
 * - **20ms ごとの大きさ**: `analyzeLoudness` と同じもの。間（無音）を探すのに使う
 * - **0.1 秒ごとの二乗和と山**（K 特性を通したもの）: あとから「残す所だけ」を選んで足し合わせられる。
 *   だから、間を決めたあとで音を読み直さなくてよい
 */
import { toDb, type LoudnessTrack } from '../analysis/audio/loudness.ts';
import {
  STEP_SECONDS,
  TP_TAPS,
  applyKWeightingInto,
  kWeighting,
  newKWeightingState,
  summarizeSubBlockSums,
  truePeakOf,
  type LoudnessMeasurement,
} from '../analysis/audio/lufs.ts';

/** コマの長さ（秒）。`analyzeLoudness` の既定と同じ（自己試験で、列が一致することを確かめている）。 */
const HOP_SECONDS = 0.02;

export interface LevelBlocks {
  /** 1 ますの長さ（秒）。0.1 秒。 */
  step: number;
  /** ますごとの平均パワー（K 特性・チャンネルの重みを掛けて足したもの）。 */
  power: Float64Array;
  /** ますごとの、標本の最大と、打ち直した最大（線形）。 */
  samplePeak: Float32Array;
  truePeak: Float32Array;
  channels: number;
}

/** チャンネルの重み（lufs.ts と同じ。5.1 の並び: 後ろの 2 本は 1.41 倍、LFE は数えない）。 */
function weightOf(index: number, count: number): number {
  if (count <= 2) return 1;
  if (index === 3 || index === 4) return 1.41;
  return index === 5 ? 0 : 1;
}

export interface AudioMeter {
  /** 続きの標本を渡す（チャンネルの並び。`length` 標本だけ使う）。渡した列は、返ったあと使い回してよい。 */
  push(channels: Float32Array[], length: number): void;
  finish(): { track: LoudnessTrack; blocks: LevelBlocks };
}

export function createAudioMeter(sampleRate: number, numberOfChannels: number, hop = HOP_SECONDS): AudioMeter {
  const hopSize = Math.max(1, Math.round(hop * sampleRate));
  const step = Math.max(1, Math.round(STEP_SECONDS * sampleRate));
  const filters = kWeighting(sampleRate);
  // 打ち直しの窓は 12 標本の幅。ますをまたぐ山を落とさないよう、手前の 11 標本を持ち回す。
  const back = TP_TAPS - 1;
  const state = Array.from({ length: numberOfChannels }, () => newKWeightingState());
  const box = Array.from({ length: numberOfChannels }, () => new Float32Array(back + step));
  const work = new Float64Array(step);

  const hops: number[] = [];
  const power: number[] = [];
  const samplePeaks: number[] = [];
  const truePeaks: number[] = [];
  /** ここまでの山の最大。 */
  let loudest = 0;
  let hopSum = 0;
  let hopCount = 0;
  let filled = 0;
  let total = 0;

  const closeHop = () => {
    hops.push(toDb(hopCount > 0 ? Math.sqrt(hopSum / (hopCount * numberOfChannels)) : 0));
    hopSum = 0;
    hopCount = 0;
  };

  const closeStep = () => {
    let sum = 0;
    let sample = 0;
    // 山を細かく打ち直すのは重い（測る時間の半分以上）。ここまでの最大の半分に届かない所は、細かく見ずに「半分」とみなす。
    // 残す所の山が全体の半分に満たないときだけ値が変わり、そのときも山を高く見積もる＝音量を控えめにする側。
    let peak = loudest / 2;
    const first = power.length === 0;
    for (let c = 0; c < numberOfChannels; c += 1) {
      const data = box[c];
      for (let i = 0; i < step; i += 1) {
        const v = data[back + i];
        const a = v < 0 ? -v : v;
        if (a > sample) sample = a;
        work[i] = v;
      }
      peak = truePeakOf(first ? data.subarray(back) : data, peak);
      const weight = weightOf(c, numberOfChannels);
      if (weight > 0) {
        applyKWeightingInto(work, step, filters, state[c]);
        let acc = 0;
        for (let i = 0; i < step; i += 1) acc += work[i] * work[i];
        sum += weight * (acc / step);
      }
      data.copyWithin(0, step, step + back);
    }
    if (peak > loudest) loudest = peak;
    power.push(sum);
    samplePeaks.push(sample);
    truePeaks.push(peak);
    filled = 0;
  };

  return {
    push(channels, length) {
      let at = 0;
      while (at < length) {
        // ますの終わりか、20ms の区切りか、渡されたぶんの終わりか、いちばん近い所まで進める。
        const n = Math.min(length - at, step - filled, hopSize - hopCount);
        for (let c = 0; c < numberOfChannels; c += 1) {
          const src = channels[Math.min(c, channels.length - 1)];
          const dst = box[c];
          for (let i = 0; i < n; i += 1) {
            const v = src[at + i];
            dst[back + filled + i] = v;
            hopSum += v * v;
          }
        }
        at += n;
        filled += n;
        hopCount += n;
        total += n;
        if (hopCount === hopSize) closeHop();
        if (filled === step) closeStep();
      }
    },
    finish() {
      if (hopCount > 0 || hops.length === 0) closeHop();
      return {
        track: { hop: hopSize / sampleRate, db: Float32Array.from(hops), duration: total / sampleRate },
        blocks: {
          step: step / sampleRate,
          power: Float64Array.from(power),
          samplePeak: Float32Array.from(samplePeaks),
          truePeak: Float32Array.from(truePeaks),
          channels: numberOfChannels,
        },
      };
    },
  };
}

/**
 * 測ったますのうち、`spans`（頭からの秒）に半分以上かかるものだけをつないで、ラウドネスを出す。null なら全部。
 * 音そのものを切ってつないで測るのとは、切れ目が 0.1 秒のますに揃うぶんだけ違う（自己試験で 0.2 LU 以内）。
 * 山は、少しでもかかるますを全部見る（割れない側に倒す）。
 */
export function loudnessOfSpans(blocks: LevelBlocks, spans: { start: number; end: number }[] | null): LoudnessMeasurement {
  const n = blocks.power.length;
  const picked: number[] = [];
  let samplePeak = 0;
  let truePeak = 0;
  for (const span of spans ?? [{ start: 0, end: n * blocks.step }]) {
    const from = Math.max(0, Math.floor(span.start / blocks.step + 1e-6));
    const to = Math.min(n, Math.ceil(span.end / blocks.step - 1e-6));
    for (let i = from; i < to; i += 1) {
      samplePeak = Math.max(samplePeak, blocks.samplePeak[i]);
      truePeak = Math.max(truePeak, blocks.truePeak[i]);
      const overlap = Math.min(span.end, (i + 1) * blocks.step) - Math.max(span.start, i * blocks.step);
      if (overlap >= blocks.step / 2 - 1e-9) picked.push(blocks.power[i]);
    }
  }
  return summarizeSubBlockSums(Float64Array.from(picked), picked.length, {
    samplePeak,
    truePeak,
    skipTruePeak: false,
    carry: null,
    duration: picked.length * blocks.step,
    channels: blocks.channels,
  });
}
