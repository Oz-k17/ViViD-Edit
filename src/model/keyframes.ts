/**
 * キーフレーム（時刻ごとの値）。計算だけで、画面にも canvas にも依存しない。
 *
 * 使う所は 3 つ: テロップの位置や大きさ（`Clip.keys`）・映像エフェクトの強さ（`Effect.keys`）・自分で作る動き（`TextMotion.keys`）。
 *
 * - 時刻はクリップの頭からの秒。頭を切ったら、切った分だけずらす（`headCut`）。**見えなくなったキーも捨てない**
 *   （切ってから戻すと、元どおりになる。割った 2 本は、つなげて見ると割る前と同じに動く）。
 * - テロップの値は、もとの値（`Clip.x` など）からの**ずれ・倍率**で持つ。動きを付けたあとで、まとめて位置を変えても
 *   （字幕をそろえて下へ、など）、動きはその場所でそのまま続く。
 */

import type { Clip } from './types';

export type KeyEase = 'smooth' | 'linear' | 'in' | 'out' | 'hold';

export interface Key {
  t: number;
  v: number[];
  /** このキーから次のキーまでの進み方。無ければ smooth。 */
  ease?: KeyEase;
}

export const EASE_LABELS: Record<KeyEase, string> = {
  smooth: 'なめらか',
  linear: '一定',
  in: 'だんだん速く',
  out: 'だんだん遅く',
  hold: 'パッと切り替え',
};

function easeAt(ease: KeyEase | undefined, u: number): number {
  switch (ease) {
    case 'linear':
      return u;
    case 'in':
      return u ** 3;
    case 'out':
      return 1 - (1 - u) ** 3;
    case 'hold':
      return 0;
    default:
      return u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
  }
}

/** その時刻の値。最初のキーより前は最初の値、最後のキーより後は最後の値のまま。 */
export function sampleKeys(keys: Key[], t: number): number[] {
  const first = keys[0];
  if (t <= first.t) return first.v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  let i = 0;
  while (keys[i + 1].t <= t) i += 1;
  const a = keys[i];
  const b = keys[i + 1];
  const e = easeAt(a.ease, (t - a.t) / (b.t - a.t));
  return a.v.map((v, k) => v + (b.v[k] - v) * e);
}

const near = (a: number, b: number, gap: number) => Math.abs(a - b) <= gap;

export const keyAt = (keys: Key[] | undefined, t: number, gap: number): Key | undefined => keys?.find((k) => near(k.t, t, gap));

/** キーを打つ。同じ所（gap 以内）にあれば、値だけを入れ替える（進み方と時刻は残す）。 */
export function putKey(keys: Key[], t: number, v: number[], gap: number): Key[] {
  const same = keyAt(keys, t, gap);
  if (same) return keys.map((k) => (k === same ? { ...k, v } : k));
  // 区間の途中に打っても、前後の進み方は変えない。
  const before = [...keys].reverse().find((k) => k.t < t);
  return [...keys, { t, v, ...(before?.ease ? { ease: before.ease } : {}) }].sort((a, b) => a.t - b.t);
}

/** `from` にあるキーを `to` へ動かす。 */
export const moveKey = (keys: Key[], from: number, to: number, gap: number): Key[] =>
  keys.map((k) => (near(k.t, from, gap) ? { ...k, t: to } : k)).sort((a, b) => a.t - b.t);

export const shiftKeys = (keys: Key[], by: number): Key[] => keys.map((k) => ({ ...k, t: k.t + by }));

/** いま通っている区間の頭のキー（次のキーがあるときだけ）。 */
export function segmentAt(keys: Key[] | undefined, t: number, gap: number): Key | undefined {
  if (!keys) return undefined;
  return keys.find((k, i) => k.t <= t + gap && i < keys.length - 1 && keys[i + 1].t > t + gap);
}

// ---------- 姿（位置・大きさ・…）の組 ----------

export type PoseProp = 'position' | 'scale' | 'ratio' | 'rotate' | 'opacity' | 'anchor';
export type PoseTracks = Partial<Record<PoseProp, Key[]>>;

/** もとの値と、キーフレーム。テロップのクリップがこの形をしている。 */
export interface Posed {
  x: number;
  y: number;
  scale: number;
  rotate: number;
  opacity: number;
  /** 水平比率（1 で元の形）。無ければ「縦横比を固定」。 */
  ratio?: number;
  /** 回す・伸び縮みする中心。文字の塊の中央からのずれ（塊の大きさに対する割合。-0.5 が左端・上端）。 */
  anchor?: { x: number; y: number };
  keys?: PoseTracks;
}

/** 何も動かしていないときの、ずれ・倍率。 */
const REST: Record<PoseProp, number[]> = { position: [0, 0], scale: [1], ratio: [1], rotate: [0], opacity: [1], anchor: [0, 0] };
/** 倍率で重ねるもの（ほかは足す）。 */
const TIMES = new Set<PoseProp>(['scale', 'ratio', 'opacity']);

export const POSE_PROPS = Object.keys(REST) as PoseProp[];
export const restOf = (prop: PoseProp): number[] => REST[prop];

function baseOf(p: Posed, prop: PoseProp): number[] {
  switch (prop) {
    case 'position':
      return [p.x, p.y];
    case 'anchor':
      return [p.anchor?.x ?? 0, p.anchor?.y ?? 0];
    case 'ratio':
      return [p.ratio ?? 1];
    default:
      return [p[prop]];
  }
}

function withBase<T extends Posed>(p: T, prop: PoseProp, v: number[]): T {
  if (prop === 'position') return { ...p, x: v[0], y: v[1] };
  if (prop === 'anchor') return { ...p, anchor: { x: v[0], y: v[1] } };
  return { ...p, [prop]: v[0] };
}

function withTrack<T extends Posed>(p: T, prop: PoseProp, keys: Key[] | null): T {
  const tracks = { ...p.keys };
  if (keys && keys.length > 0) tracks[prop] = keys;
  else delete tracks[prop];
  return { ...p, keys: Object.keys(tracks).length > 0 ? tracks : undefined };
}

/** もとの値からの、ずれ・倍率。 */
export const offsetAt = (p: Pick<Posed, 'keys'>, prop: PoseProp, t: number): number[] => {
  const keys = p.keys?.[prop];
  return keys?.length ? sampleKeys(keys, t) : REST[prop];
};

/** その時刻の、実際の値。 */
export function valueAt(p: Posed, prop: PoseProp, t: number): number[] {
  const k = offsetAt(p, prop, t);
  return baseOf(p, prop).map((b, i) => (TIMES.has(prop) ? b * k[i] : b + k[i]));
}

/** 値を変える。キーが打ってある項目なら、その時刻のキーとして（無ければ打って）覚える。 */
export function setValue<T extends Posed>(p: T, prop: PoseProp, t: number, value: number[], gap: number): T {
  let keys = p.keys?.[prop];
  if (!keys?.length) return withBase(p, prop, value);
  let base = baseOf(p, prop);
  if (TIMES.has(prop) && Math.abs(base[0]) < 1e-6) {
    // もとが 0 だと、何倍しても 0 のまま。もとを 1 にして、いままでのキーを 0 にする。
    keys = keys.map((k) => ({ ...k, v: [0] }));
    base = [1];
    p = withBase(p, prop, base);
  }
  return withTrack(p, prop, putKey(keys, t, value.map((v, i) => (TIMES.has(prop) ? v / base[i] : v - base[i])), gap));
}

const addKey = <T extends Posed>(p: T, prop: PoseProp, t: number, gap: number): T => withTrack(p, prop, putKey(p.keys?.[prop] ?? [], t, offsetAt(p, prop, t), gap));

function dropKey<T extends Posed>(p: T, prop: PoseProp, t: number, gap: number): T {
  const keys = p.keys?.[prop];
  if (!keys) return p;
  const left = keys.filter((k) => !near(k.t, t, gap));
  // 最後の 1 つを外したら、見えていた姿のまま止める。
  return left.length > 0 ? withTrack(p, prop, left) : withTrack(withBase(p, prop, valueAt(p, prop, t)), prop, null);
}

export const toggleKey = <T extends Posed>(p: T, prop: PoseProp, t: number, gap: number): T => (keyAt(p.keys?.[prop], t, gap) ? dropKey(p, prop, t, gap) : addKey(p, prop, t, gap));

/** キーのある時刻（どれかの項目にあるもの全部。早い順）。 */
export function keyTimes(tracks: PoseTracks | undefined, gap = 1e-3): number[] {
  const all = Object.values(tracks ?? {}).flatMap((keys) => keys.map((k) => k.t));
  return all.sort((a, b) => a - b).filter((t, i, list) => i === 0 || t - list[i - 1] > gap);
}

const usedProps = (p: Posed) => POSE_PROPS.filter((prop) => p.keys?.[prop]?.length);

/**
 * まとめて打つ・外す。そこにキーがあれば全部外し、無ければ動いている項目の全部に打つ。
 * まだ 1 つも無ければ、位置・大きさ・回転・不透明度に打つ（あとはどれを動かしても、そのまま動きになる）。
 */
export function toggleAll<T extends Posed>(p: T, t: number, gap: number): T {
  const used = usedProps(p);
  const here = used.filter((prop) => keyAt(p.keys?.[prop], t, gap));
  if (here.length > 0) return here.reduce((q, prop) => dropKey(q, prop, t, gap), p);
  const props: PoseProp[] = used.length > 0 ? used : ['position', 'scale', 'rotate', 'opacity', ...(p.ratio !== undefined ? (['ratio'] as const) : [])];
  return props.reduce((q, prop) => addKey(q, prop, t, gap), p);
}

const mapTracks = (tracks: PoseTracks, fn: (keys: Key[]) => Key[]): PoseTracks =>
  Object.fromEntries(Object.entries(tracks).map(([prop, keys]) => [prop, fn(keys)]));

export const moveKeys = <T extends Posed>(p: T, from: number, to: number, gap: number): T => (p.keys ? { ...p, keys: mapTracks(p.keys, (keys) => moveKey(keys, from, to, gap)) } : p);

/** いま通っている区間の進み方を変える。 */
export const setEase = <T extends Posed>(p: T, t: number, ease: KeyEase, gap: number): T =>
  p.keys
    ? {
        ...p,
        keys: mapTracks(p.keys, (keys) => {
          const from = segmentAt(keys, t, gap);
          return from ? keys.map((k) => (k === from ? { ...k, ease } : k)) : keys;
        }),
      }
    : p;

/** いま通っている区間の進み方（動いている項目が無ければ null）。 */
export function easeOf(tracks: PoseTracks | undefined, t: number, gap: number): KeyEase | null {
  for (const prop of POSE_PROPS) {
    const from = segmentAt(tracks?.[prop], t, gap);
    if (from) return from.ease ?? 'smooth';
  }
  return null;
}

/** キーを全部外す（その時刻の姿のまま止める）。 */
export const clearKeys = <T extends Posed>(p: T, t: number): T => usedProps(p).reduce((q, prop) => withTrack(withBase(q, prop, valueAt(q, prop, t)), prop, null), p);

/** 縦横比を固定する・外す。 */
export function lockRatio<T extends Posed>(p: T, locked: boolean): T {
  if (!locked) return { ...p, ratio: p.ratio ?? 1 };
  return { ...withTrack(p, 'ratio', null), ratio: undefined };
}

// ---------- クリップを切ったとき ----------

const mapClipKeys = (clip: Clip, fn: (keys: Key[]) => Key[]): Clip => {
  if (!clip.keys && !clip.effects.some((e) => e.keys)) return clip;
  return {
    ...clip,
    ...(clip.keys ? { keys: mapTracks(clip.keys, fn) } : {}),
    effects: clip.effects.map((e) => (e.keys ? { ...e, keys: fn(e.keys) } : e)),
  };
};

/** 頭を `seconds` 切った（負なら伸ばした）ときの、キーの付け替え。キーは画面の同じ時刻に残る。 */
export const headCut = (clip: Clip, seconds: number): Clip => (Math.abs(seconds) < 1e-9 ? clip : mapClipKeys(clip, (keys) => shiftKeys(keys, -seconds)));

/** 途中の [from, to)（クリップの頭からの秒）を抜いて詰めたとき。頭から抜いたのなら `headCut` と同じ。 */
export function spanCut(clip: Clip, from: number, to: number): Clip {
  if (from <= 1e-9) return headCut(clip, to - Math.min(0, from));
  return mapClipKeys(clip, (keys) => {
    const before = keys.filter((k) => k.t < from);
    const after = keys.filter((k) => k.t > to).map((k) => ({ ...k, t: k.t - (to - from) }));
    const lost = keys.filter((k) => k.t >= from && k.t <= to).at(-1);
    // 抜いた中にキーがあったら、抜いた終わりの姿を継ぎ目に置く（そこへ向かう動きが、途中で止まらないように）。
    return [...before, ...(lost ? [{ ...lost, t: from, v: sampleKeys(keys, to) }] : []), ...after];
  });
}

/** 速さを変えて長さが変わったとき（`ratio` は新しい長さ ÷ 前の長さ）。 */
export const stretchKeys = (clip: Clip, ratio: number): Clip => mapClipKeys(clip, (keys) => keys.map((k) => ({ ...k, t: k.t * ratio })));

/** 1 つのテロップの動きを、ほかのテロップへ写す（位置や大きさはそれぞれのまま）。 */
export function copyKeys(clips: Clip[], fromId: string, ids: string[]): Clip[] {
  const tracks = clips.find((c) => c.id === fromId)?.keys;
  return clips.map((c) => {
    if (c.id === fromId || !ids.includes(c.id) || c.kind !== 'text') return c;
    const next: Clip = { ...c };
    if (tracks) next.keys = structuredClone(tracks);
    else delete next.keys;
    return next;
  });
}
