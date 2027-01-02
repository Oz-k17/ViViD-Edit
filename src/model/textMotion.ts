/**
 * 自分で作る、テロップの動き（計算だけ。描くのは engine/renderer.ts、作る画面は pages/craft/MotionEditor.tsx）。
 *
 * 「はじめの姿」（大きさ・位置・傾き）から、ふつうの姿へ向かう。行き過ぎてから戻る量と、揺り戻しの回数で、弾み方が決まる。
 * 動きはテロップ自身が持つ（保存した動きを消しても・別の端末で開いても、付けたテロップは変わらない）。
 */

import { keyTimes, sampleKeys, restOf, type Key, type PoseProp, type PoseTracks } from './keyframes';
import { splitTextContent, type TextAnimation, type TextProps } from './types';

export type MotionOut = 'fade' | 'cut' | 'reverse';

export interface TextMotion {
  /** はじめの大きさ（1 がふつう）。 */
  scale: number;
  /** はじめの位置のずれ（画面の幅 1080 を基準にした px）。 */
  x: number;
  y: number;
  /** はじめの傾き（度）。 */
  rotate: number;
  /** ふつうの姿を、どれだけ行き過ぎるか（0.2 なら 120% までふくらむ）。 */
  over: number;
  /** 行き過ぎたあと、揺り戻す回数。 */
  swings: number;
  /** 透けた所から出てくるか。 */
  fade: boolean;
  /** 1 文字ごとの遅れ（秒）。0 ならまとめて。 */
  each: number;
  /** 消えるとき。reverse は、出てきたときの逆をたどる。 */
  out: MotionOut;
  /**
   * キーフレームで決めた動き。時刻は 0〜1（動きの長さに対する割合）、位置は px。最後（1）は必ずふつうの姿。
   * あれば、はじめの姿と弾み方（scale 〜 fade）の代わりに使う。
   */
  keys?: PoseTracks;
}

const BASE: TextMotion = { scale: 1, x: 0, y: 0, rotate: 0, over: 0, swings: 0, fade: true, each: 0, out: 'fade' };

/** 作り始めの土台。`from` は、もとからある動きのうち、これに近いもの。 */
export const MOTION_STARTS: { key: string; label: string; duration: number; motion: TextMotion; from?: TextAnimation }[] = [
  { key: 'pop', label: 'ポップ', duration: 0.4, motion: { ...BASE, scale: 0.6, over: 0.05 }, from: 'pop' },
  { key: 'puku', label: 'ぷくっと大きく', duration: 0.42, motion: { ...BASE, scale: 0.3, over: 0.2, swings: 1 } },
  { key: 'pa', label: 'パッと速く', duration: 0.18, motion: { ...BASE, scale: 0.75, over: 0.1, fade: false } },
  { key: 'don', label: 'ドンと着地', duration: 0.36, motion: { ...BASE, scale: 1.7, over: 0.1, swings: 1 }, from: 'zoom' },
  { key: 'each', label: '1 文字ずつポップ', duration: 0.28, motion: { ...BASE, scale: 0.3, over: 0.2, swings: 1, each: 0.055 } },
  { key: 'up', label: '下から弾む', duration: 0.45, motion: { ...BASE, y: 160, over: 0.18, swings: 1 }, from: 'slideUp' },
  { key: 'down', label: '上から落ちる', duration: 0.5, motion: { ...BASE, y: -220, over: 0.14, swings: 2 }, from: 'bounce' },
  { key: 'side', label: '横からすべる', duration: 0.35, motion: { ...BASE, x: 320, over: 0.05 }, from: 'slideLeft' },
  { key: 'spin', label: '回りながら', duration: 0.5, motion: { ...BASE, scale: 0.2, rotate: -140, over: 0.12, swings: 1 } },
  { key: 'wave', label: '1 文字ずつ跳ねる', duration: 0.35, motion: { ...BASE, y: 90, over: 0.3, swings: 1, each: 0.05 } },
];

export const DEFAULT_MOTION: TextMotion = MOTION_STARTS[1].motion;

/** いまの動きを、作り直しの土台にする。近いものが無ければ「ポップ」から。 */
export function motionOf(text: Pick<TextProps, 'animation' | 'animationDuration' | 'motion'>): { motion: TextMotion; duration: number } {
  if (text.animation === 'custom' && text.motion) return { motion: { ...BASE, ...text.motion }, duration: text.animationDuration };
  const mirror: Partial<Record<TextAnimation, Partial<TextMotion>>> = {
    fade: {},
    rise: { y: 36 },
    slideDown: { y: -110 },
    slideRight: { x: -220 },
  };
  const near = mirror[text.animation];
  const start = MOTION_STARTS.find((s) => s.from === text.animation)?.motion ?? MOTION_STARTS[0].motion;
  return { motion: near ? { ...BASE, ...near } : { ...start }, duration: text.animationDuration };
}

export interface MotionPose {
  scale: number;
  x: number;
  y: number;
  rotate: number;
  alpha: number;
  /** 水平比率と、回す・伸び縮みする中心（キーフレームの動きだけが使う）。 */
  ratio: number;
  ax: number;
  ay: number;
}

const SETTLED: MotionPose = { scale: 1, x: 0, y: 0, rotate: 0, alpha: 1, ratio: 1, ax: 0, ay: 0 };

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** 揺り戻すたびに、行き過ぎる量はこれだけ小さくなる。 */
const DAMP = 0.4;
const SWING_LENGTH = 0.75;

/** 進み具合 t（0〜1）での姿。1 でちょうどふつうの姿になる。 */
export function motionPose(m: TextMotion, t: number): MotionPose {
  if (t >= 1) return SETTLED;
  if (m.keys) return keyedPose(m.keys, t);
  const at = clamp01(t);
  const alpha = m.fade ? Math.min(1, at * 3.5) : at > 0 || m.scale > 0 ? 1 : 0;
  const over = Math.max(0, m.over);
  // 頂点の並び: はじめ → 1+over → 1-over×0.4 → … → 1
  const peaks = over > 0 ? Array.from({ length: Math.round(m.swings) + 1 }, (_, i) => over * (i % 2 ? -1 : 1) * DAMP ** i) : [];
  const ends = [...peaks, 0];
  const total = 1 + SWING_LENGTH * (ends.length - 1);
  const pos = at * total;
  // 縮みながら出るもの（ドン）は、行き過ぎると小さくなる。
  const dir = m.scale > 1 ? -1 : 1;
  // 動いて出るだけのもの（下から弾む など）は、位置だけが弾む。
  const grows = m.scale !== 1 || (m.x === 0 && m.y === 0 && m.rotate === 0);
  let scale: number;
  let q: number;
  if (pos < 1) {
    const e = 1 - (1 - pos) ** 3;
    scale = m.scale + (1 + dir * ends[0] - m.scale) * e;
    q = (1 + ends[0]) * e;
  } else {
    const i = Math.min(ends.length - 1, 1 + Math.floor((pos - 1) / SWING_LENGTH));
    const u = clamp01((pos - 1) / SWING_LENGTH - (i - 1));
    const extra = ends[i - 1] + (ends[i] - ends[i - 1]) * (u * u * (3 - 2 * u));
    scale = 1 + dir * extra;
    q = 1 + extra;
  }
  return { scale: grows ? Math.max(0.001, scale) : 1, x: m.x * (1 - q), y: m.y * (1 - q), rotate: m.rotate * (1 - q), alpha, ratio: 1, ax: 0, ay: 0 };
}

/** 最後はふつうの姿になるよう、おわりのキーを足す。 */
export const withEnd = (tracks: PoseTracks): PoseTracks =>
  Object.fromEntries(Object.entries(tracks).map(([prop, keys]) => [prop, [...keys, { t: 1, v: restOf(prop as PoseProp) }]]));

function keyedPose(tracks: PoseTracks, t: number): MotionPose {
  const at = (prop: PoseProp) => {
    const keys = tracks[prop];
    return keys?.length ? sampleKeys([...keys, { t: 1, v: restOf(prop) }], t) : restOf(prop);
  };
  const [x, y] = at('position');
  const [ax, ay] = at('anchor');
  return { scale: Math.max(0.001, at('scale')[0]), x, y, rotate: at('rotate')[0], alpha: Math.max(0, Math.min(1, at('opacity')[0])), ratio: Math.max(0.001, at('ratio')[0]), ax, ay };
}

/** つまみで決めた動きを、そのままキーフレームにする（ここから直し始められるように）。 */
export function motionKeys(m: TextMotion): PoseTracks {
  const count = m.over > 0 ? Math.round(m.swings) + 1 : 0;
  const total = 1 + SWING_LENGTH * count;
  const times = [0, ...Array.from({ length: count }, (_, i) => (1 + SWING_LENGTH * i) / total)];
  const poses = times.map((t) => ({ t, p: motionPose({ ...m, keys: undefined }, t) }));
  const track = (pick: (p: MotionPose) => number[]): Key[] => poses.map(({ t, p }, i) => ({ t, v: pick(p), ease: i === 0 ? 'out' : 'smooth' }));
  const moves = (keys: Key[], rest: number[]) => keys.some((k) => k.v.some((v, i) => Math.abs(v - rest[i]) > 1e-6));
  const all: PoseTracks = { position: track((p) => [p.x, p.y]), scale: track((p) => [p.scale]), rotate: track((p) => [p.rotate]) };
  if (m.fade) all.opacity = [{ t: 0, v: [0], ease: 'linear' }, { t: 0.28, v: [1] }];
  return Object.fromEntries(Object.entries(all).filter(([prop, keys]) => moves(keys, restOf(prop as PoseProp))));
}

/** 文字の単位に分ける（結合した絵文字や濁点を割らない）。 */
export function graphemes(text: string): string[] {
  type Segmenter = { segment(s: string): Iterable<{ segment: string }> };
  const Seg = (Intl as unknown as { Segmenter?: new (l: string, o: object) => Segmenter }).Segmenter;
  return Seg ? Array.from(new Seg('ja', { granularity: 'grapheme' }).segment(text), (s) => s.segment) : Array.from(text);
}

/** 1 文字ずつ出すときに数える文字（空白と改行は数えない）。登録した絵文字は 1 文字。 */
export function glyphCount(content: string): number {
  return splitTextContent(content).reduce((n, s) => n + ('emoji' in s ? 1 : graphemes(s.text).filter((g) => g.trim() !== '').length), 0);
}

export interface MotionTimes {
  /** 1 文字（まとめてなら全体）が動く長さ。 */
  one: number;
  /** 1 文字ごとの遅れ。 */
  each: number;
  /** 全部が出きるまで。 */
  enter: number;
  /** 消え始めから終わりまで。 */
  leave: number;
}

/** テロップの長さに収まるように決めた、動きの時刻。短いテロップでは、遅れを詰める。 */
export function motionTimes(m: TextMotion, seconds: number, duration: number, glyphs: number): MotionTimes {
  const one = Math.max(0.05, Math.min(seconds, duration / 2));
  const leave = m.out === 'cut' ? 0 : m.out === 'reverse' ? Math.min(one, duration / 2) : Math.min(0.25, duration / 2);
  const gaps = Math.max(0, glyphs - 1);
  const each = gaps === 0 ? 0 : Math.max(0, Math.min(m.each, (duration - leave - one) / gaps));
  return { one, each, enter: one + each * gaps, leave };
}

/** その動きが出きるまでの秒数（どの種類でも）。 */
export function entranceSeconds(text: TextProps, duration: number): number {
  if (text.animation !== 'custom') return text.animationDuration;
  return motionTimes(text.motion ?? DEFAULT_MOTION, text.animationDuration, duration, glyphCount(text.content)).enter;
}

export function sameMotion(a: TextMotion | null | undefined, b: TextMotion): boolean {
  return !!a && (Object.keys(BASE) as (keyof TextMotion)[]).every((k) => a[k] === b[k]) && JSON.stringify(a.keys ?? null) === JSON.stringify(b.keys ?? null);
}

/** 保存するときの端数（つまみの誤差）を落とす。 */
export function tidyMotion(m: TextMotion): TextMotion {
  const r = (v: number, d: number) => Number(v.toFixed(d));
  const keys = m.keys && keyTimes(m.keys).length > 0 ? Object.fromEntries(Object.entries(m.keys).map(([prop, list]) => [prop, list.map((k) => ({ ...k, t: r(k.t, 4), v: k.v.map((v) => r(v, 4)) }))])) : undefined;
  const { keys: _old, ...rest } = m;
  return { ...rest, ...(keys ? { keys } : {}), scale: r(m.scale, 2), x: Math.round(m.x), y: Math.round(m.y), rotate: Math.round(m.rotate), over: r(m.over, 2), swings: Math.round(m.swings), each: r(m.each, 3) };
}
