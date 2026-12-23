/**
 * 縦横比を保ったまま、箱（W × H）に収まるいちばん大きい大きさ。
 * プレビューの絵を、周りのパネルの大きさに合わせて大きく・小さくするのに使う。
 */
export function fitBox(boxWidth: number, boxHeight: number, ratio: number): { width: number; height: number } {
  if (!(boxWidth > 0) || !(boxHeight > 0) || !(ratio > 0)) return { width: 0, height: 0 };
  const width = Math.min(boxWidth, boxHeight * ratio);
  return { width: Math.floor(width), height: Math.floor(width / ratio) };
}

/** プレビューの枠に、最低でも残す広さ（CSS の px）。上のバーの高さも含めて見る。 */
export const STAGE_MIN = { width: 320, height: 200, topbar: 52 };

/**
 * 表示するパネルの幅・高さ（CSS の px）。保存してある値はそのままで、画面に出すときだけ直す。
 *
 * 1. 画面の拡大率で割る: 拡大しても、パネルが画面に占める大きさは変えない（中の文字やボタンだけが大きくなる）。
 *    そうしないと、150% で下段や左右がそのまま 1.5 倍に広がって、真ん中のプレビューの場所がなくなる。
 * 2. それでも窓が小さいときは、プレビューの枠が `STAGE_MIN` だけ残るよう上限を掛ける
 *    （左右は同じ割合で細くする。ただし最小幅より細くはしない）。
 */
export function shownPanelSizes(
  saved: { leftWidth: number; rightWidth: number; dockHeight: number },
  viewport: { width: number; height: number },
  has: { left: boolean; right: boolean; bottom: boolean },
  limits: { railMin: number; dockMin: number },
  scale = 1,
): { leftWidth: number; rightWidth: number; dockHeight: number } {
  const k = scale > 0 ? scale : 1;
  const want = { leftWidth: saved.leftWidth / k, rightWidth: saved.rightWidth / k, dockHeight: saved.dockHeight / k };
  const dockRoom = viewport.height - STAGE_MIN.topbar - STAGE_MIN.height;
  const dockHeight = Math.round(has.bottom ? Math.max(Math.min(limits.dockMin, want.dockHeight), Math.min(want.dockHeight, dockRoom)) : want.dockHeight);
  const left = has.left ? want.leftWidth : 0;
  const right = has.right ? want.rightWidth : 0;
  const room = viewport.width - STAGE_MIN.width;
  if (left + right <= room || left + right === 0) {
    return { leftWidth: Math.round(want.leftWidth), rightWidth: Math.round(want.rightWidth), dockHeight };
  }
  const f = Math.max(0, room) / (left + right);
  const floor = (v: number) => Math.max(Math.min(limits.railMin, v), Math.round(v * f));
  return {
    leftWidth: has.left ? floor(left) : Math.round(want.leftWidth),
    rightWidth: has.right ? floor(right) : Math.round(want.rightWidth),
    dockHeight,
  };
}
