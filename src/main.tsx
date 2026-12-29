import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { mediaRegistry } from './engine/media';
import { player } from './engine/player';
import { audioGraph } from './engine/audio';
import { fontRegistry } from './engine/fonts';
import * as thumbstrip from './engine/thumbstrip';
import { installMemoryGuards } from './engine/memory';
import { startsAtShelf } from './store/projects';
import * as factory from './model/factory';
import { withWebmDuration } from './engine/webm';
import { setCanvasFilterSupportForTest } from './engine/renderer';
import { setUpscaleSoftwareAllowedForTest } from './engine/upscale';

// 開発サーバーのときと、速さを測る組み立て（perf/bench.mjs が VITE_BENCH=1 で組む）のときだけ、
// 動作テストからアプリと同じ実体を見られるようにする（ふつうの配布物には入らない）。
if (import.meta.env.DEV || import.meta.env.VITE_BENCH === '1') {
  (window as unknown as Record<string, unknown>).__vivid = { player, mediaRegistry, thumbstrip, factory, withWebmDuration, audioGraph, fontRegistry, setCanvasFilterSupportForTest, setUpscaleSoftwareAllowedForTest };
}

installMemoryGuards();
// 自分で足したフォントを、描き始める前に読み込んでおく（プレビューも書き出しも同じ字形で描けるように）。
void fontRegistry.restore();

/**
 * iPad アプリ版（WKWebView）は、メモリが足りなくなると OS に表示プロセスを終了させられ、
 * Swift 側が画面を読み込み直す（EditorWebView.swift）。そのことを使う人に知らせる。
 * 編集内容は自動保存から復元される（直前の数秒ぶんは失われることがある）。
 */
function showRecoveredNotice() {
  try {
    const key = 'vivid-edit.recoveries';
    const count = Number(localStorage.getItem(key) ?? '0') + 1;
    localStorage.setItem(key, String(count));
    localStorage.setItem(key + '.at', new Date().toISOString());
  } catch {
    /* 数えられなくても知らせは出す */
  }
  const box = document.createElement('div');
  box.textContent =
    '端末のメモリが足りなくなり、画面を読み込み直しました。編集内容は自動保存から戻しています（直前の数秒ぶんは失われることがあります）。' +
    '重い動画を使っているなら、プレビュー画質を下げるか、使っていない素材を消すと起きにくくなります。（タップで閉じる）';
  Object.assign(box.style, {
    position: 'fixed',
    left: '12px',
    right: '12px',
    bottom: '12px',
    zIndex: '99999',
    padding: '12px 14px',
    borderRadius: '12px',
    background: '#3a2a12',
    color: '#ffd7a0',
    font: '13px/1.5 -apple-system, system-ui, sans-serif',
    boxShadow: '0 4px 18px rgba(0,0,0,.5)',
  } as Partial<CSSStyleDeclaration>);
  box.addEventListener('click', () => box.remove());
  document.body.appendChild(box);
  window.setTimeout(() => box.remove(), 20_000);
}
if ((window as unknown as { __vividRecovered?: boolean }).__vividRecovered) showRecoveredNotice();
window.addEventListener('vivid-recovered', showRecoveredNotice);

// 作品がある人は、どれを編集するかを選ぶ所から（store/projects.ts）。
if (startsAtShelf()) window.location.replace('#/projects');

const container = document.getElementById('root');
if (!container) throw new Error('#root が見つかりません');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
