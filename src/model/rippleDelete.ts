/**
 * 消し方（編集画面の「削除」「詰めて削除」）。
 *
 * 詰めて削除は、選んだクリップの**時間ごと**抜く。以前は選んだ段（とつないだ音）しか動かさなかったので、
 * 3 段に組んだ動画では 1 段だけが消えて残りの 2 段が映り続け、字幕も元の時刻に取り残されていた。
 *
 *  - 選んだものが見出し・字幕・映像のどれでも、いくつあっても、その時間を全部つなげて抜く（一部だけ詰めると、穴が残る）
 *  - 一緒に抜く: 同じ録画を同じ時刻で重ねたもの（3 段の帯・見せ場の顔）、つないだ音、テロップ、印
 *  - 動かさない: BGM などのつないでいない音、ロックした段
 *  - 別の映像が重なっている所（本編の上の差し込みなど）を消すときは、本編を切らないよう、これまでどおりその段だけを詰める
 */

import { spanCut } from './keyframes';
import { removeClips, splitOne } from './ops';
import type { TimeRange } from './tempo';
import { clipEnd, type Clip, type Sequence } from './types';

const EPS = 1e-3;
/** 'keep' … 穴を残す / 'easy' … かんたん表示の「削除」（映像は詰める。テロップは消すだけ） / 'ripple' … 詰めて削除 */
export type DeleteMode = 'keep' | 'easy' | 'ripple';

const isPicture = (c: Clip) => c.kind === 'video' || c.kind === 'image' || c.kind === 'nest';
/** 作品のこの割合より長くかかるテロップ（全体に出す見出しなど）は、時間を抜かずに、それだけを消す。 */
const WHOLE = 0.9;

/** 同じ録画の、同じ所を同じ時刻に映しているか（長さや切れ目は違ってよい）。 */
function sameFootage(a: Clip, b: Clip): boolean {
  if (!a.mediaId || a.mediaId !== b.mediaId) return false;
  const speed = a.speed || 1;
  return Math.abs(speed - (b.speed || 1)) < 1e-6 && Math.abs(a.start - a.sourceIn / speed - (b.start - b.sourceIn / speed)) < 0.02;
}

const overlaps = (c: Clip, r: TimeRange) => c.start < r.end - EPS && clipEnd(c) > r.start + EPS;

export function deleteClips(sequence: Sequence, picked: string[], mode: DeleteMode): Sequence {
  if (mode === 'keep') return removeClips(sequence, picked, false);
  const locked = new Set(sequence.tracks.filter((t) => t.locked).map((t) => t.id));
  const chosen = sequence.clips.filter((c) => picked.includes(c.id));
  const byLink = (c: Clip) => (c.kind === 'audio' && c.linkId ? sequence.clips.find((p) => p.linkId === c.linkId && isPicture(p)) : undefined);

  // 時間ごと抜く範囲を集める。集められないものは、これまでどおりの消し方へ。
  const ranges: TimeRange[] = [];
  const rest: string[] = [];
  const total = sequence.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  for (const clip of chosen) {
    const picture = byLink(clip) ?? clip;
    const range = { start: picture.start, end: clipEnd(picture) };
    if (isPicture(picture)) {
      const other = sequence.clips.some((c) => isPicture(c) && c.id !== picture.id && !locked.has(c.trackId) && !picked.includes(c.id) && overlaps(c, range) && !sameFootage(c, picture));
      if (other) rest.push(clip.id);
      else ranges.push(range);
    } else if (mode === 'ripple' && clip.kind === 'text' && clip.duration < total * WHOLE) {
      // 見出し・字幕を選んで詰めて削除: それが出ている所を、映像ごと切る。
      ranges.push(range);
    } else {
      rest.push(clip.id);
    }
  }

  // 後ろから抜く（前から抜くと、残りの範囲の時刻がずれる）。
  let next = sequence;
  if (rest.length > 0) {
    // テロップは消すだけ（後ろの字幕だけが前へ寄って、声とずれないように）。
    const texts = rest.filter((id) => sequence.clips.find((c) => c.id === id)?.kind === 'text');
    next = removeClips(next, texts, false);
    const others = rest.filter((id) => !texts.includes(id));
    if (others.length > 0) next = removeClips(next, others, true);
  }
  for (const range of mergeRanges(ranges).reverse()) next = cutTime(next, range, locked);
  return next;
}

function mergeRanges(ranges: TimeRange[]): TimeRange[] {
  const out: TimeRange[] = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && r.start <= last.end + EPS) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** 範囲を、映像・つないだ音・テロップ・印から抜いて、後ろを詰める。 */
function cutTime(sequence: Sequence, range: TimeRange, locked: Set<string>): Sequence {
  const { start: from, end: to } = range;
  const gap = to - from;
  if (gap < EPS) return sequence;
  const move = (t: number) => (t <= from ? t : t >= to ? t - gap : from);
  const clips = sequence.clips.flatMap((c): Clip[] => {
    if (locked.has(c.trackId) || (c.kind === 'audio' && !c.linkId)) return [c];
    const end = clipEnd(c);
    if (end <= from + EPS) return [c];
    if (c.start >= to - EPS) return [{ ...c, start: Math.max(0, c.start - gap) }];
    // 文字・画像は割らずに短くする（全体にかかる見出しが、2 枚に分かれないように）。
    if (c.kind === 'text' || c.kind === 'image') {
      const start = move(c.start);
      const duration = move(end) - start;
      return duration > 0.03 ? [{ ...spanCut(c, from - c.start, to - c.start), start, duration }] : [];
    }
    const pieces: Clip[] = [];
    let right: Clip | null = c;
    if (c.start < from - EPS) {
      const [head, tail] = splitOne(c, from);
      pieces.push(head);
      right = tail;
    }
    if (end > to + EPS && right) {
      const tail = right.start < to - EPS ? splitOne(right, to)[1] : right;
      pieces.push({ ...tail, start: from });
    }
    return pieces;
  });
  const markers = sequence.markers?.filter((m) => m.time <= from + EPS || m.time >= to - EPS).map((m) => ({ ...m, time: move(m.time) }));
  return { ...sequence, clips, ...(markers ? { markers } : {}) };
}
