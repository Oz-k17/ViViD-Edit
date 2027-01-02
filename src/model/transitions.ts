/**
 * 継ぎ目（くっついた 2 つの映像の境目）と、そこに付けるトランジション（計算だけ）。
 * トランジションは、継ぎ目の**後ろ側**のクリップが `transitionIn` として持つ。
 */

import { laneClips } from './laneWindow';
import type { Clip, Sequence, Transition } from './types';

export interface Seam {
  /** 後ろ側のクリップ（トランジションを持つ側）。 */
  clipId: string;
  /** 前側のクリップ。 */
  previousId: string;
  trackId: string;
  time: number;
}

const EPS = 0.02;

/** トランジションを付けられる継ぎ目。ロックした段は含めない。 */
export function seamsOf(sequence: Sequence): Seam[] {
  return sequence.tracks
    .filter((t) => t.kind === 'video' && !t.locked)
    .flatMap((track) => {
      const lane = laneClips(sequence.clips, track.id);
      return lane.flatMap(({ clip, joined }, i) =>
        joined ? [{ clipId: clip.id, previousId: lane[i - 1].clip.id, trackId: track.id, time: clip.start }] : [],
      );
    });
}

/**
 * 押したときに付ける先。
 *  - 映像を選んでいれば、その頭の継ぎ目（いくつでも）。頭に無ければ、終わりの継ぎ目
 *  - 選んでいなければ、再生位置にいちばん近い継ぎ目。同じ時刻で切れている段は一緒に（3 段の作品で 1 段だけ変わらないように）
 */
export function targetSeams(seams: Seam[], clips: Clip[], selection: string[], time: number): Seam[] {
  const picked = new Set(clips.filter((c) => selection.includes(c.id) && c.kind !== 'text' && c.kind !== 'audio').map((c) => c.id));
  if (picked.size > 0) {
    const heads = seams.filter((s) => picked.has(s.clipId));
    return heads.length > 0 ? heads : seams.filter((s) => picked.has(s.previousId));
  }
  let near: Seam | null = null;
  for (const s of seams) if (!near || Math.abs(s.time - time) < Math.abs(near.time - time)) near = s;
  return near ? seams.filter((s) => Math.abs(s.time - near.time) < EPS) : [];
}

/** ある段で、その時刻にいちばん近い継ぎ目。`within` 秒より遠ければ null。 */
export function seamNear(seams: Seam[], trackId: string, time: number, within: number): Seam | null {
  let near: Seam | null = null;
  for (const s of seams) {
    const far = Math.abs(s.time - time);
    if (s.trackId === trackId && far <= within && (!near || far < Math.abs(near.time - time))) near = s;
  }
  return near;
}

/** まとめて付ける。クリップより長いと切り替わりきらないので、クリップの長さまでに収める。 */
export function setTransition(sequence: Sequence, clipIds: string[], patch: Partial<Transition>): Sequence {
  const ids = new Set(clipIds);
  return {
    ...sequence,
    clips: sequence.clips.map((c) => {
      if (!ids.has(c.id)) return c;
      const next = { ...c.transitionIn, ...patch };
      return { ...c, transitionIn: { ...next, duration: Math.min(next.duration, c.duration) } };
    }),
  };
}
