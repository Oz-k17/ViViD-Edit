/**
 * 書き出す音の仕上げ（試験的）。
 *
 * 測る（LUFS）→ 倍率を 1 つ決める → 掛ける → 天井を超えるところだけリミッタで均す。
 * 判断の部分はラボ（`lab/auto-cut`）の写しで、ここは繋ぐだけ。
 * DOM を使わないので Node で検査できる（`scripts/model-selftest.mjs`）。
 */
import type { AudioLike } from '../analysis/audio/loudness.ts';
import { applyGain, measureLoudness, planLoudnessNormalization, type LoudnessMeasurement } from '../analysis/audio/lufs.ts';
import { limitTruePeak } from '../analysis/audio/limiter.ts';

export const FINISH_TARGET_LUFS = -14;
export const FINISH_CEILING_DB = -1;
/** リミッタが下げられる深さ（`limiter.ts` の既定）と揃える。 */
export const FINISH_LIMITER_DEPTH_DB = 6;

export interface AudioFinishReport {
  /** 仕上げが何かしたか。測れなかった（無音など）ときは false。 */
  applied: boolean;
  beforeLufs: number | null;
  afterLufs: number | null;
  gainDb: number;
  /** 処理後の真のピーク（dBTP）。 */
  truePeakDb: number;
  /** リミッタが下げた最大量（dB）。 */
  limiterReductionDb: number;
  /** 目標に届かなかったぶん（dB）。 */
  shortfallDb: number;
  /** 一言で。 */
  summary: string;
}

export interface AudioFinishResult {
  buffer: AudioLike;
  report: AudioFinishReport;
}

const fmt = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

export function finishAudio(buffer: AudioLike): AudioFinishResult {
  const measurement = measureLoudness(buffer);
  const plan = planLoudnessNormalization(measurement, {
    targetLufs: FINISH_TARGET_LUFS,
    truePeakCeilingDb: FINISH_CEILING_DB,
    limiterHeadroomDb: FINISH_LIMITER_DEPTH_DB,
  });
  if (plan.limitedBy === 'unmeasurable') {
    return {
      buffer,
      report: {
        applied: false,
        beforeLufs: null,
        afterLufs: null,
        gainDb: 0,
        truePeakDb: measurement.truePeakDb,
        limiterReductionDb: 0,
        shortfallDb: 0,
        summary: '音量を測れなかったので、そのまま書き出しました',
      },
    };
  }
  const gained = applyGain(buffer, plan.gain);
  const limited = limitTruePeak(gained, {
    ceilingDb: FINISH_CEILING_DB,
    maxReductionDb: FINISH_LIMITER_DEPTH_DB,
  });
  const after = measureLoudness(limited.buffer);
  const afterLufs = after.integratedLufs;
  const short = plan.shortfallDb > 0.05 ? `（目標まであと ${fmt(plan.shortfallDb)}dB）` : '';
  return {
    buffer: limited.buffer,
    report: {
      applied: true,
      beforeLufs: measurement.integratedLufs,
      afterLufs,
      gainDb: plan.gainDb,
      truePeakDb: limited.report.truePeakDb,
      limiterReductionDb: limited.report.maxReductionDb,
      shortfallDb: plan.shortfallDb,
      summary: `${fmt(measurement.integratedLufs ?? 0)} → ${afterLufs === null ? '?' : fmt(afterLufs)} LUFS、ピーク ${fmt(limited.report.truePeakDb)}dBTP${short}`,
    },
  };
}

/** 下書きで音量のつまみに入れてよい上限（インスペクタの「音量」と同じ 200%）。 */
export const DRAFT_MAX_VOLUME = 2;

export interface DraftVolume {
  /** クリップの音量に入れる倍率（1 = そのまま）。 */
  volume: number;
  beforeLufs: number | null;
  afterLufs: number | null;
  /** 何で止まったか: 目標ちょうど / ピーク（これ以上上げると歪む）/ つまみの上限 / 測れなかった。 */
  limitedBy: 'none' | 'peak' | 'max' | 'unmeasurable';
}

/**
 * おまかせ下書きの音量。**残す所だけ**（間を詰めたあとの音）を測って、-14 LUFS に揃う倍率を 1 つ決める。
 *
 * 下書きはクリップの音量（倍率 1 つ）で揃えるので、リミッタは通せない。
 * だから天井（-1 dBTP）を超えない所で止め、つまみの上限（200%）でも止める。
 * 届かなかったぶんは、書き出しの「音量（試験的）」がリミッタ込みで仕上げる。
 *
 * @param buffer 測った音（素材の `bufferStart` 秒から）
 * @param keep 残す範囲（素材の秒）。null なら全部
 */
export function draftVolume(buffer: AudioLike, bufferStart: number, keep: { start: number; end: number }[] | null): DraftVolume {
  const sr = buffer.sampleRate;
  const spans = (keep ?? [{ start: bufferStart, end: bufferStart + buffer.length / sr }])
    .map((r) => [Math.max(0, Math.round((r.start - bufferStart) * sr)), Math.min(buffer.length, Math.round((r.end - bufferStart) * sr))] as const)
    .filter(([a, b]) => b > a);
  const length = spans.reduce((n, [a, b]) => n + (b - a), 0);
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const src = buffer.getChannelData(c);
    const out = new Float32Array(length);
    let at = 0;
    for (const [a, b] of spans) {
      out.set(src.subarray(a, b), at);
      at += b - a;
    }
    channels.push(out);
  }
  const kept: AudioLike = { sampleRate: sr, numberOfChannels: buffer.numberOfChannels, length, getChannelData: (c) => channels[c] };
  return volumeFor(measureLoudness(kept));
}

/** 測った結果から、クリップの音量に入れる倍率を決める（`draftVolume` と、流して測る「おまかせで仕上げる」で共通）。 */
export function volumeFor(measurement: LoudnessMeasurement): DraftVolume {
  const plan = planLoudnessNormalization(measurement, { targetLufs: FINISH_TARGET_LUFS, truePeakCeilingDb: FINISH_CEILING_DB });
  if (plan.limitedBy === 'unmeasurable') return { volume: 1, beforeLufs: null, afterLufs: null, limitedBy: 'unmeasurable' };
  let volume = plan.gain;
  let limitedBy: DraftVolume['limitedBy'] = plan.limitedBy === 'peak' ? 'peak' : 'none';
  if (volume > DRAFT_MAX_VOLUME) {
    volume = DRAFT_MAX_VOLUME;
    limitedBy = 'max';
  }
  // つまみで読みやすいよう 1% 刻みに丸める（下へ丸めて、天井は超えない）。
  volume = Math.floor(volume * 100) / 100;
  const before = measurement.integratedLufs;
  return { volume, beforeLufs: before, afterLufs: before === null ? null : before + 20 * Math.log10(volume), limitedBy };
}
