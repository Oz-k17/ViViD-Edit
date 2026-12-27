import { useEffect, useRef, useState } from 'react';
import { navigate } from '../router';
import { isProjectFile, useOpenProject } from '../store/openProject';
import { toast } from './Toast';

/**
 * エディタ以外のページ（設定・素材管理など）でも、プロジェクトファイルを落として開けるようにする。
 * エディタは自分で受け取る（EditorPage の onDrop）ので、受け取り済み（defaultPrevented）のものには触らない。
 */
export function ProjectDrop() {
  const [over, setOver] = useState(false);
  const open = useOpenProject();
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    const onOver = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      setOver(true);
    };
    const onLeave = (event: DragEvent) => {
      // relatedTarget が無い = 画面の外へ出た。
      if (!event.relatedTarget) setOver(false);
    };
    const onDrop = async (event: DragEvent) => {
      setOver(false);
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault(); // 止めないと、ブラウザが落としたファイルを開いてアプリから離れてしまう。
      const file = [...event.dataTransfer.files].find(isProjectFile);
      if (!file) {
        toast('動画や画像は、エディタの画面に落としてください');
        return;
      }
      const result = await openRef.current(file, { confirmReplace: true });
      if (result.kind === 'ok') navigate('/');
      if (result.kind === 'warn') window.alert(result.text);
      else toast(result.text);
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  return over ? <div className="drop-overlay">プロジェクトファイルを落とすと開きます</div> : null;
}
