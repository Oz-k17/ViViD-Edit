/**
 * 見どころの候補リスト — 別のアプリ（ピーク探し・peak/）から ViViD Edit へ渡す形。
 *
 * 渡すのは「どの録画の、何秒から何秒か・なぜか」だけ。動画は渡さない（ViViD Edit 側で同じ録画を選ぶと、
 * その範囲が下書きになる。切り出し直さないので速く、画質も落ちない）。
 *
 * 2 つのアプリをつなぐ約束はここだけ。どちらの側も、相手の中身は知らない。
 * 形を変えるときは `version` を上げ、古い形も読めるようにしておく。
 *
 * 受け渡しの道は 2 つ:
 * - 同じ端末・同じ置き場所で開いているとき … localStorage の `PEAK_HANDOFF_KEY` に置く（開けばすぐ届く）
 * - それ以外 … ファイル（`*_peaks.json`）に保存して、ViViD Edit で読む
 */

export const PEAK_LIST_KIND = 'vivid-peak-list';
export const PEAK_LIST_VERSION = 1;
/** 同じ端末での受け渡しに使う置き場（使う人ごとに分けない。ピーク探しは使う人を知らないため）。 */
export const PEAK_HANDOFF_KEY = 'vivid.peakHandoff';

export interface PeakItem {
  /** 録画の頭からの秒。 */
  start: number;
  end: number;
  /** いちばん盛り上がった秒（無ければ start）。 */
  peak: number;
  /** なぜ候補にしたか（1 行）。 */
  reason: string;
  /** 並べる順の点数（大きいほど上）。 */
  score: number;
}

export interface PeakList {
  kind: typeof PEAK_LIST_KIND;
  version: number;
  /** どの録画か。名前と長さで見分ける（素材を入れ直しても、同じ録画だと分かるように）。 */
  recording: { name: string; duration: number };
  items: PeakItem[];
  /** 作った時刻（ミリ秒）。 */
  createdAt: number;
}

/** 長さの食い違いを、どこまで同じ録画とみなすか（秒）。読み方によって 1 秒前後ずれるため。 */
const DURATION_TOLERANCE = 2;

export function makePeakList(recording: { name: string; duration: number }, items: PeakItem[], now = Date.now()): PeakList {
  return {
    kind: PEAK_LIST_KIND,
    version: PEAK_LIST_VERSION,
    recording: { name: recording.name, duration: Math.round(recording.duration * 100) / 100 },
    items: items
      .filter((i) => i.end > i.start)
      .map((i) => ({ start: round(i.start), end: round(i.end), peak: round(i.peak), reason: i.reason, score: round(i.score) })),
    createdAt: now,
  };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 読み込んだものを確かめる。違う形・壊れたものは null。 */
export function parsePeakList(raw: unknown): PeakList | null {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const o = data as Partial<PeakList>;
  if (o.kind !== PEAK_LIST_KIND || typeof o.version !== 'number' || o.version > PEAK_LIST_VERSION) return null;
  const rec = o.recording as { name?: unknown; duration?: unknown } | undefined;
  const duration = num(rec?.duration);
  if (!rec || typeof rec.name !== 'string' || duration === null) return null;
  const items: PeakItem[] = [];
  for (const it of Array.isArray(o.items) ? o.items : []) {
    if (!it || typeof it !== 'object') continue;
    const start = num(it.start);
    const end = num(it.end);
    if (start === null || end === null || end <= start || start < 0) continue;
    items.push({
      start,
      end: Math.min(end, duration),
      peak: num(it.peak) ?? start,
      reason: typeof it.reason === 'string' ? it.reason.slice(0, 200) : '',
      score: num(it.score) ?? 0,
    });
  }
  return { kind: PEAK_LIST_KIND, version: o.version, recording: { name: rec.name, duration }, items, createdAt: num(o.createdAt) ?? 0 };
}

/** その素材が、リストの録画か。名前が同じで、長さがほぼ同じ。 */
export function matchesRecording(list: PeakList, asset: { name: string; duration: number }): boolean {
  return list.recording.name === asset.name && Math.abs(list.recording.duration - asset.duration) <= DURATION_TOLERANCE;
}

/** 保存するファイルの名前（`<録画の名前>_peaks.json`。使えない文字は _ に）。 */
export function peakListFilename(recordingName: string): string {
  const base = recordingName.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'recording';
  return `${base.slice(0, 80)}_peaks.json`;
}
