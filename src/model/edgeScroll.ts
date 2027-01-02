/**
 * タイムラインの端まで持っていったら、その向きへ送る速さ（計算だけ。送るのは MultiTimeline.tsx）。
 */

/** 端からこの幅に入ると送り始める（px）。 */
export const EDGE_PX = 56;
const SLOW = 180;
const FAST = 1500;

/**
 * 1 秒あたりに送る量（px。左は負）。`x` は箱の左端からの位置、`width` は箱の幅。
 * 端に近いほど速く、外へ出るとさらに速い。
 */
export function edgeSpeed(x: number, width: number): number {
  const edge = Math.min(EDGE_PX, width / 4);
  const right = x - (width - edge);
  const left = edge - x;
  const depth = Math.max(right, left);
  if (depth <= 0) return 0;
  // 端ちょうどで 1。外へ端の幅 2 つぶん出ると、いちばん速い。
  const t = Math.min(1, depth / (edge * 3));
  const speed = SLOW + (FAST - SLOW) * t;
  return right > left ? speed : -speed;
}
