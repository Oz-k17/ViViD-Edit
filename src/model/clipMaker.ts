/**
 * 切り抜きを自動編集 — 配信の録画から、決まった型の縦型ショートを組む（計算だけ）。
 *
 * 型（使う人が決めたもの）:
 *  - 冒頭: 話のきっかけになったコメントを白い札で見せる（あるときだけ・約 3.5 秒）
 *  - 上に 2 行の見出し、中にゲーム画面、下に顔のアップ（黄金比 1 : φ² : φ、`threeBand.ts`）
 *  - 字幕は人ごとの色。長いセリフは縮めず、話す速さに合わせて短く分けて順に出す
 *  - 誰の声か言い切れない行は、色を付けずに薄いグレーにして「確かめて」の印を付ける
 *  - 時間が 1 分以上飛ぶ継ぎ目だけ、頭に 0.25 秒の軽いズーム
 *  - 締め: 動いている映像の上に誘導の文字を約 5 秒 → 映像と音をフェードアウト。コマは止めない
 *  - 音のピークは -6dB まで
 *
 * 音を読む・文字起こし・声の振り分けは engine/clipMaker.ts、画面は components/editor/ClipMakerDialog.tsx。
 */

import { breakScore, canBreakAt } from '../engine/linebreak';
import { EFFECT_SHAPES } from './effects';
import { baseClip, textClip, uid } from './factory';
import type { KitBands } from './kit';
import { bandCrop, coverSource, goldenBands, type SourceRect } from './layout';
import { placeWithSound, reconcileLinks } from './links';
import { addMarker } from './markers';
import { addTrack, tracksOf } from './ops';
import type { TimeRange } from './tempo';
import { bandSource, buildThreeBand } from './threeBand';
import { clipTimeline, readableDuration, type Cue } from './transcript';
import type { Clip, Sequence, TextProps } from './types';

export const COMMENT_SECONDS = 3.5;
export const OUTRO_SECONDS = 5;
export const FADE_SECONDS = 0.7;
/** これ以上飛ぶ継ぎ目には、頭に軽いズームを付ける（配信の秒）。 */
export const BIG_JUMP_SECONDS = 60;
export const PEAK_CEILING_DB = -6;
/** YouTube Shorts に入る長さ。 */
export const SHORTS_LIMIT_SECONDS = 180;
/** 1 枚の字幕に入れる文字数（1 行 9 文字前後 × 2 行）。 */
const CAPTION_CHARS = 18;
export const UNKNOWN_COLOR = '#c8c8c8';

/** 起こした 1 行。時刻は素材の秒。 */
export interface ClipLine {
  id: string;
  start: number;
  end: number;
  text: string;
  /** 話している人（メンバーのスタイルの key）。null は「分からない」。 */
  speaker: string | null;
  /** 声で決めきれなかった行の「たぶんこの人」。 */
  guess?: string | null;
  /** 使うか。使わない行の所は、映像ごと切る。 */
  use: boolean;
  /** 'strong' … 大きく揺らす / 'scene' … 顔のアップで見せる（見せ場） */
  punch?: 'strong' | 'scene' | null;
}

export interface ClipRecipe {
  media: { id: string; width: number; height: number; hasAudio: boolean };
  /** 残す範囲（素材の秒）。 */
  keep: TimeRange[];
  lines: ClipLine[];
  /** 見出し。改行で 2 行。空なら入れない。 */
  title: string;
  /** きっかけになったコメント。空なら入れない。 */
  comment: string;
  /** 締めの誘導。空なら入れない。 */
  outro: string;
  bands: Partial<KitBands>;
  volume: number;
}

export interface ClipStyles {
  title: Omit<TextProps, 'content'>;
  card: Omit<TextProps, 'content'>;
  /** 話している人の key → 字幕の体裁。 */
  members: Record<string, Omit<TextProps, 'content'>>;
  /** 分からない人・話者を分けないとき。 */
  plain: Omit<TextProps, 'content'>;
}

/** 画面いっぱい（1020px）に、大きさ 112 で入る文字数。半角は 0.55 文字ぶん。 */
const LINE_CHARS = 9.1;
const widthOf = (text: string) => [...text].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x80 ? 0.55 : 1), 0);
/** 行の頭に来ると、言葉の途中で切れて見える字（linebreak.ts の禁則に足す分）。 */
const TAIL = /^(?:[んたて]|で(?!も)|だ(?!か|め)|[さねよなし](?![ぁ-んー]))/;

/**
 * 字幕を 2 行に分ける。意味の切れ目（句読点・助詞・linebreak.ts の点数）を優先し、長さの釣り合いと、
 * 大きい文字のまま入るかも見る。良い切れ目が無ければ 1 行のまま（少し縮んで描かれる）。手の改行は、そのとおりに。
 */
export function captionLines(text: string): string {
  if (text.includes('\n') || widthOf(text) <= LINE_CHARS) return text;
  const cost = (rows: string[]) => Math.max(0, Math.max(...rows.map(widthOf)) - LINE_CHARS) * 0.8;
  let best = { cost: cost([text]), lines: text };
  for (let p = 2; p <= text.length - 2; p += 1) {
    if (!canBreakAt(text, p)) continue;
    const rows = [text.slice(0, p).trim(), text.slice(p).trim()];
    const score = TAIL.test(rows[1]) ? 0 : breakScore(text, p);
    // 切れ目として弱い所（0〜1 点）は、言葉の途中のことが多いので避ける。
    const total = cost(rows) + Math.abs(widthOf(rows[0]) - widthOf(rows[1])) * 0.18 + (score <= 1 ? 4 : (5 - Math.min(5, score)) * 0.35);
    if (total < best.cost) best = { cost: total, lines: rows.join('\n') };
  }
  return best.lines;
}

const bareLength = (text: string) => [...text.replace(/[\s、。]/g, '')].length || 1;

/** 時間を、言葉の長さに合わせて分ける。 */
function shareTime(start: number, end: number, texts: string[]): { start: number; end: number; text: string }[] {
  const total = texts.reduce((n, t) => n + bareLength(t), 0);
  let at = start;
  return texts.map((text, i) => {
    const from = at;
    at = i === texts.length - 1 ? end : at + (bareLength(text) / total) * (end - start);
    return { start: from, end: at, text };
  });
}

/**
 * 起こした行を、文の終わりで分ける。続けて話すと何文も 1 行で返ってくることがあり、
 * そのままでは「この文だけ外す」「ここは別の人」ができない。
 */
export function splitSentences(line: { start: number; end: number; text: string }): { start: number; end: number; text: string }[] {
  const parts = (line.text.match(/[^。！？!?]+[。！？!?」』）]*/g) ?? [line.text]).map((t) => t.trim()).filter(Boolean);
  // 「え？」のような短い文は、次の文と分けない（一瞬だけの行を増やさない）。
  const rows: string[] = [];
  for (const part of parts) {
    if (rows.length > 0 && bareLength(rows[rows.length - 1]) < 4) rows[rows.length - 1] += part;
    else rows.push(part);
  }
  return shareTime(line.start, line.end, rows.length > 0 ? rows : [line.text]);
}

/** 長いセリフを、1 枚に入る長さ（2 行）まで、意味の切れ目で分ける。言葉の途中では切らない。 */
export function captionChunks(text: string): string[] {
  if (text.includes('\n')) return [text];
  if (widthOf(text) <= CAPTION_CHARS) return [text];
  let best: { cost: number; p: number } | null = null;
  for (let p = 3; p <= text.length - 3; p += 1) {
    if (!canBreakAt(text, p) || TAIL.test(text.slice(p))) continue;
    const score = breakScore(text, p);
    const balance = Math.abs(widthOf(text.slice(0, p)) - widthOf(text.slice(p))) * 0.18;
    const cost = balance + (score <= 1 ? 6 : (5 - Math.min(5, score)) * 0.6);
    if (!best || cost < best.cost) best = { cost, p };
  }
  if (!best) return [text];
  return [text.slice(0, best.p), text.slice(best.p)].map((t) => t.trim()).filter(Boolean).flatMap(captionChunks);
}

/** 使わない行の所を、残す範囲から抜く。言葉の頭と終わりを切らないよう、使う行の前後には少し余白を残す。 */
export function keepForLines(range: TimeRange, keep: TimeRange[] | null, lines: ClipLine[], pad = 0.25): TimeRange[] {
  const cuts: TimeRange[] = [];
  const rows = [...lines].sort((a, b) => a.start - b.start);
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].use) continue;
    let j = i;
    while (j + 1 < rows.length && !rows[j + 1].use) j += 1;
    const before = i > 0 ? Math.min(rows[i - 1].end + pad, rows[i].start) : range.start;
    const after = j + 1 < rows.length ? Math.max(rows[j + 1].start - pad, before) : range.end;
    cuts.push({ start: before, end: after });
    i = j;
  }
  let left: TimeRange[] = (keep ?? [range]).map((r) => ({ start: Math.max(range.start, r.start), end: Math.min(range.end, r.end) }));
  for (const cut of cuts) {
    left = left.flatMap((r) =>
      cut.end <= r.start || cut.start >= r.end
        ? [r]
        : [
            { start: r.start, end: cut.start },
            { start: cut.end, end: r.end },
          ],
    );
  }
  // 一瞬だけ映るかけらは、ちらつきになるので捨てる。
  return left.filter((r) => r.end - r.start >= 0.15);
}

/** ピークが天井を超えない音量。もとが小さい録画は、つまみの上限（200%）まで上げる。 */
export function volumeUnderPeak(volume: number, peakDb: number, ceiling = PEAK_CEILING_DB): number {
  if (!Number.isFinite(peakDb)) return volume;
  const max = 10 ** ((ceiling - peakDb) / 20);
  return Math.max(0.01, Math.floor(Math.min(volume, max, 2) * 100) / 100);
}

/** 見せ場で全画面に出す、顔のアップの範囲（顔の帯の範囲の真ん中から、縦長に取る）。 */
export function faceFull(face: SourceRect, media: { width: number; height: number }, aspect: number): SourceRect {
  const inner = coverSource({ width: face.sw * media.width, height: face.sh * media.height }, aspect);
  return { sx: face.sx + inner.sx * face.sw, sy: face.sy + inner.sy * face.sh, sw: inner.sw * face.sw, sh: inner.sh * face.sh };
}

export interface ClipBuild {
  sequence: Sequence;
  seconds: number;
  captions: number;
  /** 誰の声か分からず、印を付けた行の数。 */
  unknown: number;
  notes: string[];
}

/** 型どおりに組む。`base` はトラックの並びと画角だけを使う（中身は空にする）。 */
export function buildClip(base: Sequence, recipe: ClipRecipe, styles: ClipStyles): ClipBuild {
  const { media } = recipe;
  const notes: string[] = [];
  let seq: Sequence = { ...base, clips: [], markers: [] };
  let keep = [...recipe.keep].filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  if (keep.length === 0) throw new Error('使う所がありません。使う行を選んでください');

  // きっかけのコメントを見せる間は、本編の直前の映像を流す（足りなければ、本編の頭に重ねる）。
  const comment = recipe.comment.trim();
  const lead = comment ? Math.min(COMMENT_SECONDS, keep[0].start) : 0;
  if (lead > 0) keep = [{ start: keep[0].start - lead, end: keep[0].end }, ...keep.slice(1)];

  // 1) 映像と音を、頭から詰めて並べる
  const lane = tracksOf(seq, 'video')[0];
  let at = 0;
  const pieces = keep.map((r) => {
    const piece: Clip = {
      ...baseClip('video', lane.id),
      id: uid('cl'),
      mediaId: media.id,
      start: at,
      duration: r.end - r.start,
      sourceIn: r.start,
      volume: recipe.volume,
    };
    at += piece.duration;
    return piece;
  });
  const total = at;
  seq = placeWithSound(seq, pieces, false, () => media.hasAudio);

  // 2) 上・中・下に分ける
  for (const piece of pieces) {
    const now = seq.clips.find((c) => c.id === piece.id);
    if (now) seq = reconcileLinks(seq, buildThreeBand(seq, now, media, { sources: recipe.bands }));
  }
  const bands = goldenBands(seq.height);
  const head = EFFECT_SHAPES.find((s) => s.key === 'head');
  const jumps = new Set(pieces.filter((_, i) => i > 0 && keep[i].start - keep[i - 1].end >= BIG_JUMP_SECONDS).map((p) => p.start));
  seq = {
    ...seq,
    clips: seq.clips.map((c) => {
      const isMiddle = c.kind === 'video' && Math.abs(c.crop.dy - bands.middle.dy) < 0.002;
      const zoom = isMiddle && head && [...jumps].some((t) => Math.abs(t - c.start) < 0.001);
      return zoom ? { ...c, effects: [...c.effects, { id: uid('fx'), type: 'zoom' as const, intensity: 0.2, timing: head.timing }] } : c;
    }),
  };

  // 3) 字幕
  const bodyFrom = lead;
  const captionTrack = addText(seq, '字幕');
  seq = captionTrack.sequence;
  let voiceTrack: string | null = null;
  const lowY = 0.618 - 0.5;
  const highY = 0.382 - 0.5;
  const scenes: { start: number; end: number; line: ClipLine }[] = [];
  const cues: (Cue & { line: ClipLine })[] = [];
  for (const line of [...recipe.lines].sort((a, b) => a.start - b.start)) {
    const text = line.text.trim();
    if (!line.use || !text) continue;
    // 1 行が切れ目をまたいで 2 つに分かれても、同じ言葉を 2 回出さない（長く残るほうに置く）。
    const parts = pieces.flatMap((p) => clipTimeline([{ start: line.start, end: line.end, text, speaker: null }], { start: p.start, sourceIn: p.sourceIn, duration: p.duration, speed: 1 }));
    if (parts.length === 0) continue;
    const start = Math.max(bodyFrom, Math.min(...parts.map((p) => p.start)));
    const end = Math.max(...parts.map((p) => p.end));
    if (end - start < 0.05) continue;
    cues.push({ start, end, text, speaker: line.id, line });
  }
  let captions = 0;
  let unknown = 0;
  const known = Object.keys(styles.members).length > 0 && recipe.lines.some((l) => l.speaker);
  /** 下の字幕が空く時刻（別の人が重なって話したら、上に出す）。 */
  let lowFree = 0;
  let lowSpeaker: string | null = null;
  cues.forEach((cue, i) => {
    const { line, text } = cue;
    if (line.punch === 'scene') {
      scenes.push({ start: cue.start, end: Math.min(total, Math.max(cue.end, cue.start + 1.4)), line });
      return;
    }
    const over = cue.start < lowFree - 0.15 && line.speaker !== lowSpeaker;
    const next = cues[i + 1];
    // 次の行が始まるまでなら、読める長さへ伸ばしてよい。
    const limit = Math.min(total, next && !over ? Math.max(next.start, cue.start + 0.1) : total);
    const shared = shareTime(cue.start, Math.min(cue.end, limit), captionChunks(text));
    const tidy = shared.map((c, k) => (k === shared.length - 1 ? { ...c, end: Math.min(limit, Math.max(c.end, c.start + readableDuration(c.text))) } : c));
    const style = (line.speaker && styles.members[line.speaker]) || styles.plain;
    const grey = known && !line.speaker;
    let trackId = captionTrack.id;
    if (over) {
      if (!voiceTrack) {
        const added = addText(seq, '重なった声');
        seq = added.sequence;
        voiceTrack = added.id;
      }
      trackId = voiceTrack;
    }
    for (const part of tidy) {
      if (part.end - part.start < 0.05) continue;
      const clip = textClip(trackId, part.start, part.end - part.start, {
        ...style,
        ...(grey ? { color: UNKNOWN_COLOR, strokeColor: '#000000', strokeColor2: '#ffffff' } : {}),
        fontSize: line.punch === 'strong' ? 126 : 112,
        lineHeight: 1.12,
        maxWidth: 0.944,
        fit: 'shrink',
        animation: line.punch === 'strong' ? 'shake' : style.animation,
        ...(line.punch === 'strong' ? { animationDuration: 0.4 } : {}),
        role: 'caption',
        speaker: line.speaker,
        // 字幕の終わりの「。」「、」は出さない。
        content: captionLines(part.text).replace(/[。、]+$/, ''),
      });
      seq = { ...seq, clips: [...seq.clips, { ...clip, y: over ? highY : lowY }] };
      captions += 1;
    }
    if (!over) {
      lowFree = cue.end;
      lowSpeaker = line.speaker;
    }
    if (grey) {
      unknown += 1;
      seq = addMarker(seq, { id: uid('mk'), time: cue.start, label: `誰の声か確かめて「${line.text.slice(0, 12)}」`, kind: 'check' });
    }
  });

  // 4) 見せ場: 画面いっぱいの顔のアップを暗くして、真ん中に光る大きな文字
  if (scenes.length > 0) {
    seq = addTrack(seq, 'video', '見せ場');
    const top = tracksOf(seq, 'video').at(-1)!;
    const big = addText(seq, '見せ場の文字');
    seq = big.sequence;
    const face = bandSource('bottom', seq.width / bands.bottom.h, media, recipe.bands);
    const crop = bandCrop(faceFull(face, media, seq.width / seq.height), { y: 0, h: seq.height, dy: 0, dh: 1 });
    for (const scene of scenes) {
      for (const p of pieces) {
        const from = Math.max(scene.start, p.start);
        const to = Math.min(scene.end, p.start + p.duration);
        if (to - from < 0.05) continue;
        const shot: Clip = {
          ...baseClip('video', top.id),
          id: uid('cl'),
          mediaId: media.id,
          start: from,
          duration: to - from,
          sourceIn: p.sourceIn + (from - p.start),
          muted: true,
          crop,
          effects: [{ id: uid('fx'), type: 'brightness', intensity: 0.2 }],
        };
        seq = { ...seq, clips: [...seq.clips, shot] };
      }
      const text = textClip(big.id, scene.start, scene.end - scene.start, {
        ...styles.plain,
        color: '#ffffff',
        strokeWidth: 0,
        strokeWidth2: 0,
        shadow: 46,
        shadowY: 0,
        shadowColor: 'rgba(255,255,255,0.9)',
        fontSize: 190,
        lineHeight: 1.15,
        maxWidth: 0.92,
        fit: 'shrink',
        animation: 'zoom',
        animationDuration: 0.25,
        role: 'caption',
        speaker: scene.line.speaker,
        content: captionLines(scene.line.text),
      });
      seq = { ...seq, clips: [...seq.clips, { ...text, y: 0 }] };
      captions += 1;
    }
  }

  // 5) 見出し・コメントの札・締めの誘導
  const deco = addText(seq, '見出し');
  seq = deco.sequence;
  if (recipe.title.trim()) {
    // 見せ場の間は、画面いっぱいの絵の上に見出しを残さない。
    let from = 0;
    const spans: TimeRange[] = [];
    for (const s of [...scenes].sort((a, b) => a.start - b.start)) {
      if (s.start - from > 0.05) spans.push({ start: from, end: s.start });
      from = Math.max(from, s.end);
    }
    if (total - from > 0.05) spans.push({ start: from, end: total });
    for (const span of spans) {
      const title = textClip(deco.id, span.start, span.end - span.start, { ...styles.title, content: recipe.title.trim(), role: 'design' });
      seq = { ...seq, clips: [...seq.clips, { ...title, y: (bands.top.y + bands.top.h / 2) / seq.height - 0.5 }] };
    }
  }
  const extra = addText(seq, '札と締め');
  seq = extra.sequence;
  if (comment) {
    const card = textClip(extra.id, 0, Math.min(COMMENT_SECONDS, total), { ...styles.card, content: comment, role: 'design' });
    seq = { ...seq, clips: [...seq.clips, { ...card, y: highY }] };
    if (lead < COMMENT_SECONDS - 0.01) notes.push('録画の頭なので、コメントの札を本編の頭に重ねました。');
  }
  const outro = recipe.outro.trim();
  if (outro) {
    const length = Math.min(OUTRO_SECONDS, total * 0.4);
    const clip = textClip(extra.id, total - length, length, {
      ...styles.plain,
      color: '#ffffff',
      strokeColor: '#9146ff',
      strokeWidth: 12,
      strokeColor2: '#ffffff',
      strokeWidth2: 0,
      fontSize: 92,
      lineHeight: 1.25,
      maxWidth: 0.92,
      fit: 'shrink',
      animation: 'pop',
      role: 'design',
      content: outro,
    });
    seq = { ...seq, clips: [...seq.clips, { ...clip, y: highY }] };
  }

  // 6) 終わりは、動いている映像のまま、映像も音も文字も消していく
  const fade = Math.min(FADE_SECONDS, total / 4);
  seq = { ...seq, clips: seq.clips.map((c) => (c.start + c.duration > total - 0.02 ? { ...c, fadeOut: Math.min(fade, c.duration) } : c)) };

  if (total > SHORTS_LIMIT_SECONDS) notes.push('3 分を超えています。YouTube ではショートの扱いになりません。');
  return { sequence: seq, seconds: total, captions, unknown, notes };
}

function addText(sequence: Sequence, name: string): { sequence: Sequence; id: string } {
  // まだ使っていないテロップの段があれば、それを使う（空の段を増やさない）。
  const free = tracksOf(sequence, 'text').find((t) => !t.locked && !sequence.clips.some((c) => c.trackId === t.id) && !USED.has(t.name));
  if (free) return { sequence: { ...sequence, tracks: sequence.tracks.map((t) => (t.id === free.id ? { ...t, name } : t)) }, id: free.id };
  const next = addTrack(sequence, 'text', name);
  return { sequence: next, id: tracksOf(next, 'text').at(-1)!.id };
}
/** この型で付けた段の名前（まだ空でも、別の用途に使わない）。 */
const USED = new Set(['字幕', '重なった声', '見せ場の文字', '見出し', '札と締め']);

// ---------------------------------------------------------------- 見出しの決まり

const WEAK_WORDS = ['神回', '衝撃', 'まさかの', '爆笑', 'やばすぎ', 'した結果'];

/** 見出しの気になる所。無ければ空。 */
export function titleIssues(title: string, lines: ClipLine[]): string[] {
  const rows = title.split('\n').map((r) => r.trim()).filter(Boolean);
  const issues: string[] = [];
  if (rows.some((r) => [...r].length > 13)) issues.push('1 行は 13 文字まで');
  if (rows.length > 2) issues.push('2 行まで');
  const weak = WEAK_WORDS.filter((w) => title.includes(w));
  if (weak.length > 0) issues.push(`「${weak.join('」「')}」は使わない`);
  if (/[!！]{2,}/.test(title)) issues.push('「!」を続けない');
  const bare = (t: string) => t.replace(/[\s、。!！?？…・]/g, '');
  const whole = bare(title);
  if (whole.length >= 5 && lines.some((l) => l.use && bare(l.text).length >= 5 && (bare(l.text) === whole || rows.some((r) => bare(r) === bare(l.text))))) {
    issues.push('字幕で出るセリフと同じ');
  }
  return issues;
}
