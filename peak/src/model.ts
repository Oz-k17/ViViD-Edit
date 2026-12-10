/**
 * ピーク探し（PeakHub の考え方）の計算。画面にも音の読み込みにも依存しない。
 *
 * - チャットを本文まで読み、「笑い」の発言の増え方を信号にする（笑いの言葉・数えない言葉・スタンプだけの発言を設定できる）
 * - 信号ごとに重みを掛ける（0 でその信号を使わない）
 * - グラフに描く線を作る
 * - グラフを押した所の近くで、盛り上がりの始まりを探す
 *
 * ピーク探しのアプリ（peak/）の計算。ViViD Edit の本体からは使われない（README.md）。
 * 本体から借りるのは、信号の型と数え方（src/model/candidates.ts）だけ。
 */
import { countSignal, type Signal, type SignalKey } from '../../src/model/candidates';

/** 1 つの信号が点数に効く上限。model/candidates.ts と同じ値。 */
const STRENGTH_CAP = 3;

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
 * チャットのファイルから、発言（時刻・名前・本文）を取り出す。読めなければ空。時刻の順。
 *
 * 読める形（model/candidates.ts の parseChatTimes と同じもの）:
 * - TwitchDownloader の JSON … `{ comments: [{ content_offset_seconds, commenter, message: { body } }] }`
 * - chat-downloader の JSON … `[{ time_in_seconds, author: { name }, message }]`（1 行 1 件の JSON Lines も）
 * - テキスト … `[1:23:45] 名前: 本文` のような、行の頭に時刻がある形
 */
export function parseChat(source: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  const fromItem = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    const o = item as Record<string, unknown>;
    const t = seconds(o.content_offset_seconds ?? o.time_in_seconds ?? o.offset_seconds);
    if (!Number.isFinite(t) || t < 0) return;
    out.push({ time: t, author: authorOf(o), text: bodyOf(o) });
  };
  const text = source.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const data = JSON.parse(text) as unknown;
      const list = Array.isArray(data) ? data : ((data as { comments?: unknown[] }).comments ?? []);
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

function words(list: string[]): string[] {
  return list.map((w) => w.trim().toLowerCase()).filter(Boolean);
}

function includesAny(text: string, list: string[]): boolean {
  const lower = text.toLowerCase();
  return words(list).some((w) => lower.includes(w));
}

/** 笑いか。「w」「ｗ」は 2 つ以上続いたときだけ笑いとする（英単語の中の w を拾わない）。 */
export function isLaugh(text: string, laughWords: string[]): boolean {
  if (/[wｗＷ]{2,}/.test(text)) return true;
  return includesAny(
    text,
    laughWords.filter((w) => !/^[wｗＷ]$/i.test(w.trim())),
  );
}

// ---------------------------------------------------------------- 設定

/** ピーク探しの設定。この端末の中に覚える（store.ts）。 */
export interface PeakSettings {
  /** 信号ごとの重み（0〜2。0 はその信号を使わない。1 が標準）。 */
  weights: Record<string, number>;
  /** 笑いとして数える言葉。 */
  laughWords: string[];
  /** 数えない言葉。含む発言は盛り上がりに数えない（表示と検索には残す）。 */
  ngWords: string[];
  /** スタンプだけの発言を数えない。 */
  ignoreStampOnly: boolean;
  /** 候補の数。 */
  count: number;
}

export const DEFAULT_LAUGH_WORDS = ['草', 'ｗｗ', 'www', '笑', 'わら', 'ワロ', 'lol', 'lmao', 'KEKW', 'LUL', 'OMEGALUL'];

export const DEFAULT_PEAK_SETTINGS: PeakSettings = {
  weights: {},
  laughWords: DEFAULT_LAUGH_WORDS,
  ngWords: [],
  ignoreStampOnly: true,
  count: 5,
};

export const COUNT_RANGE = { min: 3, max: 15 };
export const WEIGHT_RANGE = { min: 0, max: 2 };

/** 保存してあった設定を読み戻すときの検査（壊れた値は既定に戻す）。 */
export function sanitizeSettings(raw: unknown): PeakSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<PeakSettings>;
  const list = (v: unknown, fallback: string[]) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 40)).slice(0, 200) : fallback;
  const weights: Record<string, number> = {};
  if (o.weights && typeof o.weights === 'object') {
    for (const [key, value] of Object.entries(o.weights)) {
      if (typeof value === 'number' && Number.isFinite(value)) weights[key] = Math.min(WEIGHT_RANGE.max, Math.max(WEIGHT_RANGE.min, value));
    }
  }
  const count = typeof o.count === 'number' && Number.isFinite(o.count) ? Math.round(o.count) : DEFAULT_PEAK_SETTINGS.count;
  return {
    weights,
    laughWords: list(o.laughWords, DEFAULT_LAUGH_WORDS),
    ngWords: list(o.ngWords, []),
    ignoreStampOnly: typeof o.ignoreStampOnly === 'boolean' ? o.ignoreStampOnly : true,
    count: Math.min(COUNT_RANGE.max, Math.max(COUNT_RANGE.min, count)),
  };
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

// ---------------------------------------------------------------- 信号

/** 盛り上がりに数える発言（数えない言葉・スタンプだけの発言を外す）。 */
export function countedChat(messages: ChatMessage[], settings: Pick<PeakSettings, 'ngWords' | 'ignoreStampOnly'>): ChatMessage[] {
  return messages.filter((m) => !includesAny(m.text, settings.ngWords) && !(settings.ignoreStampOnly && isStampOnly(m.text)));
}

/** 笑いの信号の名前。 */
export const LAUGH_KEY = 'laugh';

/** チャットで笑いが増えた。10 秒に 3 件以上、かつふだんの 2 倍。 */
export function laughSignal(messages: ChatMessage[], length: number, settings: PeakSettings): Signal {
  const times = countedChat(messages, settings)
    .filter((m) => isLaugh(m.text, settings.laughWords))
    .map((m) => m.time);
  return countSignal(LAUGH_KEY, times, length, 3, 2);
}

/** チャットの盛り上がり（件数）を、数えない発言を外して数え直す。本体のチャットの信号と置き換える。 */
export function filteredChatSignal(messages: ChatMessage[], length: number, settings: PeakSettings): Signal {
  return countSignal('chat', countedChat(messages, settings).map((m) => m.time), length, 4, 2);
}

/** 重みを当てる。0 の信号は外し、ほかは強さに重みを掛ける。 */
export function weighSignals(signals: Signal[], weights: Record<string, number>): Signal[] {
  const out: Signal[] = [];
  for (const s of signals) {
    const w = Math.max(0, weights[s.key] ?? 1);
    if (w === 0) continue;
    out.push(w === 1 ? s : { key: s.key, strength: Float32Array.from(s.strength, (v) => v * w) });
  }
  return out;
}

// ---------------------------------------------------------------- グラフ

/**
 * グラフに描く、信号ごとの線。録画全体を `buckets` 個に割り、それぞれの区間の最大を取る（短い山を消さない）。
 * 値は 0〜1（強さ STRENGTH_CAP で頭打ち）。
 */
export function signalCurves(signals: Signal[], buckets: number): { key: SignalKey; values: Float32Array }[] {
  return signals.map((s) => {
    const n = s.strength.length;
    const values = new Float32Array(Math.max(1, buckets));
    for (let b = 0; b < values.length; b++) {
      const from = Math.floor((b * n) / values.length);
      const to = Math.max(from + 1, Math.floor(((b + 1) * n) / values.length));
      let m = 0;
      for (let i = from; i < Math.min(n, to); i++) if (s.strength[i] > m) m = s.strength[i];
      values[b] = Math.min(1, m / STRENGTH_CAP);
    }
    return { key: s.key, values };
  });
}

/**
 * グラフを押した所の近くで、盛り上がりの始まりを探す（押した所へそのまま飛ぶと、山の途中から見ることになる）。
 * 押した時刻の前後 `search` 秒でいちばん反応の強い秒を山とし、そこから手前へ、強さが山の 3 割を切るまでさかのぼる。
 * ただし押した所から `maxBack` 秒より手前へは行かない。反応がほとんど無ければ、押した所をそのまま返す。
 */
export function riseStart(signals: Signal[], at: number, search = 15, maxBack = 8): number {
  if (signals.length === 0) return at;
  const n = Math.max(...signals.map((s) => s.strength.length));
  const combined = (i: number) => signals.reduce((sum, s) => sum + Math.min(STRENGTH_CAP, Math.max(0, s.strength[i] ?? 0)), 0);
  const t = Math.round(at);
  let peak = -1;
  let best = 0;
  for (let i = Math.max(0, t - search); i <= Math.min(n - 1, t + search); i++) {
    const v = combined(i);
    if (v > best) {
      best = v;
      peak = i;
    }
  }
  if (peak < 0 || best < 1) return at;
  let start = peak;
  while (start > 0 && combined(start - 1) >= best * 0.3) start--;
  return Math.max(start, at - maxBack, 0);
}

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
  // 時刻の順に並んでいるので、始まりを二分探索で探す。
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
