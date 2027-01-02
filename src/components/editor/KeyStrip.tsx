import { useRef } from 'react';
import { toLayout } from '../../engine/uiScale';
import { EASE_LABELS, type KeyEase } from '../../model/keyframes';
import { Icon } from '../Icon';

/**
 * ◆ を並べる帯。テロップ・映像エフェクト・動き作りの 3 か所で、同じものを使う。
 * 帯を押すとその時刻へ、◆ を押すとそのキーへ、◆ をドラッグすると時刻が変わる。
 */
export function KeyStrip({
  length,
  times,
  time,
  gap,
  format,
  ease,
  end = false,
  playing,
  onPlay,
  onSeek,
  onToggle,
  onMove,
  onEase,
}: {
  length: number;
  /** ◆ のある時刻（早い順）。 */
  times: number[];
  time: number;
  /** これより近ければ「同じ所」とみなす幅。 */
  gap: number;
  format: (time: number) => string;
  /** いま通っている区間の進み方。区間の外なら null。 */
  ease: KeyEase | null;
  /** おわりに、動かせない ◆ を置く（最後はふつうの姿になる）。 */
  end?: boolean;
  playing?: boolean;
  onPlay?: () => void;
  onSeek: (time: number) => void;
  onToggle: () => void;
  onMove: (from: number, to: number) => void;
  onEase: (ease: KeyEase) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const at = (t: number) => `${(Math.max(0, Math.min(length, t)) / length) * 100}%`;
  const shown = times.filter((t) => t >= -gap && t <= length + gap);
  const here = times.some((t) => Math.abs(t - time) <= gap);
  const previous = [...shown].reverse().find((t) => t < time - gap);
  const next = shown.find((t) => t > time + gap);

  const timeOf = (clientX: number) => {
    const rect = bar.current!.getBoundingClientRect();
    return Math.max(0, Math.min(length, ((clientX - rect.left) / rect.width) * length));
  };
  const drag = (event: React.PointerEvent, move: (e: PointerEvent) => void) => {
    event.preventDefault();
    event.stopPropagation();
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const grab = (event: React.PointerEvent, from: number) => {
    onSeek(from);
    const min = Math.max(0, ...times.filter((t) => t < from - gap).map((t) => t + gap * 2));
    const max = Math.min(end ? length - gap * 2 : length, ...times.filter((t) => t > from + gap).map((t) => t - gap * 2));
    const startX = event.clientX;
    const width = bar.current!.clientWidth;
    let current = from;
    let moved = false;
    drag(event, (e) => {
      const dx = toLayout(e.clientX - startX);
      // 押しただけのぶれでは動かさない。
      if (!moved && Math.abs(dx) < 4) return;
      moved = true;
      const to = Math.max(min, Math.min(Math.max(min, max), from + (dx / width) * length));
      if (to === current) return;
      onMove(current, to);
      onSeek(to);
      current = to;
    });
  };

  return (
    <div className="keys">
      <div className="keys-row">
        {onPlay && (
          <button type="button" className="icon-btn" title={playing ? '止める' : '再生'} onClick={onPlay}>
            <Icon name={playing ? 'pause' : 'play'} size={15} label={playing ? '止める' : '再生'} />
          </button>
        )}
        <button type="button" className="icon-btn" title="前のキーへ" disabled={previous === undefined} onClick={() => onSeek(previous!)}>
          <Icon name="chevron-left" size={16} label="前のキーへ" />
        </button>
        <button type="button" className={here ? 'keys-toggle on' : 'keys-toggle'} aria-pressed={here} onClick={onToggle}>
          <span className="key-mark" aria-hidden="true" />
          {here ? 'キーを外す' : 'キーを打つ'}
        </button>
        <button type="button" className="icon-btn" title="次のキーへ" disabled={next === undefined} onClick={() => onSeek(next!)}>
          <Icon name="chevron-right" size={16} label="次のキーへ" />
        </button>
        <span className="keys-time">{format(time)}</span>
      </div>
      <div
        className="keys-bar"
        ref={bar}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          onSeek(timeOf(e.clientX));
          drag(e, (m) => onSeek(timeOf(m.clientX)));
        }}
      >
        <span className="keys-head" style={{ left: at(time) }} />
        {shown.map((t, i) => (
          <button
            key={i}
            type="button"
            className={Math.abs(t - time) <= gap ? 'keys-key on' : 'keys-key'}
            style={{ left: at(t) }}
            title={`${format(t)}（ドラッグで動かす）`}
            aria-label={`${format(t)} のキー`}
            onPointerDown={(e) => e.button === 0 && grab(e, t)}
            onClick={(e) => e.detail === 0 && onSeek(t)}
          >
            <span className="key-mark" />
          </button>
        ))}
        {end && <span className="keys-end" title="最後は、ふつうの姿になります" style={{ left: '100%' }}><span className="key-mark" /></span>}
      </div>
      {ease && (
        <div className="keys-ease">
          <span className="muted small">次のキーまで</span>
          <div className="chip-row wrap">
            {(Object.keys(EASE_LABELS) as KeyEase[]).map((k) => (
              <button key={k} type="button" className={ease === k ? 'chip active' : 'chip'} onClick={() => onEase(k)}>
                {EASE_LABELS[k]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
