import type { ReactNode } from 'react';
import { Field, Panel } from '../../components/ui';

/** 左の欄。土台から始めるか、保存したものを開く（動き・映像エフェクトで共通）。 */
export function CraftList({
  noun,
  starts,
  saved,
  editingId,
  onStart,
  onOpen,
}: {
  noun: string;
  starts: { key: string; label: string }[];
  saved: { id: string; name: string }[];
  editingId: string | null;
  onStart: (key: string) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <Panel title={`自分の${noun}（${saved.length}）`}>
      {saved.length === 0 ? (
        <p className="empty-hint">保存すると、ここに並びます。</p>
      ) : (
        <ul className="text-style-list">
          {saved.map((t) => (
            <li key={t.id}>
              <button type="button" className={editingId === t.id ? 'style-item active' : 'style-item'} onClick={() => onOpen(t.id)}>
                <span className="style-name">{t.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3 className="craft-sub">ここから作る</h3>
      <div className="chip-row wrap">
        {starts.map((s) => (
          <button key={s.key} type="button" className="chip" onClick={() => onStart(s.key)}>
            {s.label}
          </button>
        ))}
      </div>
    </Panel>
  );
}

export function NameField({ value, placeholder, onChange }: { value: string; placeholder: string; onChange: (name: string) => void }) {
  return (
    <Field label="名前">
      <input type="text" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

/** 保存・当てる・消すのボタン。 */
export function CraftActions({
  saved,
  note,
  onSave,
  onRemove,
  children,
}: {
  /** 保存済みのものを直しているか。 */
  saved: boolean;
  note: string | null;
  onSave: (asNew: boolean) => void;
  onRemove: () => void;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="text-style-actions">
        <button type="button" className="wide primary" onClick={() => onSave(false)}>
          {saved ? '上書きして保存' : '保存'}
        </button>
        {saved && (
          <button type="button" className="wide" onClick={() => onSave(true)}>
            別の名前で保存
          </button>
        )}
        {children}
        {saved && (
          <button type="button" className="wide ghost danger" onClick={onRemove}>
            消す
          </button>
        )}
      </div>
      {note && (
        <p className="muted small" role="status">
          {note}
        </p>
      )}
    </>
  );
}
