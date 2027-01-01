/**
 * おまかせで仕上げる — 動画を並べたあとの決まった手順（間を詰める・音量・見せ方・見出し）を、1 回でまとめてやる。
 *
 * ここは計算だけ。音を測るのは engine/autoFinish.ts、画面は components/editor/AutoFinishDialog.tsx。
 * 1 つ 1 つの中身は、インスペクタから個別に使うものと同じ（tempo・audioFinish・threeBand）。
 * 全部を 1 回の操作で当てるので、「戻す」1 回で元に戻る。
 */

import { textClip, uid } from './factory';
import type { KitBands } from './kit';
import { goldenBands } from './layout';
import { partnerOf, reconcileLinks } from './links';
import { flattenNests, nestClips } from './nest';
import { tracksOf } from './ops';
import { cutRanges, removeRanges, type TimeRange } from './tempo';
import { buildThreeBand } from './threeBand';
import { appendTrack } from './tracks';
import type { Clip, Sequence, TextProps } from './types';

/** 横長の録画を、縦長の画面でどう見せるか。 */
export type FinishLook = 'cover' | 'blur' | 'three';

/** 覚えておく選び方（次も同じ選び方で始める）。 */
export interface FinishChoices {
  tempo: boolean;
  level: boolean;
  /** BGM を声より小さくする。古い設定には無い（無ければ、する）。 */
  music?: boolean;
  look: FinishLook;
}

/** 1 本のクリップについて、音を測って決めたこと。 */
export interface FinishPlan {
  clipId: string;
  /** 残す範囲（素材の秒）。null なら詰めない。 */
  keep: TimeRange[] | null;
  /** 音量（倍率）。null なら変えない。 */
  volume: number | null;
}

export interface FinishOptions {
  /** BGM の音量（クリップの id → 倍率）。 */
  music?: Map<string, number>;
  look: FinishLook;
  /** 3 段のときの切り抜き位置。無ければ中心から。 */
  bands?: Partial<KitBands>;
  /** 見出しの文字。空なら入れない。 */
  title: string;
  titleStyle: Omit<TextProps, 'content'> | null;
  /** 3 段をまとめるクリップの id（呼ぶ側で先に決める）。 */
  nestId: string;
}

export interface FinishResult {
  sequence: Sequence;
  /** 詰めた所の数・秒数。 */
  cuts: number;
  removed: number;
  /** 音量を変えたクリップの数。 */
  levelled: number;
  /** 声より小さくした BGM の数。 */
  quietedMusic: number;
  look: FinishLook;
  titled: boolean;
  /** 映像の終わりに合わせて短くした音（BGM）の数。 */
  trimmedMusic: number;
}

export type MediaSizeOf = (mediaId: string | null) => { width: number; height: number } | null;

/** BGM を映像の終わりで切るときの、フェードアウト（秒）。 */
export const MUSIC_FADE_SECONDS = 1;

const endOf = (c: Clip) => c.start + c.duration;
const isPortrait = (s: Sequence) => s.height > s.width;

/** 仕上げる相手: タイムラインに置いてある動画（時刻の順）。ロックした段は触らない。 */
export function finishTargets(sequence: Sequence): Clip[] {
  const locked = new Set(sequence.tracks.filter((t) => t.locked).map((t) => t.id));
  return sequence.clips.filter((c) => c.kind === 'video' && !!c.mediaId && !locked.has(c.trackId)).sort((a, b) => a.start - b.start);
}

/**
 * BGM を、声より何 LU 小さくするか。
 * WCAG 1.4.7（聞き取りやすさの基準。AAA）は「背景の音は声より 20 dB 以上小さく」。聞こえにくい人向けの厳しめの線なので、
 * 曲の雰囲気が残るよう、わずかに大きくしてある。
 */
export const MUSIC_BELOW_VOICE_LU = 18;
/** これより短い音は効果音とみなして触らない（秒）。 */
const MUSIC_MIN_SECONDS = 10;

/** BGM らしい音: 映像とつないでいない、動画の間に鳴る、短くない音のクリップ。 */
export function musicTargets(sequence: Sequence): Clip[] {
  const off = new Set(sequence.tracks.filter((t) => t.locked || t.muted).map((t) => t.id));
  const videos = finishTargets(sequence);
  return sequence.clips.filter(
    (c) => c.kind === 'audio' && !c.linkId && !c.muted && !!c.mediaId && !off.has(c.trackId) && c.duration >= MUSIC_MIN_SECONDS && videos.some((v) => v.start < endOf(c) && c.start < endOf(v)),
  );
}

/**
 * BGM の音量。`lufs` はもとの大きさ（倍率 1 のとき）、`voice` は仕上げたあとの声の大きさ。
 * もう十分に小さければ null（大きくはしない。自分で下げてあるものを戻さない）。
 */
export function musicVolume(current: number, lufs: number | null, voice: number | null): number | null {
  if (lufs === null || voice === null || !(current > 0)) return null;
  const target = voice - MUSIC_BELOW_VOICE_LU;
  if (lufs + 20 * Math.log10(current) <= target + 0.5) return null;
  return Math.max(0.01, Math.floor(10 ** ((target - lufs) / 20) * 100) / 100);
}

/** そのクリップの音を鳴らしている側（つないだ音があればそちら）。 */
export function soundOf(sequence: Sequence, clip: Clip): Clip {
  return partnerOf(sequence, clip) ?? clip;
}

/** 横長の素材か（縦長の画面に入れると、左右が切れる・絵が小さくなるもの）。 */
function isWide(clip: Clip, sizeOf: MediaSizeOf): boolean {
  const size = sizeOf(clip.mediaId);
  return !!size && size.width > size.height;
}

/**
 * 選べる見せ方。縦長の作品に横長の動画があるときだけ意味がある（無ければ空）。
 * 縦 3 段は映像の段を 3 つ使うので、映像の段に置いてあるものが全部横長の動画で、重なっていないときだけ。
 */
export function availableLooks(sequence: Sequence, sizeOf: MediaSizeOf): FinishLook[] {
  const targets = finishTargets(sequence);
  if (!isPortrait(sequence) || !targets.some((c) => isWide(c, sizeOf) && !c.crop.enabled)) return [];
  const videoTracks = new Set(tracksOf(sequence, 'video').map((t) => t.id));
  const onVideo = sequence.clips.filter((c) => videoTracks.has(c.trackId));
  const plain = onVideo.length === targets.length && targets.every((c) => isWide(c, sizeOf) && !c.crop.enabled);
  const apart = targets.every((c, i) => i === 0 || c.start >= endOf(targets[i - 1]) - 1e-6);
  return plain && apart ? ['cover', 'blur', 'three'] : ['cover', 'blur'];
}

/** 測った結果と選び方から、仕上げたシーケンスを作る。 */
export function applyFinish(sequence: Sequence, plans: FinishPlan[], options: FinishOptions, sizeOf: MediaSizeOf): FinishResult {
  const looks = availableLooks(sequence, sizeOf);
  const look: FinishLook = looks.includes(options.look) ? options.look : 'cover';
  const targets = new Set(finishTargets(sequence).map((c) => c.id));
  let seq = sequence;
  let cuts = 0;
  let removed = 0;
  let levelled = 0;
  let quietedMusic = 0;

  // 音量と見せ方は、切る前に入れる（詰めて分かれたかけらは、ここから写される）。
  const volumes = new Map<string, number>();
  for (const plan of plans) {
    const clip = seq.clips.find((c) => c.id === plan.clipId);
    if (!clip || plan.volume === null || !(plan.volume > 0)) continue;
    const sound = soundOf(seq, clip);
    if (Math.abs(sound.volume - plan.volume) > 0.005) levelled += 1;
    volumes.set(clip.id, plan.volume);
    volumes.set(sound.id, plan.volume);
  }
  for (const [id, volume] of options.music ?? []) {
    const clip = seq.clips.find((c) => c.id === id);
    if (!clip || Math.abs(clip.volume - volume) <= 0.005) continue;
    volumes.set(id, volume);
    quietedMusic += 1;
  }
  seq = {
    ...seq,
    clips: seq.clips.map((c) => {
      let next = c;
      const volume = volumes.get(c.id);
      if (volume !== undefined) next = { ...next, volume };
      if (look === 'blur' && targets.has(c.id) && isWide(c, sizeOf) && !c.crop.enabled) {
        next = { ...next, fit: 'contain', bgBlur: { ...next.bgBlur, enabled: true } };
      }
      return next;
    }),
  };

  // 間を詰める。後ろのクリップから（前のクリップの位置が動かないように）。
  const byStart = plans
    .map((plan) => ({ plan, clip: seq.clips.find((c) => c.id === plan.clipId) }))
    .filter((x): x is { plan: FinishPlan; clip: Clip } => !!x.clip && !!x.plan.keep)
    .sort((a, b) => b.clip.start - a.clip.start);
  for (const { plan, clip } of byStart) {
    const done = removeRanges(seq, clip.id, cutRanges(clip, plan.keep!));
    seq = done.sequence;
    cuts += done.count;
    removed += done.removed;
  }

  const videoIds = new Set(tracksOf(seq, 'video').map((t) => t.id));
  const end = seq.clips.filter((c) => videoIds.has(c.trackId)).reduce((m, c) => Math.max(m, endOf(c)), 0);
  const created: string[] = [];

  if (look === 'three') {
    const before = new Set(seq.clips.filter((c) => !videoIds.has(c.trackId)).map((c) => c.id));
    for (const piece of finishTargets(seq)) {
      const prev = seq;
      const media = sizeOf(piece.mediaId) ?? { width: seq.width, height: seq.height };
      seq = reconcileLinks(prev, buildThreeBand(prev, piece, media, { sources: options.bands }));
    }
    created.push(...seq.clips.filter((c) => !before.has(c.id)).map((c) => c.id));
  }

  const words = options.title.trim();
  const titled = words !== '' && options.titleStyle !== null && end > 0;
  if (titled) {
    // ほかの文字と重ならない段へ。空いた段が無ければ足す（字幕を上書きしないように）。
    let track = tracksOf(seq, 'text').find((t) => !t.locked && !seq.clips.some((c) => c.trackId === t.id))?.id;
    if (!track) {
      const added = appendTrack(seq, 'text');
      seq = added.sequence;
      track = added.trackId;
    }
    const bands = goldenBands(seq.height);
    const y = look === 'three' ? (bands.top.y + bands.top.h / 2) / seq.height - 0.5 : -0.32;
    const title = { ...textClip(track, 0, end, { ...options.titleStyle!, role: 'design', content: words }), id: uid('cl'), y };
    seq = { ...seq, clips: [...seq.clips, title] };
    if (look === 'three') created.push(title.id);
  }

  if (look === 'three' && created.length > 0) seq = nestClips(seq, created, '3分割', options.nestId).sequence;

  // 映像より長く残った BGM は、映像の終わりで切る（最後に黒い画面のまま音だけが続かないように）。
  let trimmedMusic = 0;
  if (end > 0) {
    const locked = new Set(seq.tracks.filter((t) => t.locked).map((t) => t.id));
    const clips: Clip[] = [];
    for (const c of seq.clips) {
      const music = c.kind === 'audio' && !c.linkId && !locked.has(c.trackId);
      if (!music || c.start >= end - 0.1 || endOf(c) <= end + 0.05) {
        clips.push(c);
        continue;
      }
      const duration = end - c.start;
      const fadeOut = Math.min(duration, Math.max(c.fadeOut, MUSIC_FADE_SECONDS));
      clips.push({ ...c, duration, fadeOut, fadeIn: Math.min(c.fadeIn, Math.max(0, duration - fadeOut)) });
      trimmedMusic += 1;
    }
    seq = { ...seq, clips };
  }

  return { sequence: seq, cuts, removed, levelled, quietedMusic, look, titled, trimmedMusic };
}

/**
 * 字幕を起こす相手（何も選んでいないとき）: タイムライン全体の、声の入っていそうなクリップ。
 * まとめたクリップ（3 分割など）の中も見る。時刻は外のタイムラインの秒。
 * 動画の音があれば、音だけのクリップ（BGM など）は起こさない。動画の音が無ければ、音のクリップを全部。
 */
export function captionTargets(sequence: Sequence): Clip[] {
  const flat = flattenNests(sequence);
  const mutedTracks = new Set(flat.tracks.filter((t) => t.muted).map((t) => t.id));
  const audible = flat.clips.filter((c) => c.mediaId && !c.muted && !mutedTracks.has(c.trackId) && (c.kind === 'video' || c.kind === 'audio'));
  const fromVideo = audible.filter((c) => {
    const partner = partnerOf(flat, c);
    // つないである音は音の側が鳴る。つないでいない映像は、自分で鳴る。
    return c.kind === 'audio' ? partner?.kind === 'video' : !partner;
  });
  return (fromVideo.length > 0 ? fromVideo : audible).sort((a, b) => a.start - b.start);
}
