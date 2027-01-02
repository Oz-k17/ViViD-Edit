/**
 * タイムラインで、いま画面に置くクリップを決める（計算だけ。描くのは MultiTimeline.tsx）。
 *
 * 20 分の録画の間を詰めると、350 か所 × 段の数だけクリップができる。全部を画面に置くと、選ぶ・拡大縮小・分割の
 * たびに千を超える要素を作り直し、遅い端末では 1 回で 1 秒以上固まる。見えている所と、その左右 1 画面ぶんだけを置く。
 */

import { clipEnd, type Clip } from './types';

export interface LaneWindow {
  /** タイムラインの左端からの位置（px）。 */
  from: number;
  to: number;
}

/** 見えている所と、その左右 1 画面ぶん。 */
export function laneWindow(left: number, width: number): LaneWindow {
  return { from: left - width, to: left + width * 2 };
}

/**
 * 送った量がこれより小さければ、置くものを決め直さない（少し送るたびに描き直さないように）。
 * 余白は 1 画面ぶんあるので、決め直すまでに空いた所は見えない。
 */
export function needsNewView(view: { left: number; width: number }, left: number, width: number): boolean {
  return Math.abs(view.width - width) >= 1 || Math.abs(view.left - left) >= Math.max(40, width / 3);
}

export interface LaneClip {
  clip: Clip;
  /** 前のクリップとくっついているか（継ぎ目の印を出すか）。 */
  joined: boolean;
}

/** 1 つの段のクリップを、時刻の順に。 */
export function laneClips(clips: Clip[], trackId: string): LaneClip[] {
  const own = clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
  return own.map((clip, i) => ({ clip, joined: i > 0 && Math.abs(clipEnd(own[i - 1]) - clip.start) < 0.02 }));
}

/** 範囲にかかるものと、`keep` が真のもの（掴んでいる・選んでいるクリップ）。 */
export function inWindow(list: LaneClip[], pps: number, window: LaneWindow, keep: (id: string) => boolean): LaneClip[] {
  const from = window.from / pps;
  const to = window.to / pps;
  return list.filter(({ clip }) => (clip.start < to && clipEnd(clip) > from) || keep(clip.id));
}
