/**
 * おまかせ下書き（DraftFinder）の差し込み口。
 *
 * 候補探しに、あとから別の部品を足したり外したりできるようにしておく。差し込む側は:
 * - `transformSignals` … 候補を選ぶ前の信号に手を入れる（信号を足す・重みを掛ける・外す）
 * - `Panel` … 候補の上に、自分の画面（グラフ・設定・チャットなど）を出す
 *
 * 差し込む部品は、自分を `registerDraftExtension` で登録するだけ。DraftFinder の側は、
 * ここに何が登録されているかを知らない（何も無ければ、これまでどおりに動く）。
 */
import { useSyncExternalStore, type ComponentType } from 'react';
import type { Candidate, Signal } from '../../model/candidates';

/** 差し込む部品へ渡す、いまの録画の様子。 */
export interface DraftContext {
  assetId: string;
  /** 録画の長さ（秒）。信号の長さと同じ。 */
  seconds: number;
  /** 足したチャットのファイルの中身（そのまま）。無ければ null。 */
  chatText: string | null;
}

export interface DraftPanelProps extends DraftContext {
  /** 候補を選ぶのに使った信号（差し込みで手を入れたあとのもの）。 */
  signals: Signal[];
  /** いま出ている候補。 */
  candidates: Candidate[];
  /** 下見の動画を、その秒から再生する。 */
  seek: (time: number) => void;
  /** 下見の動画のいまの秒を知らせてもらう（動画が無ければ、何も来ない）。戻り値で聞くのをやめる。 */
  onTime: (listener: (time: number) => void) => () => void;
}

export interface DraftExtension {
  id: string;
  transformSignals?: (signals: Signal[], context: DraftContext) => Signal[];
  Panel?: ComponentType<DraftPanelProps>;
  /** 候補をいくつ出すか（出さなければ 5）。いちばんあとに登録した部品のものを使う。 */
  candidateCount?: () => number;
  /** 設定が変わったら呼ぶ（候補を選び直すため）。戻り値で聞くのをやめる。 */
  subscribe?: (listener: () => void) => () => void;
}

const extensions: DraftExtension[] = [];
const listeners = new Set<() => void>();
let version = 0;

const bump = () => {
  version += 1;
  listeners.forEach((fn) => fn());
};

export function registerDraftExtension(extension: DraftExtension): void {
  if (extensions.some((e) => e.id === extension.id)) return;
  extensions.push(extension);
  extension.subscribe?.(bump);
  bump();
}

export function draftExtensions(): readonly DraftExtension[] {
  return extensions;
}

/** 差し込みの信号の手入れを、登録された順に全部当てる。 */
export function applyDraftExtensions(signals: Signal[], context: DraftContext): Signal[] {
  return extensions.reduce((acc, e) => (e.transformSignals ? e.transformSignals(acc, context) : acc), signals);
}

/** 差し込みの登録や設定が変わるたびに変わる数（選び直しのきっかけに使う）。 */
export function useDraftExtensionsVersion(): number {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => version,
    () => version,
  );
}
