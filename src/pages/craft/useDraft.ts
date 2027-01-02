import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { useApp } from '../../store/app';
import type { CraftTab } from '../../store/craft';

const drafts = new Map<CraftTab, { id: string | null }>();

/**
 * 作りかけ。欄やページを行き来しても残る（アプリを閉じるまで）。
 * `fresh` を渡したとき（編集画面から「直す」で開いたとき）は、作りかけより優先する。
 */
export function useDraft<T extends { id: string | null }>(tab: CraftTab, initial: () => T, fresh = false): [T, Dispatch<SetStateAction<T>>] {
  const { templates } = useApp();
  const [value, setValue] = useState<T>(() => {
    const kept = fresh ? undefined : (drafts.get(tab) as T | undefined);
    if (!kept) return initial();
    // 直していたものが、よそで消されていたら、新しいものとして続ける（無いものへ上書きして、保存できなくならないように）。
    return kept.id && !templates.some((t) => t.id === kept.id) ? { ...kept, id: null } : kept;
  });
  useEffect(() => {
    drafts.set(tab, value);
  }, [tab, value]);
  return [value, setValue];
}
