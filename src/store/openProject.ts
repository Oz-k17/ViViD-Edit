/**
 * プロジェクトファイル（.vivid.json）を開く。
 * 設定ページのボタンと、画面へのドラッグ＆ドロップの、どちらからも同じ手順で開くためにここへまとめてある。
 */

import { useCallback } from 'react';
import { adoptProjectAssets, parseProjectFile, ProjectFileError } from '../engine/project-file';
import { useEditor } from './editor';

export interface OpenResult {
  kind: 'ok' | 'warn';
  text: string;
}

/** プロジェクトファイルらしい名前か。中身が本当にそうかは、開くときに確かめる。 */
export function isProjectFile(file: Pick<File, 'name'>): boolean {
  return /\.json$/i.test(file.name);
}

/** 開く手順。 */
export function useOpenProject(): (file: File) => Promise<OpenResult> {
  const { project, replaceProject } = useEditor();
  return useCallback(
    async (file) => {
      try {
        // 読めないファイルなら、聞く前に断る。
        const parsed = parseProjectFile(await file.text());
        const added = await adoptProjectAssets(parsed);
        // 新しい作品として開く。いま編集中のものは、一覧（プロジェクト）に残る。
        if (!(await replaceProject({ ...parsed.project, id: undefined }))) {
          return { kind: 'warn', text: `いま編集中の「${project.name}」を控えられないので、開きませんでした。設定の「プロジェクトの受け渡し」でファイルに保存してから、もう一度開いてください。` };
        }
        return {
          kind: parsed.localOnly.length > 0 ? 'warn' : 'ok',
          text:
            `「${parsed.project.name}」を開きました（素材 ${added} 個を追加）。` +
            (project.sequence.clips.length > 0 ? ` 前の作品は「プロジェクト」にあります。` : '') +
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
    [project, replaceProject],
  );
}
