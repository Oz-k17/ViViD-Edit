/**
 * 話す人の振り分けで、**どの素材の、何秒から何秒を読むか**を決める（計算だけ。読むのは engine/speakerSort.ts）。
 */

import { captionTargets } from './autoFinish';
import { flattenNests } from './nest';
import { clipEnd, sourceTimeAt, type Clip, type Sequence } from './types';

/** 1 行ぶんの声: どの素材の、何秒から何秒か（素材の秒）。 */
export interface SpeakerRow {
  clipId: string;
  mediaId: string;
  from: number;
  to: number;
}

/** これ以上あいた所は、読まずに飛ぶ（秒）。長い配信の、離れた場面だけを使った作品で効く。 */
export const SKIP_SECONDS = 20;

/** いちばん長く重なっている声の、素材の範囲。 */
function longest(voices: Clip[], clip: Clip): SpeakerRow | null {
  let best: { source: Clip; from: number; to: number } | null = null;
  for (const source of voices) {
    const from = Math.max(clip.start, source.start);
    const to = Math.min(clipEnd(clip), clipEnd(source));
    if (to - from > (best ? best.to - best.from : 0)) best = { source, from, to };
  }
  if (!best || !best.source.mediaId) return null;
  return { clipId: clip.id, mediaId: best.source.mediaId, from: sourceTimeAt(best.source, best.from), to: sourceTimeAt(best.source, best.to) };
}

/**
 * 行ごとに、鳴っている声の素材と範囲を決める。何も鳴っていない行は入らない。
 * 相手は字幕を起こすときと同じ（`captionTargets`）: まとめたクリップ（3 分割など）の中も見る。
 * その時間に動画の声が無ければ、音だけのクリップ（あとから録ったナレーションなど）を見る。
 */
export function speakerRows(sequence: Sequence, clips: Clip[]): Map<string, SpeakerRow> {
  const voices = captionTargets(sequence);
  const flat = flattenNests(sequence);
  const muted = new Set(flat.tracks.filter((t) => t.muted).map((t) => t.id));
  const sounds = flat.clips.filter((c) => c.kind === 'audio' && c.mediaId && !c.muted && !muted.has(c.trackId));
  const rows = new Map<string, SpeakerRow>();
  for (const clip of clips) {
    const row = longest(voices, clip) ?? longest(sounds, clip);
    if (row) rows.set(clip.id, row);
  }
  return rows;
}

/** 1 つの素材の行を、前から読む順に並べ、続けて読むかたまりに分ける。 */
export function readingRuns(rows: SpeakerRow[], skip = SKIP_SECONDS): SpeakerRow[][] {
  const runs: SpeakerRow[][] = [];
  let end = -Infinity;
  for (const row of [...rows].sort((a, b) => a.from - b.from)) {
    if (row.from - end > skip) runs.push([]);
    runs[runs.length - 1].push(row);
    end = Math.max(end, row.to);
  }
  return runs;
}

/** 読んだかけらを、行ごとの列へ配る。行を読み終えたら `done` を呼んで、列を手放す。 */
export function createRowCollector(run: SpeakerRow[], done: (row: SpeakerRow, samples: Float32Array | null, sampleRate: number) => void) {
  let open: { row: SpeakerRow; samples: Float32Array; first: number; last: number }[] = [];
  let next = 0;
  let rate = 0;
  const close = (time: number) => {
    open = open.filter((o) => {
      if (o.row.to > time) return true;
      // 素材の端にかかる行は、音のある所だけを渡す。
      done(o.row, o.last > o.first ? o.samples.subarray(o.first, o.last) : null, rate);
      return false;
    });
  };
  return {
    push(planes: Float32Array[], frames: number, sampleRate: number, time: number) {
      rate = sampleRate;
      const until = time + frames / sampleRate;
      while (next < run.length && run[next].from < until) {
        const row = run[next];
        const length = Math.max(0, Math.ceil((row.to - row.from) * sampleRate));
        open.push({ row, samples: new Float32Array(length), first: length, last: 0 });
        next += 1;
      }
      for (const o of open) {
        // かけらの中の i 番めは、行の頭から at + i 番め。
        const at = Math.round((time - o.row.from) * sampleRate);
        const begin = Math.max(0, -at);
        const end = Math.min(frames, o.samples.length - at);
        if (end <= begin) continue;
        for (let i = begin; i < end; i += 1) {
          let sum = 0;
          for (const plane of planes) sum += plane[i];
          o.samples[at + i] = sum / planes.length;
        }
        o.first = Math.min(o.first, at + begin);
        o.last = Math.max(o.last, at + end);
      }
      close(until);
    },
    /** 素材を読み終えた。残りの行を閉じる（音が無かった行は null）。 */
    finish() {
      close(Infinity);
      for (; next < run.length; next += 1) done(run[next], null, rate);
    },
  };
}
