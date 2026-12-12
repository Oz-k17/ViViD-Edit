/**
 * テンポ（間を詰める）の計画。音の大きさだけで見るか、声らしさで見るか。
 *
 * 音の大きさだけ（`level`）だと、BGM やゲームの音が録画に混ざっている素材では、しゃべっていない所も
 * 「鳴っている」とみなされて、間がほとんど見つからない。`speech` は声らしさ（音節の速さの揺れ・音色）
 * で見るので、BGM の下の間も見つけられる（試作置き場の無音カットで、正解の分かっている素材を使って
 * 線を合わせたもの。`analysis/audio/silence.ts` の注）。声らしさの計算（FFT）は重いので、使うときだけ。
 */

import { analyzeFeatures, type FeatureTrack } from '../analysis/audio/features';
import type { LoudnessTrack } from '../analysis/audio/loudness';
import { planJetCut, type JetCutPlan } from '../analysis/audio/silence';
import type { AudioLike } from '../analysis/audio/loudness';
import { tempoOptions } from '../model/tempo';

export type { FeatureTrack };

/** 声らしさの列を作る（重い。「声だけを見る」を選んだときだけ）。 */
export function voiceFeatures(buffer: AudioLike, track: LoudnessTrack): FeatureTrack {
  return analyzeFeatures(buffer, track);
}

/** つまみの値と見方から、間を詰める計画を立てる。features が無ければ音の大きさだけで見る。 */
export function tempoPlan(track: LoudnessTrack, amount: number, features: FeatureTrack | null): JetCutPlan {
  const opts = tempoOptions(amount);
  if (!features) return planJetCut(track, { mode: 'level', ...opts });
  return planJetCut(
    track,
    { mode: 'speech', ...opts },
    features.speechScore,
    features.shapeChange,
    features.envelopeChange,
    features.envelopeFlux,
    features.lowLevel,
    features.lowModulationDepth,
    features.lowLevelSkew,
    features.lowEnergyDepth,
  );
}
