/**
 * タイムラインの印（マーカー）。時刻に名前を付けて置いておく目印で、絵や音には何もしない。
 *
 * 印は**時刻に留まる**（クリップを動かしても・詰めても、付いて動かない）。
 * 「ここを確かめる」「ここが山」のような、作品の中の場所を覚えておくためのもの。
 */
import type { Marker, Sequence } from './types';

/** 同じ所に重ねて置いたとみなす近さ（秒）。 */
const SAME_PLACE = 0.05;

export function markersOf(sequence: Sequence): Marker[] {
  return [...(sequence.markers ?? [])].sort((a, b) => a.time - b.time);
}

/** 印を置く。同じ所にもうあれば、置かずにそのまま返す（キーの押しっぱなしで重ならない）。 */
export function addMarker(sequence: Sequence, marker: Marker): Sequence {
  const list = sequence.markers ?? [];
  if (list.some((m) => Math.abs(m.time - marker.time) < SAME_PLACE)) return sequence;
  return { ...sequence, markers: [...list, { ...marker, time: Math.max(0, marker.time) }].sort((a, b) => a.time - b.time) };
}

/** 名前を付け替える。 */
export function renameMarker(sequence: Sequence, id: string, label: string): Sequence {
  return { ...sequence, markers: (sequence.markers ?? []).map((m) => (m.id === id ? { ...m, label } : m)) };
}

export function removeMarker(sequence: Sequence, id: string): Sequence {
  const list = sequence.markers ?? [];
  if (!list.some((m) => m.id === id)) return sequence;
  return { ...sequence, markers: list.filter((m) => m.id !== id) };
}

/** いまより後ろ（direction = 1）／前（-1）のいちばん近い印の時刻。無ければ null。 */
export function nearestMarker(sequence: Sequence, time: number, direction: 1 | -1): number | null {
  const times = markersOf(sequence).map((m) => m.time);
  if (direction > 0) return times.find((t) => t > time + 1e-3) ?? null;
  for (let i = times.length - 1; i >= 0; i--) if (times[i] < time - 1e-3) return times[i];
  return null;
}

/**
 * 素材の時刻が、間を詰めたあとの下書きの何秒目に来るか。
 * 残した範囲（素材の秒、昇順）を頭から並べた長さで数える。詰めて消えた所なら、すぐ後ろの残した所の頭。
 */
export function draftTimeOf(sourceTime: number, range: { start: number; end: number }, keep: { start: number; end: number }[] | null): number {
  const spans = keep ?? [range];
  let at = 0;
  for (const s of spans) {
    if (sourceTime < s.start) return at;
    if (sourceTime <= s.end) return at + (sourceTime - s.start);
    at += s.end - s.start;
  }
  return at;
}
