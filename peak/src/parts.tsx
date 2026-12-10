/**
 * リアクショングラフ・チャット・設定。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Slider, Toggle } from './controls';
import { METRICS, RANGES, chatAround, countedChat, fromPeakHubSettings, isLaugh, searchChat, splitWords, type ChatMessage, type Curves, type Peak } from './model';
import { peakStore, usePeakSettings } from './store';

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

/** 区間ごとの最大を取って、点の数を減らす（短い山を消さない）。 */
function downsample(values: Float32Array, buckets: number): Float32Array {
  const n = values.length;
  const out = new Float32Array(Math.max(1, Math.min(buckets, n)));
  for (let b = 0; b < out.length; b++) {
    const from = Math.floor((b * n) / out.length);
    const to = Math.max(from + 1, Math.floor(((b + 1) * n) / out.length));
    let m = 0;
    for (let i = from; i < Math.min(n, to); i++) if (values[i] > m) m = values[i];
    out[b] = m;
  }
  return out;
}

/** リアクショングラフ。4 指標を独立した移動集計で描く。押すと、近くの盛り上がりの始まりへ。 */
export function Graph({
  curves,
  peaks,
  now,
  onPick,
}: {
  curves: Curves;
  peaks: Peak[];
  now: number | null;
  onPick: (time: number) => void;
}) {
  const seconds = curves.chat.length;
  const [hover, setHover] = useState<number | null>(null);
  const lines = useMemo(() => METRICS.map((m) => ({ ...m, values: downsample(curves[m.key], BUCKETS) })), [curves]);
  const toX = (t: number) => (seconds > 0 ? (t / seconds) * W : 0);
  const timeAt = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return ((e.clientX - box.left) / box.width) * seconds;
  };

  return (
    <section className="peak-panel" aria-label="リアクショングラフ">
      <div className="peak-head">
        <span className="field-label">リアクショングラフ</span>
        <span className="muted small">押すと、近くの盛り上がりの始まり（最大 8 秒手前）から再生します</span>
      </div>
      <svg
        className="peak-graph"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="4 つの指標の移動集計"
        onClick={(e) => onPick(timeAt(e))}
        onMouseMove={(e) => setHover(timeAt(e))}
        onMouseLeave={() => setHover(null)}
      >
        {[0.25, 0.5, 0.75].map((y) => (
          <line key={y} className="peak-threshold" x1={0} x2={W} y1={H - y * (H - 4)} y2={H - y * (H - 4)} />
        ))}
        {peaks.map((p, i) => (
          <g key={p.time}>
            <line className="peak-mark" x1={toX(p.time)} x2={toX(p.time)} y1={0} y2={H} />
            <text className="peak-rank" x={toX(p.time) + 3} y={12}>
              {i + 1}
            </text>
          </g>
        ))}
        {lines.map((line) => (
          <polyline
            key={line.key}
            fill="none"
            stroke={line.color}
            strokeWidth={1.4}
            vectorEffect="non-scaling-stroke"
            points={Array.from(line.values, (v, i) => `${((i + 0.5) / line.values.length) * W},${H - v * (H - 4)}`).join(' ')}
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
        {METRICS.map((m) => (
          <li key={m.key}>
            <span className="peak-swatch" style={{ background: m.color }} />
            {m.label}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** チャット。再生位置に合わせて流す。言葉で探して、その発言の所へ飛べる（NG ワードは解析用で、検索からは外さない）。 */
export function ChatPane({ messages, now, seek }: { messages: ChatMessage[]; now: number | null; seek: (t: number) => void }) {
  const settings = usePeakSettings();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const counted = useMemo(() => new Set(countedChat(messages, settings)), [messages, settings]);
  const shown = query.trim() ? searchChat(messages, query) : now !== null ? chatAround(messages, now) : [];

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
        <p className="muted small">{query.trim() ? '見つかりませんでした。' : '再生すると、その時刻のチャットがここに流れます。'}</p>
      ) : (
        <ol ref={listRef} className="peak-chat-list">
          {shown.map((m, i) => (
            <li key={`${m.time}-${i}`} className={`${counted.has(m) ? '' : 'muted-row'}${isLaugh(m.text, settings.laughWords) ? ' laugh' : ''}`}>
              <button type="button" title="この発言の時刻へ" onClick={() => seek(m.time)}>
                <span className="peak-chat-time">{clock(m.time)}</span>
                {m.author && <span className="peak-chat-author">{m.author}</span>}
                <span className="peak-chat-text">{m.text}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {query.trim() && <p className="muted small">押すと、その発言の時刻へ飛びます。</p>}
    </section>
  );
}

function Words({ label, hint, value, onSave }: { label: string; hint: string; value: string[]; onSave: (words: string[]) => void }) {
  // 打っている途中で整えると打ちにくいので、離れたときに覚える。
  const [text, setText] = useState(value.join('\n'));
  useEffect(() => setText(value.join('\n')), [value]);
  return (
    <label className="field">
      <span className="field-label">
        {label}
        <span className="field-hint">{hint}</span>
      </span>
      <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => onSave(splitWords(text))} />
    </label>
  );
}

/** 設定（PeakHub の設定画面の「ランキング・解析」「再生」「チャット」と同じ項目）。 */
export function Settings() {
  const s = usePeakSettings();
  const [note, setNote] = useState<string | null>(null);
  const importPeakHub = async (file: File) => {
    const next = fromPeakHubSettings(await file.text(), peakStore.get());
    if (!next) {
      setNote('PeakHub の設定ファイル（data/settings.json）ではないようです。');
      return;
    }
    peakStore.set(next);
    setNote('PeakHub の設定を読み込みました（解析と再生の項目だけ）。');
  };
  return (
    <details className="peak-tuning">
      <summary>設定（迷ったら大きく変えない）</summary>
      <div className="pk-row">
        <label className="chip pk-file-chip">
          PeakHub の settings.json を読む
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importPeakHub(file);
              e.target.value = '';
            }}
          />
        </label>
        {note && <span className="muted small">{note}</span>}
      </div>
      <div className="peak-weights">
        <span className="field-label">再生</span>
        <label className="peak-weight">
          <span>既定音量</span>
          <Slider value={s.volume} {...RANGES.volume} step={1} onChange={(volume) => peakStore.set({ volume })} format={(v) => `${v}`} />
        </label>
        <label className="peak-weight">
          <span>既定再生速度</span>
          <Slider value={s.playbackRate} {...RANGES.playbackRate} step={0.25} onChange={(playbackRate) => peakStore.set({ playbackRate })} format={(v) => `${v}×`} />
        </label>
      </div>
      <div className="peak-weights">
        <span className="field-label">ランキング評価の重み付け（0 でその項目を評価から外す）</span>
        {METRICS.map((m) => (
          <label key={m.key} className="peak-weight">
            <span>
              <span className="peak-swatch" style={{ background: m.color }} />
              {m.label}
            </span>
            <Slider
              value={s.weights[m.key]}
              min={RANGES.weight.min}
              max={RANGES.weight.max}
              step={0.1}
              onChange={(value) => peakStore.set({ weights: { ...s.weights, [m.key]: value } })}
              format={(v) => (v === 0 ? '外す' : v.toFixed(1))}
            />
          </label>
        ))}
      </div>
      <label className="peak-weight">
        <span title="短い: 細かな反応まで表示し、グラフの起伏が激しくなる。長い: 大まかな盛り上がりを表示し、滑らかになる">移動集計幅</span>
        <Slider value={s.windowSeconds} {...RANGES.windowSeconds} step={1} onChange={(windowSeconds) => peakStore.set({ windowSeconds })} format={(v) => `${v} 秒`} />
      </label>
      <label className="peak-weight">
        <span title="短い: 近いピークも別々に表示。長い: 離れたピークもまとめて表示">ピーク統合秒数</span>
        <Slider value={s.mergeSeconds} {...RANGES.mergeSeconds} step={5} onChange={(mergeSeconds) => peakStore.set({ mergeSeconds })} format={(v) => `${v} 秒`} />
      </label>
      <label className="peak-weight">
        <span>ランキング表示数</span>
        <Slider value={s.count} {...RANGES.count} step={1} onChange={(count) => peakStore.set({ count })} format={(v) => `${v} 件`} />
      </label>
      <label className="peak-weight">
        <span title="ランキングを押したとき、ピークより何秒前から再生するか">ハイライト選択オフセット秒</span>
        <Slider value={s.offsetSeconds} {...RANGES.offsetSeconds} step={1} onChange={(offsetSeconds) => peakStore.set({ offsetSeconds })} format={(v) => `${v} 秒`} />
      </label>
      <div className="peak-words">
        <Words label="チャット笑いキーワード" hint="一致した投稿を笑い反応として数える。改行で追加・削除" value={s.laughWords} onSave={(laughWords) => peakStore.set({ laughWords })} />
        <Words label="チャット NG ワード" hint="ランキング解析から外す（チャット表示・検索には残る）" value={s.ngWords} onSave={(ngWords) => peakStore.set({ ngWords })} />
        <Words label="字幕リアクションの言葉" hint="字幕の行にこれを含むと、リアクションとして数える" value={s.reactionWords} onSave={(reactionWords) => peakStore.set({ reactionWords })} />
      </div>
      <Toggle label="スタンプだけの投稿は解析に数えない" checked={s.ignoreStampOnly} onChange={(ignoreStampOnly) => peakStore.set({ ignoreStampOnly })} />
      <button type="button" className="ghost" onClick={() => peakStore.reset()}>
        設定を最初の状態に戻す
      </button>
      <p className="muted small">設定はこの端末に覚えます。変えるとすぐランキングが変わります。</p>
    </details>
  );
}
