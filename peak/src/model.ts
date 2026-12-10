/**
 * ピーク探しの計算。**PeakHub と同じ仕組み**で見どころをランキングする（PeakHub 操作手順書 ver509 の説明どおり）。
 *
 * 1. 4 つの指標を 1 秒ごとに数える
 *    - チャット件数 … その秒の発言の数（数えない言葉・スタンプだけの発言は除く）
 *    - チャット笑い … 笑いの言葉を含む発言の数
 *    - 字幕トーク密度 … その秒にしゃべっている文字の数（字幕の行の文字を、行の長さに均して配る）
 *    - 字幕リアクション … 反応の言葉（[笑い]・えっ・やば など）を含む字幕の行の数
 * 2. 指標ごとに、独立して移動集計する（前後あわせて「移動集計幅」秒の合計）
 * 3. 指標ごとに、いちばん大きい所を 1 として割る（0〜1）。グラフはこの 4 本
 * 4. 重みを掛けて足したものが点数（重み 0 の指標は評価から外す）
 * 5. 点数の山を大きい順に取る。「ピーク統合秒数」より近い山は、大きいほうにまとめる。「ランキング表示数」だけ出す
 *
 * PeakHub のソース（engine.py）は見ていない。細かい所（移動集計の窓の置き方など）は同じとは限らない。
 * 既定の設定は、PeakHub ver510 の settings.json と同じ（DEFAULT_PEAK_SETTINGS）。
 * 画面にも音の読み込みにも依存しない。
 */
import type { Cue } from '../../src/model/transcript';

// ---------------------------------------------------------------- 指標

export type MetricKey = 'chat' | 'laugh' | 'talk' | 'reaction';

export const METRICS: { key: MetricKey; label: string; color: string }[] = [
  { key: 'chat', label: 'チャット件数', color: '#0a84ff' },
  { key: 'laugh', label: 'チャット笑い', color: '#ffd60a' },
  { key: 'talk', label: '字幕トーク密度', color: '#30d158' },
  { key: 'reaction', label: '字幕リアクション', color: '#ff9f0a' },
];

export const metricLabel = (key: MetricKey) => METRICS.find((m) => m.key === key)?.label ?? key;

/** 指標ごとの 1 本の線（0〜1）。 */
export type Curves = Record<MetricKey, Float32Array>;

// ---------------------------------------------------------------- チャット

/** チャットの 1 件。`time` は録画の頭からの秒。 */
export interface ChatMessage {
  time: number;
  author: string;
  text: string;
}

function seconds(v: unknown): number {
  return typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
}

/** 本文。TwitchDownloader は `message.body`（または fragments）、chat-downloader は `message`。 */
function bodyOf(o: Record<string, unknown>): string {
  const m = o.message;
  if (typeof m === 'string') return m;
  if (m && typeof m === 'object') {
    const mm = m as Record<string, unknown>;
    if (typeof mm.body === 'string') return mm.body;
    if (Array.isArray(mm.fragments)) {
      return mm.fragments.map((f) => (f && typeof f === 'object' && typeof (f as { text?: unknown }).text === 'string' ? (f as { text: string }).text : '')).join('');
    }
  }
  if (typeof o.text === 'string') return o.text;
  if (typeof o.body === 'string') return o.body;
  return '';
}

function authorOf(o: Record<string, unknown>): string {
  const c = o.commenter ?? o.author;
  if (typeof c === 'string') return c;
  if (c && typeof c === 'object') {
    const cc = c as Record<string, unknown>;
    for (const key of ['display_name', 'name', 'displayName']) if (typeof cc[key] === 'string') return cc[key] as string;
  }
  return typeof o.author_name === 'string' ? o.author_name : '';
}

/**
 * yt-dlp で取った YouTube のチャット（`*.live_chat.json`。1 行 1 件）の 1 行。読めなければ null。
 * `{ replayChatItemAction: { videoOffsetTimeMsec, actions: [{ addChatItemAction: { item: { liveChatTextMessageRenderer } } }] } }`
 */
function fromYtDlpLine(o: Record<string, unknown>): ChatMessage | null {
  const replay = o.replayChatItemAction as { videoOffsetTimeMsec?: unknown; actions?: unknown[] } | undefined;
  if (!replay) return null;
  const ms = seconds(replay.videoOffsetTimeMsec ?? o.videoOffsetTimeMsec);
  if (!Number.isFinite(ms)) return null;
  for (const action of Array.isArray(replay.actions) ? replay.actions : []) {
    const item = (action as { addChatItemAction?: { item?: Record<string, unknown> } })?.addChatItemAction?.item;
    const r = (item?.liveChatTextMessageRenderer ?? item?.liveChatPaidMessageRenderer) as
      | { message?: { runs?: unknown[] }; authorName?: { simpleText?: string } }
      | undefined;
    if (!r) continue;
    const text = (r.message?.runs ?? [])
      .map((run) => {
        const rr = run as { text?: string; emoji?: { shortcuts?: string[]; emojiId?: string } };
        if (typeof rr.text === 'string') return rr.text;
        // スタンプ・絵文字は `:名前:` の形にする（スタンプだけの発言を見分けるため）。
        return rr.emoji?.shortcuts?.[0] ?? (rr.emoji?.emojiId && rr.emoji.emojiId.length <= 4 ? rr.emoji.emojiId : ':emoji:');
      })
      .join('');
    return { time: Math.max(0, ms / 1000), author: r.authorName?.simpleText ?? '', text };
  }
  return null;
}

/**
 * チャットのファイルから、発言（時刻・名前・本文）を取り出す。読めなければ空。時刻の順。
 *
 * 読める形:
 * - yt-dlp の YouTube チャット … `*.live_chat.json`（PeakHub も yt-dlp で取っている）
 * - TwitchDownloader の JSON … `{ comments: [{ content_offset_seconds, commenter, message: { body } }] }`
 * - chat-downloader の JSON … `[{ time_in_seconds, author: { name }, message }]`（1 行 1 件の JSON Lines も）
 * - テキスト … `[1:23:45] 名前: 本文` のような、行の頭に時刻がある形
 */
export function parseChat(source: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  const fromItem = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    const o = item as Record<string, unknown>;
    if ('replayChatItemAction' in o) {
      const m = fromYtDlpLine(o);
      if (m) out.push(m);
      return;
    }
    const t = seconds(o.content_offset_seconds ?? o.time_in_seconds ?? o.offset_seconds);
    if (!Number.isFinite(t) || t < 0) return;
    out.push({ time: t, author: authorOf(o), text: bodyOf(o) });
  };
  const text = source.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const data = JSON.parse(text) as unknown;
      const list = Array.isArray(data) ? data : 'replayChatItemAction' in (data as object) ? [data] : ((data as { comments?: unknown[] }).comments ?? []);
      if (Array.isArray(list)) list.forEach(fromItem);
      if (out.length > 0) return out.sort((a, b) => a.time - b.time);
    } catch {
      /* JSON Lines かもしれない。下で 1 行ずつ読む。 */
    }
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('{')) {
      try {
        fromItem(JSON.parse(trimmed));
      } catch {
        /* 読めない行は飛ばす */
      }
      continue;
    }
    const m = /^\[?(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.\d+)?\]?\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    const rest = m[4] ?? '';
    // 「名前: 本文」なら分ける。コロンが無ければ、全部を本文とする。
    const named = /^([^:：\s][^:：]{0,39})[:：]\s*(.*)$/.exec(rest);
    out.push({
      time: Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]),
      author: named ? named[1].trim() : '',
      text: named ? named[2] : rest,
    });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** スタンプだけの発言か。`:name:` の並び・絵文字・空白だけでできているもの。 */
export function isStampOnly(text: string): boolean {
  if (text.trim() === '') return false;
  const rest = text.replace(/:[\w-]+:/g, '').replace(/\p{Extended_Pictographic}|‍|️/gu, '').trim();
  return rest === '';
}

function includesAny(text: string, list: string[]): boolean {
  const lower = text.toLowerCase();
  return list.some((w) => w.trim() !== '' && lower.includes(w.trim().toLowerCase()));
}

/** 笑いか。笑いキーワードのどれかを含む発言（PeakHub と同じく、文字列が含まれていれば一致）。 */
export function isLaugh(text: string, laughWords: string[]): boolean {
  return includesAny(text, laughWords);
}

/** 解析に数える発言（数えない言葉・スタンプだけの発言を外す）。表示と検索は、外さずに全部を使う。 */
export function countedChat(messages: ChatMessage[], settings: Pick<PeakSettings, 'ngWords' | 'ignoreStampOnly'>): ChatMessage[] {
  return messages.filter((m) => !includesAny(m.text, settings.ngWords) && !(settings.ignoreStampOnly && isStampOnly(m.text)));
}

// ---------------------------------------------------------------- 設定

/** ピーク探しの設定（PeakHub の設定画面の「ランキング・解析」「再生」「チャット」と同じ項目）。 */
export interface PeakSettings {
  /** ランキング評価の重み（0〜3。0 はその指標を評価から外す）。 */
  weights: Record<MetricKey, number>;
  /** 移動集計幅（秒）。短いと細かな反応まで、長いと大まかな盛り上がり。 */
  windowSeconds: number;
  /** ピーク統合秒数。これより近い山は 1 つにまとめる。 */
  mergeSeconds: number;
  /** ハイライト選択オフセット秒。ランキングを押したとき、山の何秒前から再生するか。 */
  offsetSeconds: number;
  /** ランキング表示数。 */
  count: number;
  /** チャット笑いキーワード。 */
  laughWords: string[];
  /** チャット NG ワード（解析から外す。表示と検索には残す）。 */
  ngWords: string[];
  /** スタンプだけの発言を解析に数えない。 */
  ignoreStampOnly: boolean;
  /** 字幕リアクションの言葉。 */
  reactionWords: string[];
  /** 既定音量（0〜100）と既定再生速度。下見の動画を開いたときの初めの値。 */
  volume: number;
  playbackRate: number;
}

/**
 * 既定値は、PeakHub ver510 の settings.json（使う人から共有してもらったもの）と同じ。
 * PeakHub の設定ファイルは「設定」から読み込める（fromPeakHubSettings）。
 */
export const DEFAULT_LAUGH_WORDS = [
  '草', '草生える', 'で草', 'は草', '大草原', 'おめ', '笑う', 'やめてね', '神', 'えぇ', '！？', '⁉️', '笑', 'すご', 'ｗ', 'ｗｗ', 'www', 'きた',
  'すごい', 'ええ', 'まじ', 'がんばれ', 'かわいい', '可愛い', 'かわE', '爆笑', 'おもろ', '8888', '👏', 'おお', '流石', 'おまたせ', 'いいゾ',
  'やったぜ', 'やりますね', 'ちんぽ',
];
export const DEFAULT_NG_WORDS = [
  'こんにちは', 'こんちは', 'こん', 'おはよう', 'おはよ', 'おやすみ', 'さようなら', 'さよなら', 'お疲れ', 'おつかれ', 'おつかれさま', 'おつ',
  'おつー', '乙', 'おっつ', 'ばいばい', 'バイバイ', 'またね', '失礼します', 'しょけん', '初見', '待機', 'たいき', 'やっほ',
];
export const DEFAULT_REACTION_WORDS = ['[笑い]', '[叫び声]', '[ __ ]', '笑い声', '悲鳴', '草'];

export const DEFAULT_PEAK_SETTINGS: PeakSettings = {
  weights: { chat: 1, laugh: 3, talk: 0.5, reaction: 2 },
  windowSeconds: 60,
  mergeSeconds: 180,
  offsetSeconds: 13,
  count: 15,
  laughWords: DEFAULT_LAUGH_WORDS,
  ngWords: DEFAULT_NG_WORDS,
  ignoreStampOnly: true,
  reactionWords: DEFAULT_REACTION_WORDS,
  volume: 100,
  playbackRate: 1.5,
};

export const RANGES = {
  weight: { min: 0, max: 3 },
  windowSeconds: { min: 5, max: 120 },
  mergeSeconds: { min: 5, max: 600 },
  offsetSeconds: { min: 0, max: 60 },
  count: { min: 1, max: 50 },
  volume: { min: 0, max: 100 },
  playbackRate: { min: 0.25, max: 4 },
};

const clamp = (v: unknown, range: { min: number; max: number }, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(range.max, Math.max(range.min, v)) : fallback;

/** 保存してあった設定を読み戻すときの検査（壊れた値は既定に戻す）。 */
export function sanitizeSettings(raw: unknown): PeakSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<PeakSettings>;
  const d = DEFAULT_PEAK_SETTINGS;
  const list = (v: unknown, fallback: string[]) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 40)).slice(0, 200) : fallback;
  const w = (o.weights ?? {}) as Partial<Record<MetricKey, unknown>>;
  return {
    weights: {
      chat: clamp(w.chat, RANGES.weight, d.weights.chat),
      laugh: clamp(w.laugh, RANGES.weight, d.weights.laugh),
      talk: clamp(w.talk, RANGES.weight, d.weights.talk),
      reaction: clamp(w.reaction, RANGES.weight, d.weights.reaction),
    },
    windowSeconds: Math.round(clamp(o.windowSeconds, RANGES.windowSeconds, d.windowSeconds)),
    mergeSeconds: Math.round(clamp(o.mergeSeconds, RANGES.mergeSeconds, d.mergeSeconds)),
    offsetSeconds: Math.round(clamp(o.offsetSeconds, RANGES.offsetSeconds, d.offsetSeconds)),
    count: Math.round(clamp(o.count, RANGES.count, d.count)),
    laughWords: list(o.laughWords, d.laughWords),
    ngWords: list(o.ngWords, d.ngWords),
    ignoreStampOnly: typeof o.ignoreStampOnly === 'boolean' ? o.ignoreStampOnly : true,
    reactionWords: list(o.reactionWords, d.reactionWords),
    volume: Math.round(clamp(o.volume, RANGES.volume, d.volume)),
    playbackRate: clamp(o.playbackRate, RANGES.playbackRate, d.playbackRate),
  };
}

/**
 * PeakHub の settings.json を、ピーク探しの設定にする。読めない項目は、いまの設定のまま。
 * 使うのは解析と再生の項目だけ（画質・形式・保存先など、ダウンロードの項目は使わない）。
 * `weights` は手順書の並び（チャット件数・チャット笑い・字幕トーク密度・字幕リアクション）の順とみなす。
 */
export function fromPeakHubSettings(raw: unknown, current: PeakSettings): PeakSettings | null {
  let o: Record<string, unknown>;
  try {
    o = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  // PeakHub の設定らしい項目が 1 つも無ければ、違うファイル。
  const known = ['chatKeywords', 'ngWords', 'subtitleKeywords', 'weights', 'rankCount', 'mergeSeconds', 'seekOffset', 'graphWindowSeconds'];
  if (!known.some((k) => k in o)) return null;
  const w = Array.isArray(o.weights) ? o.weights : [];
  return sanitizeSettings({
    ...current,
    weights: {
      chat: w[0] ?? current.weights.chat,
      laugh: w[1] ?? current.weights.laugh,
      talk: w[2] ?? current.weights.talk,
      reaction: w[3] ?? current.weights.reaction,
    },
    windowSeconds: o.graphWindowSeconds ?? current.windowSeconds,
    mergeSeconds: o.mergeSeconds ?? current.mergeSeconds,
    offsetSeconds: o.seekOffset ?? current.offsetSeconds,
    count: o.rankCount ?? current.count,
    laughWords: o.chatKeywords ?? current.laughWords,
    ngWords: o.ngWords ?? current.ngWords,
    reactionWords: o.subtitleKeywords ?? current.reactionWords,
    ignoreStampOnly: o.excludeMemberStamps ?? current.ignoreStampOnly,
    volume: o.volume ?? current.volume,
    playbackRate: o.speed ?? current.playbackRate,
  });
}

/** 改行・読点・カンマで区切った言葉の列にする（同じものは 1 つに）。 */
export function splitWords(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input.split(/[\n,、，]+/)) {
    const w = raw.trim();
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    out.push(w);
  }
  return out;
}

// ---------------------------------------------------------------- 数える

/** 1 秒ごとの、4 つの指標の生の数。 */
export function perSecond(messages: ChatMessage[], cues: Cue[], length: number, settings: PeakSettings): Record<MetricKey, Float32Array> {
  const n = Math.max(0, Math.floor(length));
  const out: Record<MetricKey, Float32Array> = {
    chat: new Float32Array(n),
    laugh: new Float32Array(n),
    talk: new Float32Array(n),
    reaction: new Float32Array(n),
  };
  const at = (t: number) => Math.floor(t);
  for (const m of countedChat(messages, settings)) {
    const i = at(m.time);
    if (i < 0 || i >= n) continue;
    out.chat[i] += 1;
    if (isLaugh(m.text, settings.laughWords)) out.laugh[i] += 1;
  }
  for (const cue of cues) {
    const chars = cue.text.replace(/\s/g, '').length;
    const from = Math.max(0, cue.start);
    const to = Math.min(n, Math.max(cue.end, cue.start + 0.5));
    const span = Math.max(0.5, to - from);
    // 行の文字を、行が出ている秒へ均して配る。
    for (let i = at(from); i < Math.min(n, Math.ceil(to)); i++) {
      const overlap = Math.min(to, i + 1) - Math.max(from, i);
      if (overlap > 0) out.talk[i] += (chars * overlap) / span;
    }
    const i = at(from);
    if (i >= 0 && i < n && includesAny(cue.text, settings.reactionWords)) out.reaction[i] += 1;
  }
  return out;
}

/** 前後あわせて `width` 秒の合計（その秒を真ん中に置く）。 */
export function movingSum(values: Float32Array, width: number): Float32Array {
  const n = values.length;
  const out = new Float32Array(n);
  const w = Math.max(1, Math.round(width));
  const before = Math.floor((w - 1) / 2);
  const after = w - 1 - before;
  let sum = 0;
  // 窓 [i - before, i + after] を、右へずらしながら足し引きする。
  for (let j = 0; j <= Math.min(n - 1, after); j++) sum += values[j];
  for (let i = 0; i < n; i++) {
    out[i] = sum;
    const add = i + after + 1;
    const drop = i - before;
    if (add < n) sum += values[add];
    if (drop >= 0) sum -= values[drop];
  }
  return out;
}

/** いちばん大きい所を 1 として割る。全部 0 なら 0 のまま。 */
export function normalize(values: Float32Array): Float32Array {
  let max = 0;
  for (const v of values) if (v > max) max = v;
  return max > 0 ? Float32Array.from(values, (v) => v / max) : new Float32Array(values.length);
}

/** グラフの 4 本の線（指標ごとに独立した移動集計を、0〜1 にしたもの）。 */
export function metricCurves(messages: ChatMessage[], cues: Cue[], length: number, settings: PeakSettings): Curves {
  const raw = perSecond(messages, cues, length, settings);
  return {
    chat: normalize(movingSum(raw.chat, settings.windowSeconds)),
    laugh: normalize(movingSum(raw.laugh, settings.windowSeconds)),
    talk: normalize(movingSum(raw.talk, settings.windowSeconds)),
    reaction: normalize(movingSum(raw.reaction, settings.windowSeconds)),
  };
}

/** 点数（重みを掛けて足したもの）。 */
export function scoreCurve(curves: Curves, weights: Record<MetricKey, number>): Float32Array {
  const n = curves.chat.length;
  const out = new Float32Array(n);
  for (const m of METRICS) {
    const w = Math.max(0, weights[m.key] ?? 0);
    if (w === 0) continue;
    const c = curves[m.key];
    for (let i = 0; i < n; i++) out[i] += w * c[i];
  }
  return out;
}

export interface Peak {
  /** 山の秒。 */
  time: number;
  score: number;
  /** 指標ごとの寄与（重み × 値）。 */
  parts: Record<MetricKey, number>;
  /** なぜ上位か（寄与の大きい指標）。 */
  reason: string;
}

/**
 * 山を大きい順に取る（ハイライトランキング）。「ピーク統合秒数」より近い山は、大きいほうにまとめる。
 * 点数が 0 の所は出さない。
 */
export function rankPeaks(curves: Curves, settings: PeakSettings): Peak[] {
  const score = scoreCurve(curves, settings.weights);
  const n = score.length;
  // 山（両隣より高い所）だけを候補にする。
  // 移動集計の幅より短い盛り上がりは、幅いっぱいの平らな頂上になる（窓に盛り上がりが丸ごと入っている間は、合計が変わらない）。
  // 平らな頂上は、その真ん中を山とする（頭の端を取ると、盛り上がりより幅の半分ほど手前になる）。
  const tops: number[] = [];
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && same(score[j + 1], score[i])) j++;
    const left = i > 0 ? score[i - 1] : -Infinity;
    const right = j < n - 1 ? score[j + 1] : -Infinity;
    if (score[i] > 0 && score[i] > left && score[i] > right) tops.push(Math.floor((i + j) / 2));
    i = j + 1;
  }
  tops.sort((a, b) => score[b] - score[a]);
  const chosen: number[] = [];
  for (const t of tops) {
    if (chosen.length >= settings.count) break;
    if (chosen.some((c) => Math.abs(c - t) < settings.mergeSeconds)) continue;
    chosen.push(t);
  }
  return chosen.map((t) => {
    const parts = {} as Record<MetricKey, number>;
    for (const m of METRICS) parts[m.key] = Math.max(0, settings.weights[m.key] ?? 0) * curves[m.key][t];
    const total = METRICS.reduce((s, m) => s + parts[m.key], 0);
    const reason = METRICS.filter((m) => parts[m.key] > 0 && parts[m.key] >= total * 0.2)
      .sort((a, b) => parts[b.key] - parts[a.key])
      .map((m) => `${m.label} ${Math.round(curves[m.key][t] * 100)}%`)
      .join(' ＋ ');
    return { time: t, score: score[t], parts, reason };
  });
}

/**
 * グラフを押した所の近くで、盛り上がりの始まりを探す（PeakHub: クリック位置の近傍だけを見て、最大 8 秒手前へ）。
 * 押した時刻の前後 `search` 秒でいちばん点数の高い秒を山とし、そこから手前へ、点数が山の 6 割を切るまでさかのぼる。
 * 押した所から `maxBack` 秒より手前へは行かない。近くに反応が無ければ、押した所をそのまま返す。
 */
export function riseStart(score: Float32Array, at: number, search = 10, maxBack = 8): number {
  const n = score.length;
  const t = Math.round(at);
  let peak = -1;
  let best = 0;
  for (let i = Math.max(0, t - search); i <= Math.min(n - 1, t + search); i++) {
    if (score[i] > best) {
      best = score[i];
      peak = i;
    }
  }
  if (peak < 0 || best <= 0) return at;
  let start = peak;
  while (start > 0 && score[start - 1] >= best * 0.6) start--;
  return Math.max(Math.min(start, at), at - maxBack, 0);
}

// ---------------------------------------------------------------- チャットの表示

/** チャットを言葉で探す（名前か本文に含むもの。空白で区切ると、全部を含むものだけ）。 */
export function searchChat(messages: ChatMessage[], query: string, limit = 200): ChatMessage[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const out: ChatMessage[] = [];
  for (const m of messages) {
    const hay = `${m.author} ${m.text}`.toLowerCase();
    if (terms.every((t) => hay.includes(t))) {
      out.push(m);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** その秒の近く（前 `before` 秒〜後 `after` 秒）の発言。チャットを再生位置に合わせて見せるのに使う。 */
export function chatAround(messages: ChatMessage[], time: number, before = 20, after = 2): ChatMessage[] {
  let lo = 0;
  let hi = messages.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (messages[mid].time < time - before) lo = mid + 1;
    else hi = mid;
  }
  const out: ChatMessage[] = [];
  for (let i = lo; i < messages.length && messages[i].time <= time + after; i++) out.push(messages[i]);
  return out;
}
