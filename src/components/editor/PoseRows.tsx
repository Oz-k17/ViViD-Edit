import { useState } from 'react';
import type { PoseProp } from '../../model/keyframes';
import { Icon } from '../Icon';
import { Slider } from '../ui';

/** 数字を打てる欄。打ち終わり（Enter・ほかを押す）で決まる。 */
function NumberBox({ value, digits, label, onChange }: { value: number; digits: number; label: string; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null) {
      const next = Number(draft.normalize('NFKC').trim());
      if (draft.trim() !== '' && Number.isFinite(next)) onChange(next);
    }
    setDraft(null);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      className="number-box"
      aria-label={label}
      value={draft ?? value.toFixed(digits)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        // 欄から出る（続けて「元に戻す」などのキー操作ができるように）。値は onBlur で決まる。
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}

/** 画面に出す数字（px・%・度）と、中の値の対応。 */
interface Axis {
  label: string;
  min: number;
  max: number;
  /** 数字で打てる範囲。つまみより広い。 */
  limit: [number, number];
  step: number;
  digits: number;
  unit: number;
  from: number;
}

export interface PositionUnit {
  /** 中の値 1 が何 px か。 */
  unit: [number, number];
  /** 中の値 0 が何 px か。 */
  from: [number, number];
  /** つまみの範囲（px）。 */
  min: [number, number];
  max: [number, number];
}

const percent = (label: string, min: number, max: number, top: number): Axis => ({ label, min, max, limit: [min, top], step: 1, digits: 0, unit: 100, from: 0 });

function axesOf(prop: PoseProp, p: PositionUnit): Axis[] {
  switch (prop) {
    case 'position':
      return [0, 1].map((i) => ({ label: i === 0 ? '横' : '縦', min: p.min[i], max: p.max[i], limit: [-9999, 9999], step: 1, digits: 1, unit: p.unit[i], from: p.from[i] }));
    case 'scale':
      return [percent('スケール', 0, 400, 1000)];
    case 'ratio':
      return [percent('水平比率', 1, 300, 1000)];
    case 'rotate':
      return [{ label: '回転', min: -180, max: 180, limit: [-3600, 3600], step: 1, digits: 1, unit: 1, from: 0 }];
    case 'opacity':
      return [percent('不透明度', 0, 100, 100)];
    case 'anchor':
      return [0, 1].map((i) => ({ label: i === 0 ? '横' : '縦', min: -100, max: 100, limit: [-500, 500], step: 1, digits: 0, unit: 100, from: 0 }));
  }
}

const ROWS: { prop: PoseProp; label: string; suffix: string; hint?: string }[] = [
  { prop: 'position', label: '位置', suffix: '' },
  { prop: 'scale', label: 'スケール', suffix: '%' },
  { prop: 'ratio', label: '水平比率', suffix: '%', hint: '横だけを伸ばす・縮める' },
  { prop: 'rotate', label: '回転', suffix: '°' },
  { prop: 'opacity', label: '不透明度', suffix: '%' },
  { prop: 'anchor', label: 'アンカーポイント', suffix: '%', hint: '回転と大きさの中心。0 が文字の真ん中、-50 が左端・上端、50 が右端・下端' },
];

/** 位置・スケール・水平比率・回転・不透明度・アンカーポイントの欄。左の ◆ で、項目ごとにキーを打つ。 */
export function PoseRows({
  value,
  keyed,
  position,
  locked,
  disabled = false,
  onChange,
  onReset,
  onKey,
  onLock,
}: {
  value: (prop: PoseProp) => number[];
  /** その項目のキー。some = ほかの時刻にある、here = いまの時刻にある。 */
  keyed: (prop: PoseProp) => 'none' | 'some' | 'here';
  position: PositionUnit;
  /** 縦横比を固定しているか。 */
  locked: boolean;
  disabled?: boolean;
  onChange: (prop: PoseProp, value: number[]) => void;
  onReset: (prop: PoseProp) => void;
  onKey: (prop: PoseProp) => void;
  onLock: (locked: boolean) => void;
}) {
  return (
    <fieldset className="pose-rows" disabled={disabled}>
      {ROWS.map(({ prop, label, suffix, hint }) => {
        const axes = axesOf(prop, position);
        const now = value(prop);
        const state = keyed(prop);
        const set = (i: number, shown: number) => {
          const [lo, hi] = axes[i].limit;
          const v = (Math.max(lo, Math.min(hi, shown)) - axes[i].from) / axes[i].unit;
          onChange(prop, now.map((old, k) => (k === i ? v : old)));
        };
        const shown = now.map((v, i) => v * axes[i].unit + axes[i].from);
        return (
          <fieldset key={prop} className="pose-row" data-prop={prop} disabled={prop === 'ratio' && locked}>
            <div className="pose-head">
              <button
                type="button"
                className={`pose-key ${state}`}
                aria-pressed={state === 'here'}
                title={state === 'here' ? `${label}のキーを外す` : `${label}にキーを打つ`}
                aria-label={state === 'here' ? `${label}のキーを外す` : `${label}にキーを打つ`}
                onClick={() => onKey(prop)}
              >
                <span className="key-mark" />
              </button>
              <span className="pose-label" title={hint}>
                {label}
              </span>
              {axes.map((axis, i) => (
                <NumberBox key={axis.label} value={shown[i]} digits={axis.digits} label={axes.length > 1 ? `${label} ${axis.label}` : label} onChange={(v) => set(i, v)} />
              ))}
              <span className="pose-unit">{suffix}</span>
              <button type="button" className="icon-btn" title={`${label}を元に戻す`} onClick={() => onReset(prop)}>
                <Icon name="undo" size={14} label={`${label}を元に戻す`} />
              </button>
            </div>
            {!(prop === 'ratio' && locked) && (
              <div className={axes.length > 1 ? 'pose-sliders two' : 'pose-sliders'}>
                {axes.map((axis, i) => (
                  <Slider key={axis.label} value={shown[i]} min={axis.min} max={axis.max} step={axis.step} onChange={(v) => set(i, v)} format={() => (axes.length > 1 ? axis.label : '')} />
                ))}
              </div>
            )}
          </fieldset>
        );
      })}
      <label className="pose-lock">
        <input type="checkbox" checked={locked} onChange={(e) => onLock(e.target.checked)} />
        縦横比を固定
      </label>
    </fieldset>
  );
}
