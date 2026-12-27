/**
 * プロジェクトファイル（.vivid.json）を開く。
 * 設定ページのボタンと、画面へのドラッグ＆ドロップの、どちらからも同じ手順で開くためにここへまとめてある。
 */

import { useCallback } from 'react';
import { adoptProjectAssets, parseProjectFile, ProjectFileError } from '../engine/project-file';
import { useEditor } from './editor';

export interface OpenResult {
  kind: 'ok' | 'warn' | 'cancel';
  text: string;
}

/** プロジェクトファイルらしい名前か。中身が本当にそうかは、開くときに確かめる。 */
export function isProjectFile(file: Pick<File, 'name'>): boolean {
  return /\.json$/i.test(file.name);
}

/**
 * 開く手順。`confirmReplace` を付けると、編集中のものがあるときに、入れ替えてよいか先に聞く
 * （ドロップは手がすべっても起きるので。開くと「元に戻す」では戻れない）。
 */
export function useOpenProject(): (file: File, options?: { confirmReplace?: boolean }) => Promise<OpenResult> {
  const { project, dispatch } = useEditor();
  return useCallback(
    async (file, options) => {
      try {
        // 読めないファイルなら、聞く前に断る。
        const parsed = parseProjectFile(await file.text());
        if (options?.confirmReplace && project.sequence.clips.length > 0) {
          const ok = window.confirm(
            `「${parsed.project.name}」を開きます。\nいま編集中の「${project.name}」と入れ替わり、元に戻せません。よろしいですか？\n\n残しておきたいときは「キャンセル」を押し、設定の「プロジェクトを書き出す」で先に保存してください。`,
          );
          if (!ok) return { kind: 'cancel', text: '開くのをやめました' };
        }
        const added = await adoptProjectAssets(parsed);
        dispatch({ type: 'load', project: parsed.project });
        return {
          kind: parsed.localOnly.length > 0 ? 'warn' : 'ok',
          text:
            `「${parsed.project.name}」を開きました（素材 ${added} 個を追加）。` +
            (parsed.localOnly.length > 0
              ? ` 元の人の端末にしか無い素材（${parsed.localOnly.join('・')}）は入っていないので、その部分は空になります。`
              : ''),
        };
      } catch (error) {
        return {
          kind: 'warn',
          text: error instanceof ProjectFileError ? error.message : `開けませんでした: ${String(error)}`,
        };
      }
    },
    [project, dispatch],
  );
}
