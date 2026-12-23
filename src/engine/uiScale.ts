/**
 * 画面の拡大率（設定の「画面の拡大率」と Ctrl/⌘+ホイール）。
 *
 * - **iPad / iPhone のアプリ**（WKWebView）: アプリ側の `pageZoom` で拡大する（`vividPageZoom` の窓口）。
 *   ブラウザの「拡大」と同じで、CSS の 1px そのものが大きくなる。座標の食い違いは起きない。
 * - **ブラウザ**: ページの根（<html>）に CSS の `zoom` を掛ける。
 *   Chromium（128 以降の zoom）では、要素の位置（getBoundingClientRect）とポインタの位置（clientX）は画面の px、
 *   中の長さ（offsetWidth・style の px・タイムラインの「1 秒 = pps px」）は拡大前の px になる（2026-12-23 に測った）。
 *   ポインタの動きを中の長さに直すところは `toLayout()` で割り戻す。
 *
 * 割り戻す倍率は決め打ちにせず、実際に `body` の見た目の幅 ÷ 中の幅を測る（`screenScale`）。
 * エンジンによって zoom の扱いが違っても、位置とポインタが同じ単位でさえあれば合う。
 */

export const UI_SCALE_MIN = 0.7;
export const UI_SCALE_MAX = 1.6;
/** 設定の画面で並べる段。 */
export const UI_SCALE_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];

export function clampUiScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, value)) * 100) / 100;
}

/**
 * Ctrl/⌘+ホイール 1 回ぶんの次の拡大率。
 * マウスのホイール（1 刻みで 100px 前後）は 1 刻み 10%。トラックパッドのピンチ（小さい値が続けて来る）は、量に合わせてなめらかに。
 */
export function wheelUiScale(current: number, deltaY: number, deltaMode = 0): number {
  if (deltaY === 0) return clampUiScale(current);
  // 行・ページ単位で届くのはマウスのホイール（Firefox は 1 刻み 3 行）。画素で届くときは、大きい値ならマウス。
  if (deltaMode !== 0 || Math.abs(deltaY) >= 50) return clampUiScale(current + (deltaY < 0 ? 0.1 : -0.1));
  const raw = deltaY;
  return clampUiScale(current * Math.exp(-raw * 0.01));
}

interface ZoomBridge {
  postMessage(value: number): void;
}

function bridge(): ZoomBridge | null {
  const w = window as unknown as { webkit?: { messageHandlers?: { vividPageZoom?: ZoomBridge } } };
  return w.webkit?.messageHandlers?.vividPageZoom ?? null;
}

let cached: number | null = null;
let applied = 1;

/** 拡大率を当てる。同じ値なら何もしない。 */
export function applyUiScale(scale: number): void {
  if (typeof document === 'undefined') return;
  const value = clampUiScale(scale);
  if (value === applied && cached !== null) return;
  applied = value;
  const root = document.documentElement;
  const app = bridge();
  if (app) {
    root.style.removeProperty('zoom');
    app.postMessage(value);
  } else if (value === 1) {
    root.style.removeProperty('zoom');
  } else {
    root.style.setProperty('zoom', String(value));
  }
  cached = null;
  // 画面の広さ（CSS の px）が変わるので、パネルの上限などを測り直してもらう。
  window.dispatchEvent(new Event('vivid-uiscale'));
}

/** いまの画面の広さを、中の長さ（CSS の px）で。 */
export function cssViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  const k = screenScale();
  return { width: window.innerWidth / k, height: window.innerHeight / k };
}

/** いま当たっている拡大率（設定の値）。 */
export function currentUiScale(): number {
  return applied;
}

/**
 * 画面の px が、中の長さの何倍に見えているか（CSS の zoom を掛けていなければ 1）。
 * 拡大率を変えるたびに 1 回だけ測る。
 */
export function screenScale(): number {
  if (cached !== null) return cached;
  if (typeof document === 'undefined' || !document.body) return 1;
  const body = document.body;
  const inner = body.offsetWidth;
  const outer = body.getBoundingClientRect().width;
  const k = inner > 0 ? outer / inner : 1;
  cached = Number.isFinite(k) && k > 0.1 ? k : 1;
  return cached;
}

/** ポインタの動き（画面の px）を、中の長さ（拡大前の px）に直す。 */
export function toLayout(screenPx: number): number {
  return screenPx / screenScale();
}
