/**
 * 映像エフェクトの組み合わせ（自分で作って、名前を付けて取っておくもの）。作る画面は pages/craft/EffectEditor.tsx。
 */

import { SLOW_IN_TIMING } from './effects';
import { uid } from './factory';
import type { Clip, Effect, Sequence } from './types';

/** id を持たない、組み合わせの 1 つぶん。id はクリップに付けるときに振る。 */
export type EffectPart = Omit<Effect, 'id'>;

export const partsOf = (effects: Effect[]): EffectPart[] => effects.map(({ type, intensity, timing, keys }) => ({ type, intensity, ...(timing ? { timing } : {}), ...(keys ? { keys } : {}) }));

/**
 * 組み合わせを付ける。同じ種類のエフェクトは置き換える（2 回押しても重ならない）。ほかの種類は残す。
 */
export function addEffectSet(effects: Effect[], parts: EffectPart[]): Effect[] {
  const types = new Set(parts.map((p) => p.type));
  return [...effects.filter((e) => !types.has(e.type)), ...parts.map((p) => ({ ...structuredClone(p), id: uid('fx') }))];
}

/** エフェクトを付けられるクリップ（映像・画像・まとめたクリップ）。 */
export const takesEffects = (c: Clip) => c.kind === 'video' || c.kind === 'image' || c.kind === 'nest';

export function applyEffectSet(sequence: Sequence, clipIds: string[], parts: EffectPart[]): Sequence {
  const ids = new Set(clipIds);
  return { ...sequence, clips: sequence.clips.map((c) => (ids.has(c.id) && takesEffects(c) ? { ...c, effects: addEffectSet(c.effects, parts) } : c)) };
}

const punch = { start: 0, duration: 0.35, attack: 0.05, release: 0.25 };

/** 作り始めの土台。 */
export const EFFECT_STARTS: { key: string; label: string; effects: EffectPart[] }[] = [
  { key: 'punch', label: 'ツッコミ（寄る＋揺れ）', effects: [{ type: 'zoom', intensity: 0.35, timing: punch }, { type: 'shake', intensity: 0.5, timing: { start: 0, duration: 0.4, attack: 0, release: 0.3 } }] },
  { key: 'memory', label: '回想', effects: [{ type: 'sepia', intensity: 0.45 }, { type: 'saturate', intensity: 0.35 }, { type: 'vignette', intensity: 0.5 }] },
  { key: 'horror', label: 'ホラー', effects: [{ type: 'saturate', intensity: 0.15 }, { type: 'brightness', intensity: 0.32 }, { type: 'contrast', intensity: 0.68 }, { type: 'vignette', intensity: 0.85 }] },
  { key: 'suspense', label: 'じわじわ迫る', effects: [{ type: 'zoom', intensity: 0.4, timing: SLOW_IN_TIMING }, { type: 'vignette', intensity: 0.7, timing: SLOW_IN_TIMING }] },
  { key: 'dream', label: 'ゆめの中', effects: [{ type: 'blur', intensity: 0.06 }, { type: 'brightness', intensity: 0.58 }, { type: 'saturate', intensity: 0.6 }] },
  { key: 'flash', label: '一瞬ぼける', effects: [{ type: 'blur', intensity: 0.3, timing: punch }, { type: 'zoom', intensity: 0.2, timing: punch }] },
];
