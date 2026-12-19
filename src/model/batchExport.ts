/**
 * 一回で全部書き出す — 字幕あり・字幕なしの動画と、投稿に使う文（タイトル・タグ・字幕の全文）を、1 回の操作で作る。
 *
 * ここは計算だけ（どれを作るか・名前・投稿メモ）。書き出しそのものは engine/exporter.ts を順に呼ぶ。
 */

import { withoutCaptions } from './captions';
import { TITLE_PLACEHOLDER, VERTICAL_LIMIT_SECONDS } from './checks';
import { sequenceDuration } from './ops';
import type { Clip, Sequence } from './types';

export type VariantKey = 'captions' | 'clean' | 'short';

export interface ExportVariant {
  key: VariantKey;
  label: string;
  /** ファイル名に入れる印（英数字。ファイル名は英数字だけで作るので、日本語は使えない）。 */
  tag: string;
}

export const EXPORT_VARIANTS: ExportVariant[] = [
  { key: 'captions', label: '字幕あり', tag: 'sub' },
  { key: 'clean', label: '字幕なし', tag: 'nosub' },
  { key: 'short', label: '3 分までに切った版（Shorts・Reels 向け）', tag: 'short' },
];

/** 切った所で音と絵がぶつっと終わらないよう、切ったクリップに付けるフェードアウト（秒）。 */
export const CUT_FADE_SECONDS = 0.3;

/**
 * 作品を `seconds` 秒で切る（Shorts・Reels の 3 分の上限に合わせる版）。
 * それより後に始まるクリップは除き、またがるクリップは短くして、映像と音には短いフェードアウトを付ける。
 * テロップは切るだけ（フェードは付けない）。
 */
export function trimToLength(sequence: Sequence, seconds: number): Sequence {
  const clips: Clip[] = [];
  // 継ぎ目ちょうどで切ったとき、そこで終わる映像・音にもフェードを付ける（その後ろが切り落とされるので、ぶつっと終わる）。
  const cutsSomething = sequenceDuration(sequence) > seconds + 1e-3;
  for (const c of sequence.clips) {
    if (c.start >= seconds - 1e-6) continue;
    const end = c.start + c.duration;
    if (end <= seconds + 1e-6) {
      if (cutsSomething && c.kind !== 'text' && end >= seconds - 1e-3 && c.fadeOut < CUT_FADE_SECONDS) {
        clips.push({ ...c, fadeOut: Math.min(c.duration, CUT_FADE_SECONDS), fadeIn: Math.min(c.fadeIn, Math.max(0, c.duration - CUT_FADE_SECONDS)) });
      } else clips.push(c);
      continue;
    }
    const duration = seconds - c.start;
    const cut: Clip = { ...c, duration };
    if (c.kind !== 'text') cut.fadeOut = Math.min(duration, Math.max(c.fadeOut, CUT_FADE_SECONDS));
    else cut.fadeOut = Math.min(c.fadeOut, duration);
    cut.fadeIn = Math.min(cut.fadeIn, Math.max(0, duration - cut.fadeOut));
    clips.push(cut);
  }
  return { ...sequence, clips };
}

/** 切る所を探す幅（秒）。上限から、これだけ手前までの間で、話の切れ目を探す。 */
export const CUT_SEARCH_SECONDS = 15;
/** 字幕の終わりで切るとき、言い終わりの余韻として残す長さ（秒）。次の字幕が出る前まで（後ろに字幕が重なっているとき用）。 */
const CAPTION_TAIL_SECONDS = 0.25;
/** 字幕どうしの間がこれより短ければ、続けてしゃべっているとみなす（秒）。 */
const MIN_PAUSE_SECONDS = 0.15;

/**
 * 上限（`limit` 秒）までで、いちばん後ろの**話の切れ目**を探す。見つからなければ `limit`。
 *
 * 切れ目とみなすのは、上限の手前 `CUT_SEARCH_SECONDS` 秒の間で、字幕が出ていない時刻のうち:
 * - 上限そのもの（字幕のある作品で、そこで字幕が出ていなければ）
 * - 字幕の終わり（余韻を少し残す。次の字幕が出る前まで）と、字幕の出はじめ
 * - 映像・音のクリップの継ぎ目（間を詰めた所は、しゃべっていない所）
 *
 * 字幕も継ぎ目も無い作品（1 本の録画をそのまま置いたもの）は、上限ちょうどで切る（いままでどおり）。
 */
export function shortCutPoint(sequence: Sequence, limit: number, search = CUT_SEARCH_SECONDS): number {
  const from = limit - search;
  const captions = sequence.clips
    .filter((c) => isText(c) && (c.text!.role ?? 'caption') === 'caption')
    .sort((a, b) => a.start - b.start);
  const speaking = (t: number) => captions.some((c) => c.start < t - 1e-6 && t < c.start + c.duration - 1e-6);
  const points: number[] = [];
  // 字幕がある作品で、上限の時刻に字幕が出ていなければ、そこは間（しゃべっていない所）。
  if (captions.length > 0) points.push(limit);
  // 字幕と字幕がこれより近ければ、続けてしゃべっている（間ではない）とみなす。
  const joined = (gap: number) => gap < MIN_PAUSE_SECONDS;
  for (const [i, c] of captions.entries()) {
    const end = c.start + c.duration;
    const next = captions.slice(i + 1).find((n) => n.start >= end - 1e-6);
    if (!next || !joined(next.start - end)) points.push(Math.min(end + CAPTION_TAIL_SECONDS, next ? next.start : Infinity));
    // 言い出す直前も切れ目（前の字幕とつながっていなければ）。
    const prevEnd = Math.max(-Infinity, ...captions.slice(0, i).map((p) => p.start + p.duration).filter((e) => e <= c.start + 1e-6));
    if (!joined(c.start - prevEnd)) points.push(c.start);
  }
  for (const c of sequence.clips) {
    if (c.kind !== 'video' && c.kind !== 'audio' && c.kind !== 'nest' && c.kind !== 'image') continue;
    points.push(c.start, c.start + c.duration);
  }
  const usable = points.filter((t) => t >= from - 1e-6 && t <= limit + 1e-6 && t > 0 && !speaking(t));
  return usable.length > 0 ? Math.min(limit, Math.max(...usable)) : limit;
}

/** 「3 分までに切った版」を作る意味があるか（縦長で書き出し、3 分を超えている）。 */
export function needsShortVersion(aspect: string, sequence: Sequence): boolean {
  return aspect === '9:16' && sequenceDuration(sequence) > VERTICAL_LIMIT_SECONDS + 0.01;
}

/** その版で書き出すシーケンス。字幕なしは「種類＝字幕」のテロップだけを消す（見出しや飾りは残る）。 */
export function variantSequence(sequence: Sequence, key: VariantKey): Sequence {
  if (key === 'clean') return withoutCaptions(sequence);
  if (key === 'short') return trimToLength(sequence, shortCutPoint(sequence, VERTICAL_LIMIT_SECONDS));
  return sequence;
}

/**
 * タグの入力（空白・読点・カンマ区切り、# は有っても無くても）を、`#タグ` の列にする。
 * 同じものは 1 つにし、書いた順を保つ。
 */
export function normalizeTags(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input.split(/[\s,、，]+/)) {
    const word = raw.replace(/^[#＃]+/, '').trim();
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`#${word}`);
  }
  return out;
}

function isText(clip: Clip): boolean {
  return clip.kind === 'text' && !!clip.text;
}

/** 見出し（種類＝飾りの文字のうち、いちばん早く出るもの）。仮の文言・空は見出しとみなさない。 */
export function titleOf(sequence: Sequence): string | null {
  const titles = sequence.clips
    .filter((c) => isText(c) && c.text!.role === 'design')
    .sort((a, b) => a.start - b.start)
    .map((c) => c.text!.content.replace(/\s*\n\s*/g, ' ').trim())
    .filter((t) => t && t !== TITLE_PLACEHOLDER);
  return titles[0] ?? null;
}

/** 字幕の全文（出る順）。説明欄に貼ったり、見直したりするため。 */
export function captionScript(sequence: Sequence): string {
  return sequence.clips
    .filter((c) => isText(c) && (c.text!.role ?? 'caption') === 'caption')
    .sort((a, b) => a.start - b.start)
    .map((c) => c.text!.content.replace(/\s*\n\s*/g, ''))
    .filter(Boolean)
    .join('\n');
}

function clock(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * 投稿メモ。そのまま投稿の画面に貼れるよう、「タイトル」「説明（タイトル＋タグ）」を先に置く。
 * タイトルが無ければ作品名を使う。
 */
export function postNote(options: { projectName: string; title: string | null; tags: string[]; script: string; duration: number }): string {
  const title = options.title ?? options.projectName;
  const tags = options.tags.join(' ');
  const lines = [
    `タイトル: ${title}`,
    '',
    '説明:',
    tags ? `${title}\n\n${tags}` : title,
    '',
    `タグ: ${tags || '（なし）'}`,
    `長さ: ${clock(options.duration)}`,
  ];
  if (options.script) lines.push('', '字幕（全文）:', options.script);
  return lines.join('\n') + '\n';
}
