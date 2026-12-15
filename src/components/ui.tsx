import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { useDockGrip } from './editor/PanelDock';
import { Icon } from './Icon';

/**
 * <label> は、見出しの文字を押されると、中の最初の操作部品へ押下を渡す。
 * 文字の入力欄やスライダーならそれで便利（そこへ移る）だが、ボタンやチェックだと「押した」ことになり、
 * 見出しを触っただけで 1080p が選ばれる・切り替えが入る、といったことが起きる（iPad の指では特に触りやすい）。
 * そういう部品が相手のときは、見出しの文字からの押下を渡さない。
 */
function keepLabelClickToSelf(e: MouseEvent<HTMLLabelElement>) {
  const target = e.target as HTMLElement;
  if (target.closest('button, input, select, textarea, a, [role="button"], [role="tab"]')) return;
  // 中に入れ子になった <label>（Toggle など）を押したときは、その部品の振る舞いのままにする。
  if (target.closest('label') !== e.currentTarget) return;
  const control = e.currentTarget.querySelector('button, input, select, textarea');
  if (!control) return;
  const type = control instanceof HTMLInputElement ? control.type : '';
  if (control.tagName === 'BUTTON' || type === 'checkbox' || type === 'radio' || type === 'button' || type === 'submit') {
    e.preventDefault();
  }
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field" onClick={keepLabelClickToSelf}>
      <span className="field-label" title={hint}>
        {label}
        {hint && <span className="field-hint">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

/**
 * ボタンを並べる欄。`Field` は <label> で包むので、中にボタンを置くと、
 * 見出しの文字を押しただけで最初のボタンが押されてしまう（label は中の操作部品へ押下を渡す）。
 */
export function ButtonField({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="field-label" title={hint}>
        {label}
        {hint && <span className="field-hint">{hint}</span>}
      </span>
      {children}
    </div>
  );
}

interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  onReset?: () => void;
}

export function Slider({ value, min, max, step = 0.01, onChange, format, onReset }: SliderProps) {
  return (
    <div className="slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <button
        type="button"
        className="slider-value"
        title="ダブルクリックでリセット"
        onDoubleClick={() => onReset?.()}
      >
        {format ? format(value) : value.toFixed(2)}
      </button>
    </div>
  );
}

interface SegmentedProps<T extends string> {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (value: T) => void;
}

/**
 * 選んだ側の下に敷く「つまみ」の位置。CSS の ::before がこの 2 つの値で横へ滑る
 * （iOS のセグメントと同じく、塗りが動いて選び直したことが目で追える）。
 * 選んでいるものが無いときは何も返さず、つまみも出さない。
 */
export function thumbStyle(index: number, count: number): CSSProperties | undefined {
  if (index < 0 || count <= 0) return undefined;
  return { '--thumb-i': index, '--thumb-n': count } as CSSProperties;
}

export function Segmented<T extends string>({ value, options, onChange }: SegmentedProps<T>) {
  const index = options.findIndex((option) => option.value === value);
  return (
    <div className="segmented" role="group" style={thumbStyle(index, options.length)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          className={option.value === value ? 'active' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function ColorInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="color-input">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
      <span>{value.toUpperCase()}</span>
    </div>
  );
}

export function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  // 編集画面に置かれているときだけ、見出しを掴んでパネルごと動かせる。
  const grip = useDockGrip();
  // 重ねてタブになっているときは、名前はタブ側に出ている。
  // ここでもう一度出すと同じ文字が 2 行並ぶので、操作ボタンだけを残す。
  const showHead = !grip?.grouped || !!action;

  return (
    <section className={`panel${grip?.dragging ? ' dragging' : ''}`}>
      {showHead && (
        <header
          className={`panel-head${grip ? ' grabbable' : ''}${grip?.grouped ? ' in-group' : ''}`}
          onPointerDown={grip?.onPointerDown}
          title={grip ? 'ドラッグで移動（他のパネルの見出しへ重ねるとタブになります）' : undefined}
        >
          {!grip?.grouped && <h2>{title}</h2>}
          {/* 操作ボタンは右端にまとめる。見出しとの間の余白が、掴むための場所になる。 */}
          <div className="panel-head-tail">
            {action}
            {grip && !grip.grouped && (
              <button type="button" className="panel-close" aria-label={`${title} を仕舞う`} onClick={grip.hide}>
                <Icon name="xmark" size={15} />
              </button>
            )}
          </div>
        </header>
      )}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function EmptyHint({ children }: { children: ReactNode }) {
  return <p className="empty-hint">{children}</p>;
}

export function Tabs<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const index = options.findIndex((option) => option.value === value);
  return (
    <div className="tabs" role="tablist" style={thumbStyle(index, options.length)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={option.value === value}
          className={option.value === value ? 'active' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/* ---------- アイコン ----------
   狭い場所に置くボタン用の呼び名。実体は components/Icon.tsx に一本化してある。
   仕組みが 2 つあると線幅や端の丸みが揃わないため。
   ここに残しているのは、呼び出し側の書き味を変えないため。 */

/** 表示中。 */
export function EyeIcon() {
  return <Icon name="eye" size={15} label="表示中" />;
}

/** 非表示。 */
export function EyeOffIcon() {
  return <Icon name="eye-off" size={15} label="非表示" />;
}

/** 音あり。 */
export function SoundIcon() {
  return <Icon name="sound" size={15} label="音あり" />;
}

/** ミュート。 */
export function MuteIcon() {
  return <Icon name="mute" size={15} label="ミュート" />;
}
