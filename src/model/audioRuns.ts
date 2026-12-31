/**
 * 1 つの素材の、使う所を「続けて読むかたまり」に分ける（計算だけ。読むのは engine/offline-export.ts）。
 *
 * 音を混ぜる区間（30 秒）の中に、同じ録画の離れた場面が並ぶことがある（配信の 1 時間目と 2 時間目など）。
 * 以前は最初から最後までを 1 つの範囲として展開していたので、使わないあいだまで丸ごと展開し、
 * 18 分離れた 2 場面を 6 秒ずつ混ぜるだけで +927MB・12 秒かかっていた。
 */

export interface SourceSpan {
  from: number;
  to: number;
}

/** これより近い所は、分けずに続けて読む（秒）。読み始めるたびに手前の余白が要るので、細かく分けすぎない。 */
export const RUN_GAP_SECONDS = 3;

/** `spans` のそれぞれが、どのかたまりに入るか（`runs[index[i]]`）。 */
export function sourceRuns(spans: SourceSpan[], gap = RUN_GAP_SECONDS): { runs: SourceSpan[]; index: number[] } {
  const runs: SourceSpan[] = [];
  const index = new Array<number>(spans.length).fill(0);
  const order = spans.map((_, i) => i).sort((a, b) => spans[a].from - spans[b].from);
  for (const i of order) {
    const last = runs.at(-1);
    if (last && spans[i].from <= last.to + gap) last.to = Math.max(last.to, spans[i].to);
    else runs.push({ ...spans[i] });
    index[i] = runs.length - 1;
  }
  return { runs, index };
}
