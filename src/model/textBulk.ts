/**
 * テロップを、消さずに足す・まとめて見た目をそろえる（計算だけ）。
 */

import { appendTrack } from './tracks';
import { clipEnd, type Clip, type Sequence, type TextProps } from './types';

const EPS = 0.0005;

/**
 * テロップを、すでにあるものを 1 つも削らずに置く。
 * 以前はいつも 1 つ目の段へ上書きで置いていたので、同じ時刻の字幕が切られたり消えたりしていた。
 * その時間が空いている段を前から探し、どの段も埋まっていれば段を 1 つ足す。鍵の付いた段・隠した段には置かない。
 */
export function addTextClip(sequence: Sequence, clip: Clip): Sequence {
  const from = clip.start;
  const to = clipEnd(clip);
  const free = sequence.tracks.find(
    (t) =>
      t.kind === 'text' &&
      !t.locked &&
      !t.hidden &&
      !sequence.clips.some((c) => c.trackId === t.id && c.start < to - EPS && clipEnd(c) > from + EPS),
  );
  if (free) return { ...sequence, clips: [...sequence.clips, { ...clip, trackId: free.id }] };
  const added = appendTrack(sequence, 'text');
  return { ...added.sequence, clips: [...added.sequence.clips, { ...clip, trackId: added.trackId }] };
}

/** その行だけのもの。見た目をまとめて変えても、ここは行ごとに残す。 */
const OWN_KEYS = ['content', 'role', 'speaker', 'speakerGuess'] as const satisfies readonly (keyof TextProps)[];

/** 見た目だけを取り出す（文字・種類・話す人は除く）。 */
export function lookOf(text: Partial<TextProps>): Partial<TextProps> {
  const look = { ...text };
  for (const key of OWN_KEYS) delete look[key];
  return look;
}

/**
 * スタイルを丸ごと当てるときに、いったん空にする項目。
 * これらは「無ければ効かない」ので、当てる側に書かれていないと前のスタイルの分（金色のグラデーションなど）が残ってしまう。
 */
export const CLEAR_LOOK: Partial<TextProps> = {
  color2: undefined,
  shadowColor: undefined,
  shadowY: undefined,
  strokeColor2: undefined,
  strokeWidth2: undefined,
  fit: undefined,
  frame: undefined,
  motion: undefined,
};

/** 選んだテロップ全部へ、同じ見た目の変更を当てる。渡した項目だけが変わり、文字は変わらない。 */
export function applyTextLook(
  sequence: Sequence,
  ids: string[],
  changes: Partial<TextProps>,
  place: Partial<Pick<Clip, 'x' | 'y'>> = {},
): Sequence {
  const targets = new Set(ids);
  const look = lookOf(changes);
  const at = Object.fromEntries(Object.entries(place).filter(([, v]) => v !== undefined));
  return {
    ...sequence,
    clips: sequence.clips.map((c) => (targets.has(c.id) && c.text ? { ...c, ...at, text: { ...c.text, ...look } } : c)),
  };
}
