import { DEFAULT_EFFECT_TIMING, EFFECT_SHAPES, type EffectTiming } from '../../model/effects';
import type { Effect } from '../../model/types';
import { Field, Slider } from '../ui';

/**
 * 1 つのエフェクトを「いつ効かせるか」。
 *
 * 掛けたら最後まで掛かりっぱなし、だと作れないものが多い。
 * 頭だけ寄る・決めの所で一瞬・ゆっくり入る、はどれも時間で変わる。
 * よく使う形は押すだけにして、細かい所はそのあと数字で動かす。
 */
export function EffectTimingRow({
  effect,
  duration,
  onChange,
  onKeys,
}: {
  effect: Pick<Effect, 'timing' | 'keys'>;
  duration: number;
  onChange: (timing: EffectTiming | null) => void;
  /** キーフレームで決める形に切り替える。 */
  onKeys: () => void;
}) {
  const keyed = !!effect.keys;
  const timing = keyed ? null : (effect.timing ?? null);
  const set = (patch: Partial<EffectTiming>) => onChange({ ...(timing ?? DEFAULT_EFFECT_TIMING), ...patch });
  const same = (a: EffectTiming, b: EffectTiming) =>
    a.start === b.start && a.duration === b.duration && a.attack === b.attack && a.release === b.release;

  return (
    <div className="effect-timing">
      <div className="chip-row wrap">
        <button
          type="button"
          className={timing === null && !keyed ? 'chip active' : 'chip'}
          onClick={() => onChange(null)}
          title="時間で変えない（クリップ全体に一定で掛かる）"
        >
          ずっと
        </button>
        {EFFECT_SHAPES.filter((shape) => shape.key !== 'always').map((shape) => (
          <button
            key={shape.key}
            type="button"
            className={timing && same(timing, shape.timing) ? 'chip active' : 'chip'}
            onClick={() => onChange({ ...shape.timing })}
            title={shape.hint}
          >
            {shape.label}
          </button>
        ))}
        <button type="button" className={keyed ? 'chip active' : 'chip'} onClick={() => !keyed && onKeys()} title="時刻ごとに強さを決める">
          キーフレーム
        </button>
      </div>
      {timing && (
        <details className="more-settings">
          <summary>秒で決める</summary>
          <div className="two-col">
          <Field label="いつから" hint="秒">
            <Slider
              value={timing.start}
              min={0}
              max={Math.max(0.5, duration)}
              step={0.05}
              onChange={(start) => set({ start })}
              format={(v) => v.toFixed(2)}
            />
          </Field>
          <Field label="どれだけ" hint="0 で最後まで">
            <Slider
              value={timing.duration}
              min={0}
              max={Math.max(0.5, duration)}
              step={0.05}
              onChange={(d) => set({ duration: d })}
              format={(v) => (v <= 0 ? '最後まで' : v.toFixed(2))}
            />
          </Field>
          <Field label="立ち上がり" hint="秒">
            <Slider
              value={timing.attack}
              min={0}
              max={2}
              step={0.02}
              onChange={(attack) => set({ attack })}
              format={(v) => v.toFixed(2)}
            />
          </Field>
          <Field label="抜け" hint="秒">
            <Slider
              value={timing.release}
              min={0}
              max={2}
              step={0.02}
              onChange={(release) => set({ release })}
              format={(v) => v.toFixed(2)}
            />
          </Field>
          </div>
        </details>
      )}
    </div>
  );
}
