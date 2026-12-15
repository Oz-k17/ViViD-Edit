import { useState, type ReactNode } from 'react';
import { Hint } from '../Hint';

const STORE = 'vivid.inspectorSections';

function loadOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, boolean>;
  } catch {
    return {};
  }
}

function saveOpen(id: string, open: boolean) {
  try {
    localStorage.setItem(STORE, JSON.stringify({ ...loadOpen(), [id]: open }));
  } catch {
    /* 覚えられなくても、開け閉めはできる */
  }
}

/**
 * インスペクタの 1 まとまり（開け閉めできる）。
 * 見出しの横に、いまの値の要約を出すので、閉じたままでも中身が分かる。開け閉めは覚えておく（次に選んだクリップでも同じ）。
 */
export function InspectorSection({
  id,
  title,
  summary,
  defaultOpen = false,
  help,
  children,
}: {
  /** まとまりの説明。本文には出さず、見出しの「?」にカーソル（指なら長押し）で出す。 */
  help?: string;
  /** 開け閉めを覚えるための名前（タブをまたいで同じものは同じ名前に）。 */
  id: string;
  title: string;
  summary?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => loadOpen()[id] ?? defaultOpen);
  return (
    <details
      className="insp-section"
      open={open}
      data-section={id}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next !== open) {
          setOpen(next);
          saveOpen(id, next);
        }
      }}
    >
      <summary>
        <span className="insp-section-title">{title}</span>
        {help && (
          <Hint title={title} desc={help}>
            <span className="insp-help" role="img" aria-label={`${title}の説明`} onClick={(e) => e.preventDefault()}>
              ?
            </span>
          </Hint>
        )}
        {summary && <span className="insp-section-summary">{summary}</span>}
      </summary>
      <div className="insp-section-body">{children}</div>
    </details>
  );
}
