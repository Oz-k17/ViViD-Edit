/**
 * 反応グラフ・チャット・選び方の調整。
 * （ViViD Edit の中に差し込んでいたころの PeakPanel を、このアプリ用に分けたもの）
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { signalLabel, type Candidate, type Signal } from '../../src/model/candidates';
import { Slider, Toggle } from './controls';
import { COUNT_RANGE, WEIGHT_RANGE, chatAround, countedChat, isLaugh, riseStart, searchChat, signalCurves, splitWords, type ChatMessage } from './model';
import { peakStore, usePeakSettings } from './store';

/** 線の色（紫は使わない）。知らない信号は灰色。 */
const COLORS: Record<string, string> = {
  loud: '#ff9f0a',
  voice: '#64d2ff',
  chat: '#0a84ff',
  laugh: '#ffd60a',
  words: '#30d158',
};
export const colorOf = (key: string) => COLORS[key] ?? '#9e9e9e';

const BUCKETS = 500;
const W = 1000;
const H = 140;

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** 反応グラフ。押すと、その近くの盛り上がりの始まりから再生する。 */
export function Graph({
  seconds,
  signals,
  candidates,
  now,
  seek,
}: {
  seconds: number;
  signals: Signal[];
  candidates: Candidate[];
  now: number | null;
  seek: (time: number) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const curves = useMemo(() => signalCurves(signals, BUCKETS), [signals]);
  const toX = (t: number) => (seconds > 0 ? (t / seconds) * W : 0);
  const timeAt = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return ((e.clientX - box.left) / box.width) * seconds;
  };

  return (
    <section className="peak-panel" aria-label="反応グラフ">
      <div className="peak-head">
        <span className="field-label">反応グラフ</span>
        <span className="muted small">押すと、その近くの盛り上がりの始まりから再生します</span>
      </div>
      <svg
        className="peak-graph"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="信号ごとの反応の強さ"
        onClick={(e) => seek(riseStart(signals, timeAt(e)))}
        onMouseMove={(e) => setHover(timeAt(e))}
        onMouseLeave={() => setHover(null)}
      >
        {candidates.map((c, i) => (
          <g key={`${c.start}-${c.end}`}>
            <rect className="peak-range" x={toX(c.start)} y={0} width={Math.max(2, toX(c.end) - toX(c.start))} height={H} />
            <text className="peak-rank" x={toX(c.start) + 3} y={12}>
              {i + 1}
            </text>
          </g>
        ))}
        {/* 「はっきり起きている」の目安（強さ 1）。 */}
        <line className="peak-threshold" x1={0} x2={W} y1={H - H / 3} y2={H - H / 3} />
        {curves.map((curve) => (
          <polyline
            key={curve.key}
            fill="none"
            stroke={colorOf(curve.key)}
            strokeWidth={1.4}
            vectorEffect="non-scaling-stroke"
            points={Array.from(curve.values, (v, i) => `${((i + 0.5) / curve.values.length) * W},${H - v * (H - 4)}`).join(' ')}
          />
        ))}
        {now !== null && <line className="peak-now" x1={toX(now)} x2={toX(now)} y1={0} y2={H} />}
        {hover !== null && <line className="peak-hover" x1={toX(hover)} x2={toX(hover)} y1={0} y2={H} />}
      </svg>
      <div className="peak-axis">
        <span>0:00</span>
        {hover !== null && <span className="peak-hover-time">{clock(hover)}</span>}
        <span>{clock(seconds)}</span>
      </div>
      <ul className="peak-legend">
        {signals.map((s) => (
          <li key={s.key}>
            <span className="peak-swatch" style={{ background: colorOf(s.key) }} />
            {signalLabel(s.key)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** チャット。再生位置に合わせて流す。言葉で探して、その発言の所へ飛べる。 */
export function ChatPane({ messages, now, seek }: { messages: ChatMessage[]; now: number | null; seek: (t: number) => void }) {
  const settings = usePeakSettings();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const counted = useMemo(() => new Set(countedChat(messages, settings)), [messages, settings]);
  const shown = query.trim() ? searchChat(messages, query) : now !== null ? chatAround(messages, now) : [];

  // 再生に合わせて流すときは、いちばん新しい発言が見えるようにする。
  useEffect(() => {
    if (!query.trim() && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [shown.length, query]);

  return (
    <section className="peak-chat">
      <div className="peak-head">
        <span className="field-label">チャット（{messages.length} 件）</span>
        <input type="search" value={query} placeholder="チャットを探す（例: 草 ナイス）" aria-label="チャットを探す" onChange={(e) => setQuery(e.target.value)} />
      </div>
      {shown.length === 0 ? (
        <p className="muted small">{query.trim() ? '見つかりませんでした。' : 'グラフか候補の「見る」で再生すると、その時刻のチャットがここに流れます。'}</p>
      ) : (
        <ol ref={listRef} className="peak-chat-list">
          {shown.map((m, i) => (
            <li key={`${m.time}-${i}`} className={`${counted.has(m) ? '' : 'muted-row'}${isLaugh(m.text, settings.laughWords) ? ' laugh' : ''}`}>
              <button type="button" title="この発言の少し前から再生" onClick={() => seek(m.time - 3)}>
                <span className="peak-chat-time">{clock(m.time)}</span>
                {m.author && <span className="peak-chat-author">{m.author}</span>}
                <span className="peak-chat-text">{m.text}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {query.trim() && <p className="muted small">押すと、その発言の 3 秒前から再生します。</p>}
    </section>
  );
}

/** 選び方の調整。`available` は重みを付けられる信号。 */
export function Tuning({ available }: { available: string[] }) {
  const settings = usePeakSettings();
  // 言葉の欄は、打っている途中で整えると打ちにくいので、離れたときに覚える。
  const [laugh, setLaugh] = useState(settings.laughWords.join('\n'));
  const [ng, setNg] = useState(settings.ngWords.join('\n'));
  useEffect(() => setLaugh(settings.laughWords.join('\n')), [settings.laughWords]);
  useEffect(() => setNg(settings.ngWords.join('\n')), [settings.ngWords]);

  return (
    <details className="peak-tuning">
      <summary>候補の選び方を調整</summary>
      <div className="peak-weights">
        <span className="field-label">信号の重み（0 でその信号を使わない）</span>
        {available.map((key) => (
          <label key={key} className="peak-weight">
            <span>
              <span className="peak-swatch" style={{ background: colorOf(key) }} />
              {signalLabel(key)}
            </span>
            <Slider
              value={settings.weights[key] ?? 1}
              min={WEIGHT_RANGE.min}
              max={WEIGHT_RANGE.max}
              step={0.1}
              onChange={(value) => peakStore.set({ weights: { ...settings.weights, [key]: value } })}
              format={(v) => (v === 0 ? '使わない' : `×${v.toFixed(1)}`)}
            />
          </label>
        ))}
      </div>
      <label className="peak-weight">
        <span>候補の数</span>
        <Slider value={settings.count} min={COUNT_RANGE.min} max={COUNT_RANGE.max} step={1} onChange={(count) => peakStore.set({ count })} format={(v) => `${v} 件`} />
      </label>
      <div className="peak-words">
        <label className="field">
          <span className="field-label">
            笑いとして数える言葉<span className="field-hint">1 行に 1 つ。「ｗ」は 2 つ以上続けば笑い</span>
          </span>
          <textarea rows={5} value={laugh} onChange={(e) => setLaugh(e.target.value)} onBlur={() => peakStore.set({ laughWords: splitWords(laugh) })} />
        </label>
        <label className="field">
          <span className="field-label">
            数えない言葉<span className="field-hint">含む発言は盛り上がりに数えない（表示と検索には残る）</span>
          </span>
          <textarea rows={5} value={ng} placeholder="例: 宣伝 http" onChange={(e) => setNg(e.target.value)} onBlur={() => peakStore.set({ ngWords: splitWords(ng) })} />
        </label>
      </div>
      <Toggle label="スタンプだけの発言は数えない" checked={settings.ignoreStampOnly} onChange={(ignoreStampOnly) => peakStore.set({ ignoreStampOnly })} />
      <button type="button" className="ghost" onClick={() => peakStore.reset()}>
        選び方を最初の状態に戻す
      </button>
      <p className="muted small">設定はこの端末に覚えます。変えるとすぐ候補が選び直されます。</p>
    </details>
  );
}
