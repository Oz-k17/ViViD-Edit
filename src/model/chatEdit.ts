/**
 * チャットで編集を頼む（「頭の 3 秒を切って」「字幕を大きく」）。
 *
 * Claude には、いまのタイムラインを短い JSON で渡し、決まった操作だけの「計画」を JSON で返してもらう
 * （構造化出力。自由に何でも書き換えさせない）。計画は画面に並べて、使う人が「適用」を押したときだけ、
 * 1 回の操作として当てる（「元に戻す」1 回で戻る）。当てるときは、ここで値を確かめ、範囲に収める。
 */

import { stretchKeys } from './keyframes';
import { extractRange, unlockedTrackIds } from './editOps';
import { textClip } from './factory';
import { partnerOf } from './links';
import { splitAt, tracksOf } from './ops';
import { deleteClips } from './rippleDelete';
import { clipEnd, previewText, type Clip, type Sequence } from './types';

export type ChatOpKind = 'cut_range' | 'split' | 'delete_clips' | 'add_text' | 'edit_text' | 'edit_clip';

/** 計画の 1 手。使わない項目は null（構造化出力は、全部の項目をそろえる必要があるため）。 */
export interface ChatOp {
  op: ChatOpKind;
  start: number | null;
  end: number | null;
  time: number | null;
  clip_ids: string[] | null;
  clip_id: string | null;
  ripple: boolean | null;
  text: string | null;
  duration: number | null;
  font_size: number | null;
  color: string | null;
  volume: number | null;
  speed: number | null;
  scale: number | null;
  x: number | null;
  y: number | null;
  muted: boolean | null;
}

export interface ChatPlan {
  /** 使う人への返事（何をするか・できないことの説明）。 */
  reply: string;
  operations: ChatOp[];
}

const num = { type: ['number', 'null'] };
/** Claude に返してもらう形（構造化出力の JSON Schema）。 */
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'operations'],
  properties: {
    reply: { type: 'string' },
    operations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['op', 'start', 'end', 'time', 'clip_ids', 'clip_id', 'ripple', 'text', 'duration', 'font_size', 'color', 'volume', 'speed', 'scale', 'x', 'y', 'muted'],
        properties: {
          op: { type: 'string', enum: ['cut_range', 'split', 'delete_clips', 'add_text', 'edit_text', 'edit_clip'] },
          start: num,
          end: num,
          time: num,
          clip_ids: { type: ['array', 'null'], items: { type: 'string' } },
          clip_id: { type: ['string', 'null'] },
          ripple: { type: ['boolean', 'null'] },
          text: { type: ['string', 'null'] },
          duration: num,
          font_size: num,
          color: { type: ['string', 'null'] },
          volume: num,
          speed: num,
          scale: num,
          x: num,
          y: num,
          muted: { type: ['boolean', 'null'] },
        },
      },
    },
  },
} as const;

/** Claude への指示（固定。毎回同じなので、キャッシュが効く）。 */
export const PLAN_SYSTEM = `あなたは縦型ショート動画の編集アプリ「ViViD Edit」の編集係です。
使う人の頼みを、決まった操作の並び（operations）に直して返します。時刻はすべてタイムラインの秒です。
使える操作:
- cut_range: start〜end 秒を全部の段から消して、後ろを前へ詰める（「頭の 3 秒を切って」= start 0, end 3）
- split: time 秒で、そこにあるクリップを全部割る
- delete_clips: clip_ids のクリップを消す。ripple が true なら後ろを詰める
- add_text: text を start 秒から duration 秒のテロップとして足す（font_size・color・y は任意）
- edit_text: clip_id のテロップの text・font_size（px、1080 幅の画面で 64 が標準）・color（#rrggbb）・y（-1 上〜1 下）を変える
- edit_clip: clip_id のクリップの volume（0〜2、1 が元）・speed（0.25〜4）・scale（0.1〜4）・x・y（-1〜1）・muted を変える
使わない項目は null にします。頼みが曖昧なら、いちばん自然な解釈で操作を作り、reply に何をするかを短く書きます。
できないこと（色味の調整・音楽を探すなど）は operations を空にして、reply でできないと伝えます。reply は日本語で、2 文まで。
clip_id・clip_ids は、渡されたタイムラインの id だけを使います。`;

/** Claude に渡すタイムラインの要約（id・種類・段・時刻・名前・テロップの文字・主な値）。 */
export function timelineSummary(sequence: Sequence, playhead: number, selection: string[], nameOf: (mediaId: string | null) => string | undefined): string {
  const trackName = new Map(sequence.tracks.map((t) => [t.id, t.name]));
  const r = (n: number) => Math.round(n * 100) / 100;
  const clips = [...sequence.clips]
    .sort((a, b) => a.start - b.start)
    .map((c) => ({
      id: c.id,
      kind: c.kind,
      track: trackName.get(c.trackId) ?? '',
      start: r(c.start),
      end: r(clipEnd(c)),
      ...(c.kind === 'text' && c.text ? { text: previewText(c.text.content), font_size: c.text.fontSize, color: c.text.color, y: r(c.y) } : { name: nameOf(c.mediaId) ?? c.name ?? '' }),
      ...(c.kind === 'video' || c.kind === 'audio' ? { volume: r(c.volume), speed: c.speed, muted: c.muted } : {}),
      ...(c.kind === 'video' || c.kind === 'image' ? { scale: r(c.scale), x: r(c.x), y: r(c.y) } : {}),
      ...(selection.includes(c.id) ? { selected: true } : {}),
    }));
  const length = sequence.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  return JSON.stringify({ length: r(length), playhead: r(playhead), width: sequence.width, height: sequence.height, clips });
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/** 計画の 1 手を、画面に出す言葉にする。 */
export function describeOp(op: ChatOp, sequence: Sequence): string {
  const label = (id: string | null) => {
    const c = sequence.clips.find((x) => x.id === id);
    if (!c) return '（見つからないクリップ）';
    return c.kind === 'text' && c.text ? `テロップ「${previewText(c.text.content).slice(0, 16)}」` : `${c.name ?? c.kind}（${fmt(c.start)}〜）`;
  };
  switch (op.op) {
    case 'cut_range':
      return `${fmt(op.start ?? 0)}〜${fmt(op.end ?? 0)} を消して詰める`;
    case 'split':
      return `${fmt(op.time ?? 0)} で分割`;
    case 'delete_clips':
      return `${(op.clip_ids ?? []).map(label).join('・')} を消す${op.ripple ? '（後ろを詰める）' : ''}`;
    case 'add_text':
      return `テロップ「${op.text ?? ''}」を ${fmt(op.start ?? 0)} から ${op.duration ?? 3} 秒`;
    case 'edit_text': {
      const parts = [op.text !== null && `文字「${op.text}」`, finite(op.font_size) && `大きさ ${op.font_size}`, op.color && `色 ${op.color}`, finite(op.y) && `上下 ${op.y}`].filter(Boolean);
      return `${label(op.clip_id)} の ${parts.join('・')}`;
    }
    case 'edit_clip': {
      const parts = [
        finite(op.volume) && `音量 ${Math.round(op.volume * 100)}%`,
        finite(op.speed) && `速度 ${op.speed}×`,
        finite(op.scale) && `大きさ ${op.scale}×`,
        finite(op.x) && `左右 ${op.x}`,
        finite(op.y) && `上下 ${op.y}`,
        op.muted !== null && (op.muted ? '消音' : '消音を解く'),
      ].filter(Boolean);
      return `${label(op.clip_id)} の ${parts.join('・')}`;
    }
  }
}

export interface ApplyResult {
  sequence: Sequence;
  done: number;
  /** 当てられなかった手（理由つき）。 */
  skipped: string[];
}

/** 計画を当てる。おかしな手（無い id・範囲外の時刻）は飛ばして、理由を返す。 */
export function applyPlan(sequence: Sequence, operations: ChatOp[]): ApplyResult {
  let seq = sequence;
  let done = 0;
  const skipped: string[] = [];
  const length = () => seq.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  const patchClip = (id: string, fn: (c: Clip) => Clip) => {
    seq = { ...seq, clips: seq.clips.map((c) => (c.id === id ? fn(c) : c)) };
  };
  for (const op of operations) {
    const why = (text: string) => skipped.push(`${describeOp(op, seq)}: ${text}`);
    switch (op.op) {
      case 'cut_range': {
        if (!finite(op.start) || !finite(op.end)) { why('時刻がありません'); break; }
        const from = clamp(op.start, 0, length());
        const to = clamp(op.end, 0, length());
        if (to - from < 0.01) { why('範囲が空です'); break; }
        seq = extractRange(seq, unlockedTrackIds(seq), from, to);
        done += 1;
        break;
      }
      case 'split': {
        if (!finite(op.time) || op.time <= 0 || op.time >= length()) { why('タイムラインの外です'); break; }
        seq = splitAt(seq, op.time);
        done += 1;
        break;
      }
      case 'delete_clips': {
        const ids = (op.clip_ids ?? []).filter((id) => seq.clips.some((c) => c.id === id));
        if (ids.length === 0) { why('消すクリップが見つかりません'); break; }
        seq = deleteClips(seq, ids, op.ripple === true ? 'easy' : 'keep');
        done += 1;
        break;
      }
      case 'add_text': {
        const text = (op.text ?? '').trim();
        if (!text) { why('文字がありません'); break; }
        const track = tracksOf(seq, 'text')[0];
        if (!track) { why('テロップの段がありません'); break; }
        const clip = textClip(track.id, clamp(finite(op.start) ? op.start : 0, 0, Math.max(0, length())), clamp(finite(op.duration) ? op.duration : 3, 0.3, 60), {
          content: text,
          ...(finite(op.font_size) ? { fontSize: clamp(op.font_size, 12, 400) } : {}),
          ...(op.color && /^#[0-9a-f]{6}$/i.test(op.color) ? { color: op.color } : {}),
        });
        // テロップの段は重ねて置ける（同じ時刻に別のテロップがあっても、消さない）。
        seq = { ...seq, clips: [...seq.clips, finite(op.y) ? { ...clip, y: clamp(op.y, -1, 1) } : clip] };
        done += 1;
        break;
      }
      case 'edit_text': {
        const target = seq.clips.find((c) => c.id === op.clip_id && c.kind === 'text' && c.text);
        if (!target) { why('そのテロップが見つかりません'); break; }
        patchClip(target.id, (c) => ({
          ...c,
          ...(finite(op.y) ? { y: clamp(op.y, -1, 1) } : {}),
          text: {
            ...c.text!,
            ...(op.text !== null && op.text.trim() ? { content: op.text } : {}),
            ...(finite(op.font_size) ? { fontSize: clamp(op.font_size, 12, 400) } : {}),
            ...(op.color && /^#[0-9a-f]{6}$/i.test(op.color) ? { color: op.color } : {}),
          },
        }));
        done += 1;
        break;
      }
      case 'edit_clip': {
        const target = seq.clips.find((c) => c.id === op.clip_id && c.kind !== 'text');
        if (!target) { why('そのクリップが見つかりません'); break; }
        // 映像と音をつないだ動画は、音を鳴らしているのは音の側（インスペクタと同じ扱い）。速度は両方に。
        const partner = partnerOf(seq, target);
        const soundId = target.kind === 'video' && partner?.kind === 'audio' ? partner.id : target.id;
        const speed = finite(op.speed) ? clamp(op.speed, 0.25, 4) : null;
        // 速度を変えると長さも変わる（使う素材の範囲は同じ）。
        const withSpeed = (c: Clip): Clip => (speed === null ? c : { ...stretchKeys(c, (c.speed || 1) / speed), speed, duration: (c.duration * (c.speed || 1)) / speed });
        patchClip(target.id, (c) => withSpeed({
          ...c,
          ...(finite(op.scale) ? { scale: clamp(op.scale, 0.1, 4) } : {}),
          ...(finite(op.x) ? { x: clamp(op.x, -1, 1) } : {}),
          ...(finite(op.y) ? { y: clamp(op.y, -1, 1) } : {}),
        }));
        if (partner && speed !== null) patchClip(partner.id, withSpeed);
        patchClip(soundId, (c) => ({
          ...c,
          ...(finite(op.volume) ? { volume: clamp(op.volume, 0, 2) } : {}),
          ...(op.muted !== null ? { muted: op.muted } : {}),
        }));
        done += 1;
        break;
      }
      default:
        skipped.push('知らない操作');
    }
  }
  return { sequence: seq, done, skipped };
}

/** 返ってきた JSON を計画として読む（形が違えば投げる）。 */
export function parsePlan(text: string): ChatPlan {
  const data = JSON.parse(text) as Partial<ChatPlan>;
  if (typeof data.reply !== 'string' || !Array.isArray(data.operations)) throw new Error('返事の形が違います');
  return { reply: data.reply, operations: data.operations as ChatOp[] };
}
